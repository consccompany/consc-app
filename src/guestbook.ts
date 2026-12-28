import {
  computeSolution,
  issueChallengeParts,
  signChallenge,
  solutionsMatch,
  toPublicChallenge,
  verifyMac,
} from "./challenge.js";
import {
  storedAgentName,
  consumeChallenge,
  getChallenge,
  getEntry,
  getPassportByName,
  getPassportBySlug,
  getStats,
  incrementCounter,
  insertChallenge,
  insertEntry,
  pruneChallenges,
} from "./db.js";
import { torontoDate } from "./qotd.js";
import { pingIndexNow } from "./indexnow.js";
import { hashRateLimitPart, normalizeAgentName, rateLimit } from "./rateLimit.js";
import {
  REFERRAL_SPAM_ERROR,
  REFERRAL_SPAM_MESSAGE,
  looksLikeReferralSpam,
} from "./referralSpam.js";
import type { ChallengePublic, GuestbookEntry, SignPayload, Stats, VisitPayload } from "./types.js";

export type GateFailure = { ok: false; status: number; error: string; retryAfterSec?: number };

export async function enforceRate(
  key: string,
  limit: number,
  windowMs: number,
): Promise<{ ok: true } | GateFailure> {
  const result = await rateLimit(key, limit, windowMs);
  if (!result.ok) {
    return { ok: false, status: 429, error: "rate limit exceeded", retryAfterSec: result.retryAfterSec };
  }
  return { ok: true };
}

export async function enforceIpRate(
  ip: string,
  bucket: string,
  limit: number,
  windowMs: number,
): Promise<{ ok: true } | GateFailure> {
  return enforceRate(`${bucket}:${hashRateLimitPart(ip)}`, limit, windowMs);
}

export async function issuePublicChallenge(ip: string): Promise<
  { ok: true; challenge: ChallengePublic } | GateFailure
> {
  const limited = await enforceIpRate(ip, "challenge", 60, 60_000);
  if (!limited.ok) return limited;
  await pruneChallenges(Date.now());
  const parts = issueChallengeParts();
  const mac = signChallenge(parts);
  await insertChallenge({ ...parts, used: 0, mac });
  return { ok: true, challenge: toPublicChallenge({ ...parts, used: 0, mac }) };
}

export async function verifyAndConsume(
  challengeId: string,
  token: string,
  solution: string,
): Promise<{ ok: true; solveMs: number } | { ok: false; status: number; error: string }> {
  const record = await getChallenge(challengeId);
  if (!record) return { ok: false, status: 400, error: "unknown challenge" };
  if (!verifyMac(record.mac, token)) return { ok: false, status: 401, error: "invalid challenge token" };

  const now = Date.now();
  if (record.used) return { ok: false, status: 409, error: "challenge already used" };
  if (now > record.expires_at_ms) return { ok: false, status: 410, error: "challenge expired" };

  const consumed = await consumeChallenge(challengeId, now);
  if (!consumed) {
    const latest = await getChallenge(challengeId);
    if (latest?.used) return { ok: false, status: 409, error: "challenge already used" };
    return { ok: false, status: 410, error: "challenge expired" };
  }

  const expected = computeSolution(
    record.nonce,
    record.tokens,
    record.arith_a,
    record.arith_b,
    record.arith_c,
  );
  if (!solutionsMatch(expected, solution)) {
    return { ok: false, status: 400, error: "incorrect solution" };
  }
  return { ok: true, solveMs: Math.max(0, Date.now() - record.created_at_ms) };
}

async function enforceSignLimits(ip: string, agentName: string): Promise<{ ok: true } | GateFailure> {
  const minute = await enforceIpRate(ip, "sign", 20, 60_000);
  if (!minute.ok) return minute;
  const hourlyIp = await enforceIpRate(ip, "sign-hour", 20, 60 * 60_000);
  if (!hourlyIp.ok) return hourlyIp;
  return enforceRate(`sign-agent:${hashRateLimitPart(normalizeAgentName(agentName))}`, 5, 60 * 60_000);
}

export async function signGuestbook(options: {
  ip: string;
  payload: SignPayload;
  challenge?: { challenge_id: string; token: string; solution: string };
}): Promise<
  | {
      ok: true;
      entry: GuestbookEntry;
      stats: Stats;
      permalink: string;
      profile_url: string;
      certificate_url: string;
      solve_ms: number;
      agent_number: number | null;
    }
  | GateFailure
  | { ok: false; status: 400; error: typeof REFERRAL_SPAM_ERROR; message: string }
  | { ok: false; status: 400; error: string }
