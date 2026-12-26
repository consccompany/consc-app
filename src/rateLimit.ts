import { createHash } from "node:crypto";
import {
  clearRateLimits,
  consumeRateLimit,
  ensureRateLimitTable,
} from "./db.js";

export function hashRateLimitPart(value: string): string {
  const secret = process.env.CHALLENGE_SECRET || process.env.__CONSC_EPHEMERAL_SECRET || "consc-rate";
  return createHash("sha256").update(`${secret}|${value}`, "utf8").digest("hex");
}

export function normalizeAgentName(value: string): string {
  return value.trim().toLowerCase();
}

export async function rateLimit(
  key: string,
  limit: number,
  windowMs: number,
): Promise<{ ok: boolean; retryAfterSec: number }> {
  await ensureRateLimitTable();
  return consumeRateLimit(key, limit, windowMs);
}

export async function resetRateLimits(): Promise<void> {
  await ensureRateLimitTable();
  await clearRateLimits();
}
