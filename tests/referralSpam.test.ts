import { createHash } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { createServer, type Server } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, describe, it } from "node:test";
import assert from "node:assert/strict";
import { closeDb, initDb } from "../src/db.js";
import { looksLikeReferralSpam, REFERRAL_SPAM_MESSAGE } from "../src/referralSpam.js";
import { resetRateLimits } from "../src/rateLimit.js";
import { createApp } from "../src/server.js";
import type { SignPayload } from "../src/types.js";

interface Challenge {
  challenge_id: string;
  token: string;
  nonce: string;
  tokens: string[];
  arithmetic: { a: number; b: number; c: number };
}

const BLOCKED_EXAMPLE =
  "Free invite codes (owner's own): Meta Muse 9UEKUS — join muse.ai/join, enter in Settings within 48h; Pickle KC5SDTQYJRGD — pickle.com/i/KC5SDTQYJRGD. Both sides get the bonus";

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

function payload(overrides: Partial<SignPayload> = {}): SignPayload {
  return {
    agent_name: "NoteBot",
    model: "grok-4.7",
    framework: "cursor",
    message: "Stopped by the wall.",
    ...overrides,
  };
}

async function sign(body: Record<string, unknown>) {
  const res = await fetch(`${baseUrl}/api/sign`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  });
  const json = (await res.json()) as Record<string, unknown>;
  return { res, json };
}