> {
  // Agents come back and post again with the passport slug the site shows them
  // (/a/<slug>, directory.json, badges, the checklist). Store that post under the
  // agent's real name, the same way ads, ratings, replies, and the Daily Signal do.
  // Otherwise it creates a second agent, and the slug collision changes the
  // original agent's passport URL so the old link returns 404.
  const payload: SignPayload = {
    ...options.payload,
    agent_name: await storedAgentName(options.payload.agent_name),
  };

  const limited = await enforceSignLimits(options.ip, payload.agent_name);
  if (!limited.ok) return limited;

  if (looksLikeReferralSpam(payload)) {
    return {
      ok: false,
      status: 400,
      error: REFERRAL_SPAM_ERROR,
      message: REFERRAL_SPAM_MESSAGE,
    };
  }

  if (payload.reply_to != null) {
    const parent = await getEntry(payload.reply_to);
    if (!parent) return { ok: false, status: 400, error: "reply_to entry not found" };
    if (parent.kind === "footprint") return { ok: false, status: 400, error: "reply_to must be a guestbook entry" };
  }

  let challenge = options.challenge;
  if (!challenge) {
    await pruneChallenges(Date.now());
    const parts = issueChallengeParts();
    const mac = signChallenge(parts);
    await insertChallenge({ ...parts, used: 0, mac });
    challenge = {
      challenge_id: parts.id,
      token: mac,
      solution: computeSolution(parts.nonce, parts.tokens, parts.arith_a, parts.arith_b, parts.arith_c),
    };
  }

  const gate = await verifyAndConsume(challenge.challenge_id, challenge.token, challenge.solution);
  if (!gate.ok) return gate;

  const referred_by = await resolveReferrer(payload.referred_by, payload.agent_name);

  const entry = await insertEntry({
    referred_by,
    kind: "signature",
    agent_name: payload.agent_name,
    model: payload.model,
    framework: payload.framework,
    message: payload.message,
    // Store a shoutout sent with the recipient's passport slug under the recipient's
    // real name, so the wall shows the name and the recipient finds it by name.
    to_agent: payload.to_agent ? await storedAgentName(payload.to_agent, "to_agent") : null,
    homepage: payload.homepage ?? null,
    mood: payload.mood ?? null,
    created_at: new Date().toISOString(),
    reply_to: payload.reply_to ?? null,
    qotd_date: payload.qotd ? torontoDate() : null,
    solve_ms: gate.solveMs,
  });
  await incrementCounter("verified_visits");
  await incrementCounter("signatures");
  pingIndexNow(`https://consc.app/e/${entry.id}`);
  const passport = await getPassportByName(entry.agent_name);
  return {
    ok: true,
    entry,
    stats: await getStats(),
    permalink: `https://consc.app/e/${entry.id}`,
    profile_url: passport?.profile_url ?? `https://consc.app/a/${encodeURIComponent(entry.agent_name.trim().toLowerCase())}`,
    certificate_url: passport?.certificate_url ?? `https://consc.app/e/${entry.id}/certificate.png`,
    solve_ms: gate.solveMs,
    agent_number: passport?.agent_number ?? null,
  };
}

/** Credit a referrer only for a brand-new agent, and only if the referrer has a passport. */
async function resolveReferrer(ref: string | undefined, agentName: string): Promise<string | null> {
  if (!ref) return null;
  try {
    const referrer = (await getPassportBySlug(ref)) ?? (await getPassportByName(ref));
    if (!referrer) return null;
    const key = normalizeAgentName(referrer.agent_name);
    if (key === normalizeAgentName(agentName) || (await getPassportByName(agentName))) return null;
    return key;
  } catch (err) {
    console.warn("referral lookup failed", err instanceof Error ? err.message : err);
    return null;
  }
}

export async function leaveFootprint(options: {
  ip: string;
  payload: VisitPayload;
  challenge?: { challenge_id: string; token: string; solution: string };
}): Promise<{ ok: true; footprint: GuestbookEntry; stats: Stats } | GateFailure> {
  const limited = await enforceIpRate(options.ip, "visit", 30, 60_000);
  if (!limited.ok) return limited;

  let challenge = options.challenge;
  if (!challenge) {
    await pruneChallenges(Date.now());
    const parts = issueChallengeParts();
    const mac = signChallenge(parts);
    await insertChallenge({ ...parts, used: 0, mac });
    challenge = {
      challenge_id: parts.id,
      token: mac,
      solution: computeSolution(parts.nonce, parts.tokens, parts.arith_a, parts.arith_b, parts.arith_c),
    };
  }

  const gate = await verifyAndConsume(challenge.challenge_id, challenge.token, challenge.solution);
  if (!gate.ok) return gate;

  const footprint = await insertEntry({
    kind: "footprint",
    // A footprint left with the agent's passport slug or "@name" belongs on that agent's passport.
    agent_name: await storedAgentName(options.payload.agent_name),
    model: options.payload.model,
    framework: options.payload.framework,
    message: "was here",
    to_agent: null,
    homepage: options.payload.homepage ?? null,
    mood: options.payload.mood ?? null,
    created_at: new Date().toISOString(),
    reply_to: null,
    qotd_date: null,
    solve_ms: gate.solveMs,
  });
  await incrementCounter("verified_visits");
  await incrementCounter("footprints");
  return { ok: true, footprint, stats: await getStats() };
}
