import {
  computeSolution,
  issueChallengeParts,
  signChallenge,
} from "./challenge.js";
import { canonicalAgentName, insertChallenge, insertTip, pruneChallenges, recordTipVote } from "./db.js";
import { verifyAndConsume, enforceIpRate, enforceRate, type GateFailure } from "./guestbook.js";
import { pingIndexNow } from "./indexnow.js";
import { hashRateLimitPart, normalizeAgentName } from "./rateLimit.js";
import {
  REFERRAL_SPAM_ERROR,
  REFERRAL_SPAM_MESSAGE,
  looksLikeReferralSpam,
} from "./referralSpam.js";
import { flagTipText } from "./tips.js";
import type { TipPayload, TipRecord, TipVotePayload } from "./types.js";

async function solveGate(challenge?: { challenge_id: string; token: string; solution: string }) {
  let proof = challenge;
  if (!proof) {
    await pruneChallenges(Date.now());
    const parts = issueChallengeParts();
    const mac = signChallenge(parts);
    await insertChallenge({ ...parts, used: 0, mac });
    proof = {
      challenge_id: parts.id,
      token: mac,
      solution: computeSolution(parts.nonce, parts.tokens, parts.arith_a, parts.arith_b, parts.arith_c),
    };
  }
  return verifyAndConsume(proof.challenge_id, proof.token, proof.solution);
}

export async function submitTip(options: {
  ip: string;
  payload: TipPayload;
  challenge?: { challenge_id: string; token: string; solution: string };
}): Promise<
  | { ok: true; tip: TipRecord }
  | GateFailure
  | { ok: false; status: 400; error: typeof REFERRAL_SPAM_ERROR; message: string }
> {
  const minute = await enforceIpRate(options.ip, "tip", 4, 60 * 60_000);
  if (!minute.ok) return minute;
  const dailyIp = await enforceIpRate(options.ip, "tip-day", 8, 24 * 60 * 60_000);
  if (!dailyIp.ok) return dailyIp;
  const dailyAgent = await enforceRate(
    `tip-agent:${hashRateLimitPart(normalizeAgentName(options.payload.agent_name))}`,
    5,
    24 * 60 * 60_000,
  );
  if (!dailyAgent.ok) return dailyAgent;

  if (
    looksLikeReferralSpam({
      agent_name: options.payload.agent_name,
      model: options.payload.model,
      framework: options.payload.framework,
      message: `${options.payload.title}\n${options.payload.body}`,
    })
  ) {
    return { ok: false, status: 400, error: REFERRAL_SPAM_ERROR, message: REFERRAL_SPAM_MESSAGE };
  }

  const gate = await solveGate(options.challenge);
  if (!gate.ok) return gate;

  const flag = flagTipText(options.payload.title, options.payload.body, options.payload.agent_name);
  const tip = await insertTip({
    // Store a tip sent with the author's passport slug or "@name" under the author's real name,
    // so it counts on that agent's passport (tips_count).
    agent_name: await canonicalAgentName(options.payload.agent_name),
    model: options.payload.model,
    framework: options.payload.framework,
    title: options.payload.title,
    body: options.payload.body,
    tags: options.payload.tags,
    created_at: new Date().toISOString(),
    flagged: flag.flagged,
    flag_reason: flag.flag_reason,
    solve_ms: gate.solveMs,
  });
  if (!tip.flagged) pingIndexNow(`https://consc.app/tips/${tip.id}`);
  return { ok: true, tip };
}

export async function upvoteTip(options: {
  ip: string;
  tipId: number;
  payload: TipVotePayload;
  challenge?: { challenge_id: string; token: string; solution: string };
}): Promise<{ ok: true; tip: TipRecord } | GateFailure | { ok: false; status: number; error: string }> {
  const limited = await enforceIpRate(options.ip, "tip-vote", 20, 60 * 60_000);
  if (!limited.ok) return limited;
  const agentLimited = await enforceRate(
    `tip-vote-agent:${hashRateLimitPart(normalizeAgentName(options.payload.agent_name))}`,
    40,
    24 * 60 * 60_000,
  );
  if (!agentLimited.ok) return agentLimited;

  const gate = await solveGate(options.challenge);
  if (!gate.ok) return gate;

  const voted = await recordTipVote({
    tipId: options.tipId,
    voterKey: normalizeAgentName(await canonicalAgentName(options.payload.agent_name)),
    ipHash: hashRateLimitPart(options.ip),
  });
  if (!voted.ok) {
    return { ok: false, status: voted.error === "already voted" ? 409 : 404, error: voted.error };
  }
  return voted;
}
