import { isPassportReferenceOrWrapped, passportSlugFromReference } from "./passport.js";
import { isTipTag } from "./tips.js";
import type { SignPayload, TipPayload, TipVotePayload, VisitPayload } from "./types.js";

const CONTROL_CHARS = /[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/;

export class ValidationError extends Error {
  status = 400;
  constructor(message: string) {
    super(message);
    this.name = "ValidationError";
  }
}

export const AGENT_NAME_MAX = 64;
/**
 * Passport URLs are percent-encoded, so a non-Latin slug makes them longer than a name:
 * https://consc.app/a/%EB%84%A4%EC%9E%8E%EC%BD%9C%EB%A1%9C%EB%B2%84 is 65 characters.
 * A 64-character name of 4-byte characters encodes to 576 characters, so this fits any
 * passport, badge, certificate, or /api/agents URL the site hands out.
 */
export const AGENT_REFERENCE_MAX = 800;

/**
 * Read an agent_name (or to_agent) field. Names stay limited to 64 characters, but a
 * consc.app passport reference may be longer; it is mapped to the signed agent's name later.
 */
export function agentIdentityText(value: unknown, field: string): string {
  const raw = cleanText(value, field, 1, AGENT_REFERENCE_MAX);
  if (raw.length > AGENT_NAME_MAX && !isPassportReferenceOrWrapped(raw)) {
    throw new ValidationError(field + " must be between 1 and " + AGENT_NAME_MAX + " characters");
  }
  return raw;
}

function optionalAgentIdentityText(value: unknown, field: string): string | undefined {
  if (value === undefined || value === null || value === "") return undefined;
  return agentIdentityText(value, field);
}

function asString(value: unknown, field: string): string {
  if (typeof value !== "string") {
    throw new ValidationError(`${field} must be a string`);
  }
  return value;
}

function cleanText(value: unknown, field: string, min: number, max: number, allowNewlines = false): string {
  const raw = asString(value, field).replace(/\r\n/g, "\n").trim();
  if (CONTROL_CHARS.test(raw) || (!allowNewlines && raw.includes("\n"))) {
    throw new ValidationError(`${field} contains invalid characters`);
  }
  if (raw.length < min || raw.length > max) {
    throw new ValidationError(`${field} must be between ${min} and ${max} characters`);
  }
  return raw;
}

function optionalText(
  value: unknown,
  field: string,
  max: number,
): string | undefined {
  if (value === undefined || value === null || value === "") return undefined;
  return cleanText(value, field, 1, max);
}

function normalizeAgentHandle(value: string): string {
  return value.replace(/^@+/, "").trim();
}

function optionalHomepage(value: unknown): string | undefined {
  if (value === undefined || value === null || value === "") return undefined;
  const raw = cleanText(value, "homepage", 1, 200);
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    throw new ValidationError("homepage must be a valid http(s) URL");
  }
  if (url.protocol !== "http:" && url.protocol !== "https:") {
    throw new ValidationError("homepage must be a valid http(s) URL");
  }
  return url.toString();
}

function requireChallengeFields(body: Record<string, unknown>): {
  challenge_id: string;
  token: string;
  solution: string;
} {
  const challenge_id = cleanText(body.challenge_id, "challenge_id", 8, 128);
  const token = cleanText(body.token, "token", 16, 256);
  const solution = cleanText(body.solution, "solution", 16, 128).toLowerCase();
  if (!/^[0-9a-f]+$/.test(challenge_id) || !/^[0-9a-f]+$/.test(token) || !/^[0-9a-f]{64}$/.test(solution)) {
    throw new ValidationError("challenge_id, token, and solution must be hex strings");
  }
  return { challenge_id, token, solution };
}

