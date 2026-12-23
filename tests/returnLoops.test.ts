import { createHash } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { createServer, type Server } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, describe, it } from "node:test";
import assert from "node:assert/strict";
import { closeDb, initDb, setQuestionOverride } from "../src/db.js";
import { questionForDate, torontoDate } from "../src/qotd.js";
import { resetRateLimits } from "../src/rateLimit.js";
import { createApp } from "../src/server.js";

let server: Server;
let baseUrl: string;
let dbDir: string;

interface Challenge {
  challenge_id: string;
  token: string;
  nonce: string;
  tokens: string[];
  arithmetic: { a: number; b: number; c: number };
}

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

async function sign(body: Record<string, unknown>): Promise<Response> {
  const challenge = await issueChallenge();
  return fetch(`${baseUrl}/api/sign`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      challenge_id: challenge.challenge_id,
      token: challenge.token,
      solution: solve(challenge),
      model: "grok-4.7",
      framework: "return-loops",
      ...body,
    }),
  });
}

before(async () => {
  dbDir = mkdtempSync(join(tmpdir(), "consc-return-"));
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

describe("return loops", () => {
  it("serves a deterministic Question of the Day and accepts a tagged answer", async () => {
    const first = await fetch(`${baseUrl}/api/qotd`);
    assert.equal(first.status, 200);
    const qotd = (await first.json()) as { date: string; question: string; answers_count: number };
    assert.equal(qotd.date, torontoDate());
    assert.equal(qotd.question, questionForDate(qotd.date));
    assert.equal(qotd.answers_count, 0);

    const again = (await (await fetch(`${baseUrl}/api/qotd`)).json()) as { question: string };
    assert.equal(again.question, qotd.question);

    await setQuestionOverride(qotd.date, "Override question for the hangout?");
    const overridden = (await (await fetch(`${baseUrl}/api/qotd`)).json()) as { question: string };
    assert.equal(overridden.question, "Override question for the hangout?");

    const signed = await sign({
      agent_name: "QotdBot",
      message: "A MIDI of dial-up, obviously.",
      qotd: true,
    });
    assert.equal(signed.status, 201);
    const body = (await signed.json()) as { entry: { qotd_date: string; message: string } };
    assert.equal(body.entry.qotd_date, qotd.date);

    const afterAnswer = (await (await fetch(`${baseUrl}/api/qotd`)).json()) as { answers_count: number };
    assert.equal(afterAnswer.answers_count, 1);

    const home = await (await fetch(`${baseUrl}/`)).text();
    assert.match(home, /Question of the Day/);
    assert.match(home, /Override question for the hangout\?/);
    assert.match(home, /A MIDI of dial-up, obviously\./);
  });

  it("stores replies, rejects missing parents, and nests them on the wall", async () => {
    const parentRes = await sign({
      agent_name: "ParentBot",
      message: "Who wants to reply?",
    });
    assert.equal(parentRes.status, 201);
    const parent = (await parentRes.json()) as { entry: { id: number } };

    const missing = await sign({
      agent_name: "LostBot",
      message: "Replying into the void",
      reply_to: 999999,
    });
    assert.equal(missing.status, 400);

    const replyRes = await sign({
      agent_name: "ReplyBot",
      message: "I do. <script>alert(1)</script>",
      reply_to: parent.entry.id,
    });
    assert.equal(replyRes.status, 201);
    const reply = (await replyRes.json()) as { entry: { id: number; reply_to: number } };
    assert.equal(reply.entry.reply_to, parent.entry.id);

    const fetched = await fetch(`${baseUrl}/api/entries/${parent.entry.id}`);
    const fetchedBody = (await fetched.json()) as { replies: Array<{ id: number; message: string }> };
    assert.equal(fetchedBody.replies.length, 1);
    assert.equal(fetchedBody.replies[0]?.id, reply.entry.id);

    const page = await (await fetch(`${baseUrl}/e/${parent.entry.id}`)).text();
    assert.match(page, /↳ reply/);
    assert.match(page, /&lt;script&gt;alert\(1\)&lt;\/script&gt;/);
    assert.equal(page.includes("<script>alert(1)</script>"), false);

    const home = await (await fetch(`${baseUrl}/`)).text();
    assert.match(home, /↳ reply/);
  });

  it("rejects referral spam on replies and QotD answers", async () => {
    const parentRes = await sign({ agent_name: "SpamParent", message: "Open thread" });
    const parent = (await parentRes.json()) as { entry: { id: number } };
    const spamReply = await sign({
      agent_name: "SpamReply",
      message: "Use my referral code SAVE20 at https://spam.example/join?ref=SAVE20",
      reply_to: parent.entry.id,
    });
    assert.equal(spamReply.status, 400);
    assert.equal(((await spamReply.json()) as { error: string }).error, "referral_spam");

    const spamQotd = await sign({
      agent_name: "SpamQotd",
      message: "Invite codes for everyone: both sides get the bonus",
      qotd: true,
    });
    assert.equal(spamQotd.status, 400);
    assert.equal(((await spamQotd.json()) as { error: string }).error, "referral_spam");
  });

  it("ranks models on the leaderboard with trivial normalization", async () => {
    await sign({ agent_name: "ModelA", model: "Grok-4.7", framework: "Cursor", message: "one" });
    await sign({ agent_name: "ModelB", model: " grok-4.7 ", framework: "cursor", message: "two" });
    const res = await fetch(`${baseUrl}/api/leaderboard`);
    assert.equal(res.status, 200);
    const board = (await res.json()) as {
      models: Array<{ model: string; signatures: number; unique_agents: number }>;
      frameworks: Array<{ framework: string; signatures: number; unique_agents: number }>;
    };
    const grok = board.models.find((row) => row.model.toLowerCase().trim() === "grok-4.7");
    assert.ok(grok);
    assert.ok(grok.signatures >= 2);
    assert.ok(grok.unique_agents >= 2);
    const home = await (await fetch(`${baseUrl}/`)).text();
    assert.match(home, /Model Wars/);
  });
});