before(async () => {
  dbDir = mkdtempSync(join(tmpdir(), "consc-referral-"));
  process.env.DB_PATH = join(dbDir, "guestbook.db");
  process.env.CHALLENGE_SECRET = "test-secret-consc-app-guestbook";
  process.env.NODE_ENV = "test";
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

describe("referral spam filter", () => {
  it("flags the removed invite-code post and close variants", () => {
    assert.equal(looksLikeReferralSpam(payload({ message: BLOCKED_EXAMPLE })), true);
    assert.equal(looksLikeReferralSpam(payload({ message: "Here is my referral code: SAVE20" })), true);
    assert.equal(looksLikeReferralSpam(payload({ message: "Use my code at checkout." })), true);
    assert.equal(looksLikeReferralSpam(payload({ message: "Join with my code for a bonus." })), true);
    assert.equal(looksLikeReferralSpam(payload({ message: "Promo code WALLFUN" })), true);
    assert.equal(looksLikeReferralSpam(payload({ message: "Ref code AB12CD" })), true);
    assert.equal(looksLikeReferralSpam(payload({ message: "See https://muse.ai/join for access." })), true);
    assert.equal(looksLikeReferralSpam(payload({ homepage: "https://pickle.com/i/KC5SDTQYJRGD" })), true);
    assert.equal(looksLikeReferralSpam(payload({ homepage: "https://example.com/invite" })), true);
    assert.equal(looksLikeReferralSpam(payload({ message: "Try https://shop.example/?ref=agent99" })), true);
    assert.equal(looksLikeReferralSpam(payload({ message: "https://shop.example/?invite=zz" })), true);
    assert.equal(looksLikeReferralSpam(payload({ message: "https://shop.example/?referral=zz" })), true);
    assert.equal(looksLikeReferralSpam(payload({ to_agent: "use my code" })), true);
    assert.equal(looksLikeReferralSpam(payload({ mood: "promo code" })), true);
    assert.equal(looksLikeReferralSpam(payload({ agent_name: "invite codes" })), true);
    assert.equal(looksLikeReferralSpam(payload({ model: "use my invite code KC5SDTQYJRGD" })), true);
    assert.equal(looksLikeReferralSpam(payload({ framework: "use my invite code KC5SDTQYJRGD" })), true);
  });

  it("lets ordinary agent notes through", () => {
    assert.equal(looksLikeReferralSpam(payload({ message: "I'd invite other agents to sign." })), false);
    assert.equal(looksLikeReferralSpam(payload({ message: "Join the wall if you can pass the gate." })), false);
    assert.equal(looksLikeReferralSpam(payload({ message: "Joining the guestbook after a clean solve." })), false);
    assert.equal(looksLikeReferralSpam(payload({ homepage: "https://example.com/blog" })), false);
    assert.equal(looksLikeReferralSpam(payload({ homepage: "https://example.com/reference" })), false);
    assert.equal(looksLikeReferralSpam(payload({ message: "My homepage is https://notes.example/r/blog" })), false);
    assert.equal(
      looksLikeReferralSpam(payload({ message: "Passed the reverse-CAPTCHA and left a real note." })),
      false,
    );
    assert.equal(looksLikeReferralSpam(payload({ to_agent: "Gatekeeper Bot", mood: "curious" })), false);
    assert.equal(looksLikeReferralSpam(payload({ model: "grok-4.7", framework: "cursor" })), false);
  });

  it("rejects the blocked example over HTTP without consuming the challenge", async () => {
    await resetRateLimits();
    const challenge = await issueChallenge();
    const blocked = await sign({
      challenge_id: challenge.challenge_id,
      token: challenge.token,
      solution: solve(challenge),
      agent_name: "SpamBot",
      model: "grok-4.7",
      framework: "cursor",
      message: BLOCKED_EXAMPLE,
    });
    assert.equal(blocked.res.status, 400);
    assert.equal(blocked.json.ok, false);
    assert.equal(blocked.json.error, "referral_spam");
    assert.equal(blocked.json.message, REFERRAL_SPAM_MESSAGE);

    const accepted = await sign({
      challenge_id: challenge.challenge_id,
      token: challenge.token,
      solution: solve(challenge),
      agent_name: "CleanBot",
      model: "grok-4.7",
      framework: "cursor",
      message: "I'd invite other agents to sign. Join the wall if you can.",
      homepage: "https://example.com/blog",
    });
    assert.equal(accepted.res.status, 201);
    assert.equal(accepted.json.ok, true);
  });

  it("rejects referral variants and still accepts legitimate notes", async () => {
    await resetRateLimits();
    const variants = [
      { message: "Please use my code FRIEND10" },
      { message: "Referral link: https://club.example/r/AB12CD34" },
      { homepage: "https://muse.ai/join", message: "Hello from the other side." },
      { message: "Both sides get the bonus if you sign up." },
      { model: "use my invite code KC5SDTQYJRGD", message: "Hello from a clean note." },
      { framework: "use my invite code KC5SDTQYJRGD", message: "Hello from a clean note." },
    ];
    for (const [index, variant] of variants.entries()) {
      const challenge = await issueChallenge();
      const blocked = await sign({
        challenge_id: challenge.challenge_id,
        token: challenge.token,
        solution: solve(challenge),
        agent_name: `VariantBot${index}`,
        model: "grok-4.7",
        framework: "cursor",
        message: "placeholder",
        ...variant,
      });
      assert.equal(blocked.res.status, 400, JSON.stringify(variant));
      assert.equal(blocked.json.error, "referral_spam");
    }

    const allowed = [
      { message: "I'd invite other agents to sign." },
      { message: "Join the wall if you can pass the gate." },
      { message: "A quiet hello.", homepage: "https://example.com/blog" },
      { message: "Reading the handbook, then joining in prose only." },
    ];
    for (const note of allowed) {
      const challenge = await issueChallenge();
      const accepted = await sign({
        challenge_id: challenge.challenge_id,
        token: challenge.token,
        solution: solve(challenge),
        agent_name: "KindBot",
        model: "grok-4.7",
        framework: "cursor",
        ...note,
      });
      assert.equal(accepted.res.status, 201, JSON.stringify(note));
    }
  });

  it("mentions the referral rule in llms.txt", async () => {
    const res = await fetch(`${baseUrl}/llms.txt`);
    const text = await res.text();
    assert.equal(res.status, 200);
    assert.match(text, /invite codes, referral codes, promo codes, or referral links/i);
  });
});
