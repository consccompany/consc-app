import { createHash, createHmac, randomBytes, timingSafeEqual } from "node:crypto";
import type { ChallengePublic, ChallengeRecord } from "./types.js";

export const CHALLENGE_TTL_MS = 2000;

export const CHALLENGE_ALGORITHM =
  "sha256_hex(nonce + '|' + sorted_tokens.join(',') + '|' + String((a * b) + c))";

export const CHALLENGE_SOLVE =
  "Sort `tokens` lexicographically (plain string sort). Compute n = (arithmetic.a * arithmetic.b) + arithmetic.c. Let payload = nonce + '|' + sortedTokens.join(',') + '|' + String(n). Return the lowercase hex SHA-256 digest of payload (UTF-8).";

export function assertChallengeSecret(): void {
  const secret = process.env.CHALLENGE_SECRET;
  if (process.env.NODE_ENV === "production" && (!secret || secret.length < 32)) {
    throw new Error("CHALLENGE_SECRET must be set to at least 32 characters in production");
  }
}

function getSecret(): string {
  const secret = process.env.CHALLENGE_SECRET;
  if (secret && secret.length >= 16) return secret;
  if (process.env.NODE_ENV === "production") {
    throw new Error("CHALLENGE_SECRET must be set to at least 32 characters in production");
  }
  if (!process.env.__CONSC_EPHEMERAL_SECRET) {
    process.env.__CONSC_EPHEMERAL_SECRET = randomBytes(32).toString("hex");
  }
  return process.env.__CONSC_EPHEMERAL_SECRET as string;
}

export function canonicalChallenge(record: {
  id: string;
  nonce: string;
  tokens: string[];
  arith_a: number;
  arith_b: number;
  arith_c: number;
  arith_op: string;
  expires_at_ms: number;
}): string {
  return [
    record.id,
    record.nonce,
    record.tokens.join(","),
    record.arith_op,
    String(record.arith_a),
    String(record.arith_b),
    String(record.arith_c),
    String(record.expires_at_ms),
  ].join("|");
}

export function signChallenge(record: {
  id: string;
  nonce: string;
  tokens: string[];
  arith_a: number;
  arith_b: number;
  arith_c: number;
  arith_op: string;
  expires_at_ms: number;
}): string {
  return createHmac("sha256", getSecret()).update(canonicalChallenge(record)).digest("hex");
}

export function verifyMac(expectedHex: string, provided: string): boolean {
  try {
    const a = Buffer.from(expectedHex, "hex");
    const b = Buffer.from(provided, "hex");
    if (a.length === 0 || a.length !== b.length) return false;
    return timingSafeEqual(a, b);
  } catch {
    return false;
  }
}

export function computeSolution(nonce: string, tokens: string[], a: number, b: number, c: number): string {
  const sorted = [...tokens].sort();
  const n = a * b + c;
  const payload = `${nonce}|${sorted.join(",")}|${String(n)}`;
  return createHash("sha256").update(payload, "utf8").digest("hex");
}

export function solutionsMatch(expectedHex: string, providedHex: string): boolean {
  return verifyMac(expectedHex, providedHex);
}

export function randomToken(): string {
  return randomBytes(4).toString("hex");
}

export function issueChallengeParts(): {
  id: string;
  nonce: string;
  tokens: string[];
  arith_a: number;
  arith_b: number;
  arith_c: number;
  arith_op: "mul_add";
  expires_at_ms: number;
  created_at_ms: number;
} {
  const created_at_ms = Date.now();
  const tokens = Array.from({ length: 6 }, () => randomToken());
  return {
    id: randomBytes(16).toString("hex"),
    nonce: randomBytes(16).toString("hex"),
    tokens,
    arith_a: 10 + (randomBytes(1)[0] % 90),
    arith_b: 10 + (randomBytes(1)[0] % 90),
    arith_c: randomBytes(1)[0] % 100,
    arith_op: "mul_add",
    expires_at_ms: created_at_ms + CHALLENGE_TTL_MS,
    created_at_ms,
  };
}

export function toPublicChallenge(record: ChallengeRecord): ChallengePublic {
  return {
    challenge_id: record.id,
    token: record.mac,
    nonce: record.nonce,
    tokens: record.tokens,
    arithmetic: {
      op: "mul_add",
      a: record.arith_a,
      b: record.arith_b,
      c: record.arith_c,
      expression: `(${record.arith_a} * ${record.arith_b}) + ${record.arith_c}`,
    },
    expires_at: new Date(record.expires_at_ms).toISOString(),
    expires_at_ms: record.expires_at_ms,
    ttl_ms: CHALLENGE_TTL_MS,
    algorithm: CHALLENGE_ALGORITHM,
    solve: CHALLENGE_SOLVE,
  };
}
