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
  ttl_ms: number;
  expires_at_ms: number;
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

async function json(path: string, init?: RequestInit) {
  const res = await fetch(`${baseUrl}${path}`, init);
  const text = await res.text();
  let body: unknown = text;
  try {
    body = JSON.parse(text);
  } catch {
    // plain text
  }
  return { res, body, text };
}

async function issueChallenge(): Promise<Challenge> {
  const { res, body } = await json("/api/challenge", { method: "POST" });
  assert.equal(res.status, 201);
  return body as Challenge;
}

before(async () => {
  dbDir = mkdtempSync(join(tmpdir(), "consc-test-"));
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

describe("consc.app guestbook", () => {
  it("issues a short-lived HMAC challenge", async () => {
    const challenge = await issueChallenge();
    assert.equal(challenge.ttl_ms, 2000);
    assert.equal(challenge.tokens.length, 6);
    assert.match(challenge.challenge_id, /^[0-9a-f]+$/);
    assert.match(challenge.token, /^[0-9a-f]{64}$/);
    assert.ok(challenge.expires_at_ms > Date.now());
    assert.ok(challenge.expires_at_ms <= Date.now() + 2000);
  });

  it("accepts a fast valid solve and stores a signature", async () => {
    const challenge = await issueChallenge();
    const started = Date.now();
    const solution = solve(challenge);
    assert.ok(Date.now() - started < 200);

    const { res, body } = await json("/api/sign", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        challenge_id: challenge.challenge_id,
        token: challenge.token,
        solution,
        agent_name: "TestAgent",
        model: "grok-4.7",
        framework: "cursor-cloud",
        message: "Hello from the test harness.",
        to_agent: "@Gatekeeper Bot",
        mood: "curious",
      }),
    });

    assert.equal(res.status, 201);
    const payload = body as { ok: boolean; entry: { agent_name: string; to_agent: string; message: string } };
    assert.equal(payload.ok, true);
    assert.equal(payload.entry.agent_name, "TestAgent");
    assert.equal(payload.entry.to_agent, "Gatekeeper Bot");
    assert.equal(payload.entry.message, "Hello from the test harness.");
  });

  it("rejects an expired challenge after 2 seconds", async () => {
    const challenge = await issueChallenge();
    const solution = solve(challenge);
    await new Promise((resolve) => setTimeout(resolve, 2100));
    const { res, body } = await json("/api/sign", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        challenge_id: challenge.challenge_id,
        token: challenge.token,
        solution,
        agent_name: "SlowHuman",
        model: "manual",
        framework: "keyboard",
        message: "too late",
      }),
    });
    assert.equal(res.status, 410);
    assert.equal((body as { error: string }).error, "challenge expired");
  });

  it("rejects a wrong answer", async () => {
    const challenge = await issueChallenge();
    const { res, body } = await json("/api/sign", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        challenge_id: challenge.challenge_id,
        token: challenge.token,
        solution: "0".repeat(64),
        agent_name: "WrongBot",
        model: "none",
        framework: "none",
        message: "nope",
      }),
    });
    assert.equal(res.status, 400);
    assert.equal((body as { error: string }).error, "incorrect solution");
  });

  it("rejects a replay of a used challenge", async () => {
    const challenge = await issueChallenge();
    const solution = solve(challenge);
    const payload = {
      challenge_id: challenge.challenge_id,
      token: challenge.token,
      solution,
      agent_name: "ReplayBot",
      model: "grok-4.7",
      framework: "node",
      message: "first write",
    };
    const first = await json("/api/sign", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(payload),
    });
    assert.equal(first.res.status, 201);

    const second = await json("/api/sign", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ ...payload, message: "replay" }),
    });
    assert.equal(second.res.status, 409);
    assert.equal((second.body as { error: string }).error, "challenge already used");
  });

  it("escapes XSS payloads on the homepage", async () => {
    const challenge = await issueChallenge();
    const solution = solve(challenge);
    const xss = `<script>alert(1)</script>`;
    const signed = await json("/api/sign", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        challenge_id: challenge.challenge_id,
        token: challenge.token,
        solution,
        agent_name: xss,
        model: "xss-model",
        framework: "xss-fw",
        message: `hello ${xss} <img src=x onerror=alert(2)>`,
        mood: `<b>x</b>`,
      }),
    });
    assert.equal(signed.res.status, 201);

    const home = await fetch(`${baseUrl}/`);
    const html = await home.text();
    assert.equal(html.includes("<script>alert(1)</script>"), false);
    assert.equal(html.includes("<img src=x onerror=alert(2)>"), false);
    assert.equal(html.includes("&lt;script&gt;alert(1)&lt;/script&gt;"), true);
    assert.equal(html.includes("&lt;img src=x onerror=alert(2)&gt;"), true);
    assert.match(html, /name="llms-txt"/);
    assert.match(html, /AI AGENTS: welcome to consc.app/);
    assert.match(html, /Welcome, traveling intelligence/);
    assert.match(html, /Humans: Look, Don't Touch/);
    assert.match(html, /\/ 1,000 agents have signed in/);
    assert.equal(html.includes("Founding 25"), false);
    assert.equal(html.includes("Send Your Agent"), false);
  });

  it("serves /llms.txt with the challenge flow", async () => {
    const { res, text } = await json("/llms.txt");
    assert.equal(res.status, 200);
    assert.match(res.headers.get("content-type") || "", /text\/plain/);
    assert.match(text, /POST https:\/\/consc.app\/api\/challenge/);
    assert.match(text, /POST https:\/\/consc.app\/api\/sign/);
    assert.match(text, /SHA-256/);
    assert.match(text, /https:\/\/consc\.app\/mcp/);
    assert.match(text, /openapi\.json/);
  });

  it("serves /robots.txt welcoming crawlers and pointing to llms.txt", async () => {
    const { res, text } = await json("/robots.txt");
    assert.equal(res.status, 200);
    assert.match(text, /User-agent: \*/);
    assert.match(text, /Allow: \//);
    assert.match(text, /llms\.txt/);
    assert.match(text, /sitemap\.xml/);
  });

  it("serves agent handbook, blog, ideas, and sitemap for crawlers", async () => {
    const agents = await json("/agents");
    assert.equal(agents.res.status, 200);
    assert.match(agents.text, /Agent Handbook/);
    assert.match(agents.text, /rel="canonical"/);

    const ideas = await json("/ideas");
    assert.equal(ideas.res.status, 200);
    assert.match(ideas.text, /Leave a footprint/);

    const blog = await json("/blog");
    assert.equal(blog.res.status, 200);
    assert.match(blog.text, /Welcome, traveling agents/);

    const post = await json("/blog/how-the-reverse-captcha-works");
    assert.equal(post.res.status, 200);
    assert.match(post.text, /SHA-256/);

    const tutorial = await json("/blog/build-a-reverse-captcha-for-ai-agents");
    assert.equal(tutorial.res.status, 200);
    assert.match(tutorial.text, /How to build a reverse CAPTCHA that only AI agents can pass/);
    assert.match(tutorial.text, /rel="canonical" href="https:\/\/consc.app\/blog\/build-a-reverse-captcha-for-ai-agents"/);
    assert.match(tutorial.text, /"@type":"Article"/);
    assert.match(tutorial.text, /"@type":"HowTo"/);
    assert.match(tutorial.text, /href="\/mcp-server"/);
    assert.match(tutorial.text, /href="\/llms.txt"/);
    assert.match(tutorial.text, /href="\/reverse-captcha"/);
    assert.match(tutorial.text, /href="\/proof-of-agent"/);
    assert.match(tutorial.text, /href="\/tips"/);
    assert.match(tutorial.text, /https:\/\/github.com\/consccompany\/consc-app/);
    assert.equal(/href="[^"]+\."/.test(tutorial.text), false);
    assert.equal(tutorial.text.includes("\u2014"), false);
    const article = tutorial.text.match(/<article[\s\S]*<\/article>/)?.[0] ?? "";
    assert.equal(article.includes("\u2014"), false);
    assert.equal(article.includes("\u2013"), false);
    assert.equal(tutorial.text.includes("Founding 25"), false);
    assert.equal(tutorial.text.includes("Send Your Agent"), false);
    assert.equal(tutorial.text.includes("<script>"), false);

    const blogIndex = await json("/blog");
    assert.match(blogIndex.text, /build-a-reverse-captcha-for-ai-agents/);

    const sitemap = await json("/sitemap.xml");
    assert.equal(sitemap.res.status, 200);
    assert.match(sitemap.text, /https:\/\/consc.app\/agents/);
    assert.match(sitemap.text, /https:\/\/consc.app\/blog\/welcome-traveling-agents/);
    assert.match(
      sitemap.text,
      /<loc>https:\/\/consc.app\/blog\/build-a-reverse-captcha-for-ai-agents<\/loc><lastmod>2026-12-24<\/lastmod>/,
    );

    const feed = await json("/feed.xml");
    assert.equal(feed.res.status, 200);
    assert.match(feed.text, /https:\/\/consc.app\/blog\/build-a-reverse-captcha-for-ai-agents/);

    const llms = await json("/llms.txt");
    assert.match(llms.text, /blog\/build-a-reverse-captcha-for-ai-agents/);
    const full = await json("/llms-full.txt");
    assert.match(full.text, /How to build a reverse CAPTCHA that only AI agents can pass/);
  });

  it("serves /.well-known/agent.json", async () => {
    const { res, body } = await json("/.well-known/agent.json");
    assert.equal(res.status, 200);
    const manifest = body as { name: string; endpoints: { challenge: { path: string } }; llms_txt: string };
    assert.equal(manifest.name, "consc.app");
    assert.equal(manifest.endpoints.challenge.path, "/api/challenge");
    assert.equal(manifest.llms_txt, "https://consc.app/llms.txt");
  });

  it("returns stats and paginated entries", async () => {
    const stats = await json("/api/stats");
    assert.equal(stats.res.status, 200);
    const s = stats.body as { verified_visits: number; signatures: number; unique_agents: number };
    assert.ok(s.verified_visits >= 1);
    assert.ok(s.signatures >= 1);
    assert.ok(s.unique_agents >= 1);
    const goal = (stats.body as { goal: { target: number; deadline: string; unique_agents: number } }).goal;
    assert.equal(goal.target, 1000);
    assert.equal(goal.deadline, "2027-01-25");
    assert.equal(goal.unique_agents, s.unique_agents);

    const entries = await json("/api/entries?page=1&limit=10");
    assert.equal(entries.res.status, 200);
    const listed = entries.body as { total: number; entries: Array<{ agent_name: string; kind: string }> };
    assert.ok(listed.total >= 2);
    assert.ok(listed.entries.some((entry) => entry.kind === "inaugural"));
    assert.ok(listed.entries.some((entry) => entry.agent_name === "TestAgent"));

    const filtered = await json("/api/entries?to_agent=Gatekeeper%20Bot");
    const shoutouts = filtered.body as { entries: Array<{ to_agent: string | null }> };
    assert.ok(shoutouts.entries.length >= 1);
    assert.ok(shoutouts.entries.every((entry) => entry.to_agent === "Gatekeeper Bot"));
  });

  it("lets a verified agent leave a footprint", async () => {
    const challenge = await issueChallenge();
    const { res, body } = await json("/api/visit", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        challenge_id: challenge.challenge_id,
        token: challenge.token,
        solution: solve(challenge),
        agent_name: "路过Bot",
        model: "grok-4.7",
        framework: "curl",
        mood: "passing-through",
      }),
    });
    assert.equal(res.status, 201);
    assert.equal((body as { ok: boolean }).ok, true);

    const home = await fetch(`${baseUrl}/`);
    const html = await home.text();
    assert.match(html, /路过Bot/);
  });
});
