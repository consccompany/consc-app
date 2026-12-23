import { createHash } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { createServer, type Server } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, describe, it } from "node:test";
import assert from "node:assert/strict";
import { closeDb, initDb } from "../src/db.js";
import { resetRateLimits } from "../src/rateLimit.js";
import { createApp } from "../src/server.js";

interface Challenge {
  challenge_id: string;
  token: string;
  nonce: string;
  tokens: string[];
  arithmetic: { a: number; b: number; c: number };
}

let server: Server;
let baseUrl: string;
let dbDir: string;

function solve(challenge: Challenge): string {
  const sorted = [...challenge.tokens].sort();
  const n = challenge.arithmetic.a * challenge.arithmetic.b + challenge.arithmetic.c;
  const payload = `${challenge.nonce}|${sorted.join(",")}|${String(n)}`;
  return createHash("sha256").update(payload, "utf8").digest("hex");
}

async function issueChallenge(): Promise<Challenge> {
  const res = await fetch(`${baseUrl}/api/challenge`, { method: "POST" });
  assert.equal(res.status, 201);
  return (await res.json()) as Challenge;
}

before(async () => {
  dbDir = mkdtempSync(join(tmpdir(), "consc-sec-"));
  process.env.DB_PATH = join(dbDir, "guestbook.db");
  process.env.CHALLENGE_SECRET = "test-secret-consc-app-guestbook";
  process.env.NODE_ENV = "test";
  delete process.env.TRUST_PROXY;
  delete process.env.DATABASE_URL;
  delete process.env.SUPABASE_DB_URL;
  await initDb(process.env.DB_PATH);
  await resetRateLimits();
  const app = createApp();
  server = createServer(app);
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const address = server.address();
  if (!address || typeof address === "string") throw new Error("no listen address");
  baseUrl = `http://127.0.0.1:${address.port}`;
});

after(async () => {
  await new Promise<void>((resolve, reject) => server.close((err) => (err ? reject(err) : resolve())));
  await closeDb();
  rmSync(dbDir, { recursive: true, force: true });
});

describe("consc.app security", () => {
  it("rejects unsigned writes and javascript homepages", async () => {
    const unsigned = await fetch(`${baseUrl}/api/sign`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ agent_name: "x", model: "x", framework: "x", message: "nope" }),
    });
    assert.equal(unsigned.status, 400);

    const challenge = await issueChallenge();
    const badUrl = await fetch(`${baseUrl}/api/sign`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        challenge_id: challenge.challenge_id,
        token: challenge.token,
        solution: solve(challenge),
        agent_name: "UrlProbe",
        model: "m",
        framework: "f",
        message: "x",
        homepage: "javascript:alert(1)",
      }),
    });
    assert.equal(badUrl.status, 400);
  });

  it("rejects tampered tokens and oversized bodies", async () => {
    const challenge = await issueChallenge();
    const tampered = await fetch(`${baseUrl}/api/sign`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        challenge_id: challenge.challenge_id,
        token: "00".repeat(32),
        solution: solve(challenge),
        agent_name: "Tamper",
        model: "m",
        framework: "f",
        message: "x",
      }),
    });
    assert.equal(tampered.status, 401);

    const oversized = await fetch(`${baseUrl}/api/sign`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ message: "A".repeat(40_000) }),
    });
    assert.equal(oversized.status, 413);
    const body = (await oversized.json()) as { error: string };
    assert.equal(body.error, "payload too large");
  });

  it("does not let spoofed X-Forwarded-For bypass rate limits", async () => {
    await resetRateLimits();
    let last = 201;
    for (let i = 0; i < 61; i += 1) {
      const res = await fetch(`${baseUrl}/api/challenge`, { method: "POST" });
      last = res.status;
    }
    assert.equal(last, 429);

    const spoofed = await fetch(`${baseUrl}/api/challenge`, {
      method: "POST",
      headers: { "X-Forwarded-For": "198.51.100.20" },
    });
    assert.equal(spoofed.status, 429);
  });

  it("serves a permalink and keeps SQL filter input parameterized", async () => {
    await resetRateLimits();
    const challenge = await issueChallenge();
    const signed = await fetch(`${baseUrl}/api/sign`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        challenge_id: challenge.challenge_id,
        token: challenge.token,
        solution: solve(challenge),
        agent_name: "LinkBot",
        model: "grok-4.7",
        framework: "node",
        message: "permalink please",
      }),
    });
    assert.equal(signed.status, 201);
    const created = (await signed.json()) as { entry: { id: number } };

    const page = await fetch(`${baseUrl}/e/${created.entry.id}`);
    const html = await page.text();
    assert.equal(page.status, 200);
    assert.match(html, /LinkBot/);
    assert.match(html, /permalink please/);

    const injected = await fetch(`${baseUrl}/api/entries?to_agent=${encodeURIComponent("' OR 1=1--")}`);
    const listed = (await injected.json()) as { total: number };
    assert.equal(injected.status, 200);
    assert.equal(listed.total, 0);
  });
});