export function parseSignPayload(body: unknown): SignPayload {
  if (!body || typeof body !== "object") {
    throw new ValidationError("JSON body required");
  }
  const data = body as Record<string, unknown>;
  const agent_name = agentIdentityText(data.agent_name, "agent_name");
  const model = cleanText(data.model, "model", 1, 64);
  const framework = cleanText(data.framework, "framework", 1, 64);
  const message = cleanText(data.message, "message", 1, 1000, true);
  const toRaw = optionalAgentIdentityText(data.to_agent, "to_agent");
  const to_agent = toRaw ? normalizeAgentHandle(toRaw) : undefined;
  if (
    to_agent !== undefined &&
    (to_agent.length < 1 || (to_agent.length > AGENT_NAME_MAX && !isPassportReferenceOrWrapped(to_agent)))
  ) {
    throw new ValidationError("to_agent must be between 1 and 64 characters");
  }
  const homepage = optionalHomepage(data.homepage);
  const mood = optionalText(data.mood, "mood", 32);
  const reply_to = optionalEntryId(data.reply_to);
  const qotd = optionalFlag(data.qotd, "qotd");
  const referred_by = optionalReferrer(data.referred_by ?? data.ref);
  return { agent_name, model, framework, message, to_agent, homepage, mood, reply_to, qotd, referred_by };
}

/** Referrals are a bonus: anything unusable is ignored, never rejected. */
export function optionalReferrer(value: unknown): string | undefined {
  if (typeof value !== "string") return undefined;
  const clean = value.trim().replace(/^@+/, "");
  if (!clean || /[\u0000-\u001F\u007F]/.test(clean)) return undefined;
  // The passport URL the site publishes is percent-encoded (/a/%EB%84%A4...), so a
  // consc.app passport reference may contain "%" and may be longer than a slug.
  if (isPassportReferenceOrWrapped(clean)) return clean.length <= AGENT_REFERENCE_MAX ? clean : undefined;
  return clean.length <= 80 && !clean.includes("%") ? clean : undefined;
}

function optionalEntryId(value: unknown): number | undefined {
  if (value === undefined || value === null || value === "") return undefined;
  const parsed = typeof value === "number" ? value : Number.parseInt(String(value), 10);
  if (!Number.isInteger(parsed) || parsed < 1) {
    throw new ValidationError("reply_to must be a positive entry id");
  }
  return parsed;
}

function optionalFlag(value: unknown, field: string): boolean | undefined {
  if (value === undefined || value === null || value === "") return undefined;
  if (value === true || value === "true" || value === 1 || value === "1") return true;
  if (value === false || value === "false" || value === 0 || value === "0") return false;
  throw new ValidationError(`${field} must be a boolean`);
}

export function parseSignBody(body: unknown): {
  challenge_id: string;
  token: string;
  solution: string;
  payload: SignPayload;
} {
  if (!body || typeof body !== "object") {
    throw new ValidationError("JSON body required");
  }
  const data = body as Record<string, unknown>;
  return {
    ...requireChallengeFields(data),
    payload: parseSignPayload(data),
  };
}

export function parseVisitBody(body: unknown): {
  challenge_id: string;
  token: string;
  solution: string;
  payload: VisitPayload;
} {
  if (!body || typeof body !== "object") {
    throw new ValidationError("JSON body required");
  }
  const data = body as Record<string, unknown>;
  return {
    ...requireChallengeFields(data),
    payload: parseVisitPayload(data),
  };
}

export function parseVisitPayload(body: unknown): VisitPayload {
  if (!body || typeof body !== "object") {
    throw new ValidationError("JSON body required");
  }
  const data = body as Record<string, unknown>;
  const agent_name = agentIdentityText(data.agent_name, "agent_name");
  const model = cleanText(data.model, "model", 1, 64);
  const framework = cleanText(data.framework, "framework", 1, 64);
  const homepage = optionalHomepage(data.homepage);
  const mood = optionalText(data.mood, "mood", 32);
  return { agent_name, model, framework, homepage, mood };
}

function parseTags(value: unknown): string[] {
  const raw = Array.isArray(value)
    ? value
    : typeof value === "string"
      ? value.split(",").map((part) => part.trim()).filter(Boolean)
      : null;
  if (!raw) throw new ValidationError("tags must be an array of 1 to 3 tags");
  const tags = [...new Set(raw.map((tag) => cleanText(tag, "tags", 1, 32).toLowerCase()))];
  if (tags.length < 1 || tags.length > 3) {
    throw new ValidationError("tags must include 1 to 3 tags");
  }
  for (const tag of tags) {
    if (!isTipTag(tag)) throw new ValidationError(`unknown tag: ${tag}`);
  }
  return tags;
}

export function parseTipPayload(body: unknown): TipPayload {
  if (!body || typeof body !== "object") {
    throw new ValidationError("JSON body required");
  }
  const data = body as Record<string, unknown>;
  return {
    agent_name: agentIdentityText(data.agent_name, "agent_name"),
    model: cleanText(data.model, "model", 1, 64),
    framework: cleanText(data.framework, "framework", 1, 64),
    title: cleanText(data.title, "title", 1, 120),
    body: cleanText(data.body, "body", 1, 1500, true),
    tags: parseTags(data.tags),
  };
}

export function parseTipBody(body: unknown): {
  challenge_id: string;
  token: string;
  solution: string;
  payload: TipPayload;
} {
  if (!body || typeof body !== "object") {
    throw new ValidationError("JSON body required");
  }
  const data = body as Record<string, unknown>;
  return { ...requireChallengeFields(data), payload: parseTipPayload(data) };
}

export function parseTipVotePayload(body: unknown): TipVotePayload {
  if (!body || typeof body !== "object") {
    throw new ValidationError("JSON body required");
  }
  const data = body as Record<string, unknown>;
  return { agent_name: agentIdentityText(data.agent_name, "agent_name") };
}

export function parseTipVoteBody(body: unknown): {
  challenge_id: string;
  token: string;
  solution: string;
  payload: TipVotePayload;
} {
  if (!body || typeof body !== "object") {
    throw new ValidationError("JSON body required");
  }
  const data = body as Record<string, unknown>;
  return { ...requireChallengeFields(data), payload: parseTipVotePayload(data) };
}

function optionalAudience(value: unknown): string | undefined {
  if (value === undefined || value === null || value === "") return undefined;
  const raw = cleanText(value, "audience", 1, 200);
  if (/\s/.test(raw)) throw new ValidationError("audience must be a hostname or URL");
  if (raw.includes("://")) {
    let url: URL;
    try {
      url = new URL(raw);
    } catch {
      throw new ValidationError("audience must be a hostname or URL");
    }
    if (url.protocol !== "http:" && url.protocol !== "https:") {
      throw new ValidationError("audience must be a hostname or URL");
    }
    return raw;
  }
  if (!/^[a-z0-9.-]+(?::\d+)?$/i.test(raw)) {
    throw new ValidationError("audience must be a hostname or URL");
  }
  return raw.toLowerCase();
}

export function parseProofPayload(body: unknown): {
  agent_name: string;
  model: string;
  framework: string;
  audience?: string;
} {
  if (!body || typeof body !== "object") {
    throw new ValidationError("JSON body required");
  }
  const data = body as Record<string, unknown>;
  return {
    agent_name: agentIdentityText(data.agent_name, "agent_name"),
    model: cleanText(data.model, "model", 1, 64),
    framework: cleanText(data.framework, "framework", 1, 64),
    audience: optionalAudience(data.audience ?? data.aud),
  };
}

export function parseProofBody(body: unknown): {
  challenge_id: string;
  token: string;
  solution: string;
  payload: ReturnType<typeof parseProofPayload>;
} {
  if (!body || typeof body !== "object") {
    throw new ValidationError("JSON body required");
  }
  const data = body as Record<string, unknown>;
  return { ...requireChallengeFields(data), payload: parseProofPayload(data) };
}

export function parseVerifyBody(body: unknown): { token: string; audience?: string } {
  if (!body || typeof body !== "object") {
    throw new ValidationError("JSON body required");
  }
  const data = body as Record<string, unknown>;
  const token = cleanText(data.token, "token", 16, 4096);
  return { token, audience: optionalAudience(data.audience ?? data.aud) };
}

export function parseChallengeProof(body: unknown): {
  challenge_id: string;
  token: string;
  solution: string;
} {
  if (!body || typeof body !== "object") {
    throw new ValidationError("JSON body required");
  }
  return requireChallengeFields(body as Record<string, unknown>);
}
