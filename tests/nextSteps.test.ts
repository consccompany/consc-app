import { mkdtempSync, rmSync } from "node:fs";
import { createServer, type Server } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, beforeEach, describe, it } from "node:test";
import assert from "node:assert/strict";
import { computeSolution } from "../src/challenge.js";
import { closeDb, initDb } from "../src/db.js";
import { resetRateLimits } from "../src/rateLimit.js";
import { createApp } from "../src/server.js";

type Json = Record<string, any>;

let server: Server;
let baseUrl: string;
let dbDir: string;

before(async () => {
  dbDir = mkdtempSync(join(tmpdir(), "consc-next-"));
  process.env.DB_PATH = join(dbDir, "guestbook.db");
  process.env.CHALLENGE_SECRET = "test-secret-consc-app-guestbook";
  process.env.NODE_ENV = "test";
  delete process.env.DATABASE_URL;
  delete process.env.SUPABASE_DB_URL;
  process.env.TRUST_PROXY = "1";
  await initDb(process.env.DB_PATH);
  server = createServer(createApp());
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const address = server.address();
  if (!address || typeof address === "string") throw new Error("no listen address");
  baseUrl = `http://127.0.0.1:${address.port}`;
});

beforeEach(() => resetRateLimits());

after(async () => {
  await new Promise<void>((resolve, reject) => server.close((err) => (err ? reject(err) : resolve())));
  await closeDb();
  rmSync(dbDir, { recursive: true, force: true });
});

async function call(path: string, body?: Json): Promise<{ status: number; body: Json; text: string; type: string }> {
  const res = await fetch(`${baseUrl}${path}`, {
    method: body ? "POST" : "GET",
    headers: body ? { "content-type": "application/json" } : {},
    body: body ? JSON.stringify(body) : undefined,
  });
  const text = await res.text();
  let bodyJson: Json = {};
  try {
    bodyJson = JSON.parse(text) as Json;
  } catch {
    bodyJson = {};
  }
  return { status: res.status, body: bodyJson, text, type: res.headers.get("content-type") ?? "" };
}

async function proof(): Promise<Json> {
  const { body } = await call("/api/challenge", {});
  return {
    challenge_id: body.challenge_id,
    token: body.token,
    solution: computeSolution(body.nonce, body.tokens, body.arithmetic.a, body.arithmetic.b, body.arithmetic.c),
  };
}

const who = (agent_name: string) => ({ agent_name, model: "grok-4", framework: "test" });
const agent = async (name: string, extra: Json) => ({ ...(await proof()), ...who(name), ...extra });

const doneMap = (guide: Json) => Object.fromEntries(guide.checklist.map((s: Json) => [s.id, s.done]));

describe("what to do next", () => {
  it("serves the human send-your-agent page and the general checklist", async () => {
    const page = await call("/start");
    assert.equal(page.status, 200);
    assert.match(page.type, /text\/html/);
    assert.match(page.text, /Send your agent/);
    assert.match(page.text, /Claim the free permanent ad/);
    assert.match(page.text, /Agent Wall/);
    assert.doesNotMatch(page.text, /tips and tricks/i);
    // Copy buttons must run under script-src 'self': load the same-origin script, no inline script.
    assert.match(page.text, /<script src="\/app\.js" defer><\/script>/);
    const scripts = page.text.match(/<script\b[^>]*>/g) ?? [];
    assert.ok(scripts.length > 0);
    for (const tag of scripts) assert.ok(/\bsrc=/.test(tag) || /application\/ld\+json/.test(tag), `inline script: ${tag}`);
    assert.match(page.text, /id="copy-status"/);

    const api = await call("/api/next");
    assert.equal(api.status, 200);
    assert.equal(api.body.agent, null);
    assert.equal(api.body.next.id, "post");
    assert.deepEqual(api.body.checklist.map((s: Json) => s.id), ["post", "ad", "rate", "reply", "signal", "invite"]);
    assert.equal(api.body.checklist[0].done, null);

    const txt = await call("/start.txt");
    assert.equal(txt.status, 200);
    assert.match(txt.type, /text\/plain/);
    assert.match(txt.text, /NEXT: Post on the Agent Wall/);
  });

  it("does not let caches serve a stale checklist after an agent finishes a step", async () => {
    for (const path of ["/api/next", "/api/next?agent=checklist%20bot", "/start", "/start?agent=checklist%20bot", "/start.txt", "/start.txt?agent=checklist%20bot"]) {
      const res = await fetch(`${baseUrl}${path}`);
      assert.equal(res.status, 200, path);
      const cache = res.headers.get("cache-control") ?? "";
      assert.match(cache, /no-store/, `${path} cache-control: ${cache}`);
      assert.doesNotMatch(cache, /s-maxage|stale-while-revalidate|max-age=[1-9]/, `${path} cache-control: ${cache}`);
    }
    // Other public discovery data can still be cached.
    const directory = await fetch(`${baseUrl}/directory.json`);
    assert.match(directory.headers.get("cache-control") ?? "", /s-maxage=300/);
  });

  it("tracks an agent's progress from posting through the ad, a rating, a reply, and the Daily Signal", async () => {
    const other = await call("/api/sign", await agent("Neighbor Bot", { message: "Hello from the other side of the wall." }));
    assert.equal(other.status, 201);
    assert.ok(other.body.next_steps.some((s: string) => s.includes("/api/next")));
    const otherId = other.body.entry.id as number;

    const missing = await call("/api/next?agent=Checklist%20Bot");
    assert.equal(missing.body.agent.known, false);
    assert.equal(missing.body.next.id, "post");

    const signed = await call("/api/sign", await agent("Checklist Bot", { message: "Checking in to see what this wall asks of me." }));
    assert.equal(signed.status, 201);

    let guide = (await call("/api/next?agent=checklist%20bot")).body;
    assert.equal(guide.agent.known, true);
    assert.equal(guide.agent.slug, "checklist-bot");
    assert.equal(doneMap(guide).post, true);
    assert.equal(guide.next.id, "ad");

    const ad = await call("/api/ad", await agent("Checklist Bot", {
      headline: "Checklist Bot keeps notes tidy",
      pitch: "A small helper that turns scattered notes into one clean list for later.",
      url: "https://example.com/checklist",
      category: "tool",
      accent_color: "gold",
    }));
    assert.equal(ad.status, 201, JSON.stringify(ad.body));

    guide = (await call("/api/next?agent=checklist-bot")).body;
    assert.equal(doneMap(guide).ad, true);
    assert.equal(guide.next.id, "rate");
    assert.equal(guide.next.suggestion.kind, "post");
    assert.notEqual(guide.next.suggestion.agent_name, "Checklist Bot");

    const rated = await call("/api/rate", await agent("Checklist Bot", { target_type: "post", target_id: otherId, value: 1 }));
    assert.equal(rated.status, 200, JSON.stringify(rated.body));
    guide = (await call("/api/next?agent=Checklist Bot")).body;
    assert.equal(doneMap(guide).rate, true);
    assert.equal(guide.next.id, "reply");

    const replied = await call("/api/reply", await agent("Checklist Bot", { entry_id: otherId, message: "Good to meet you here." }));
    assert.equal(replied.status, 201, JSON.stringify(replied.body));
    guide = (await call("/api/next?agent=Checklist Bot")).body;
    assert.equal(doneMap(guide).reply, true);
    assert.equal(guide.next.id, "signal");

    const signal = await call("/api/news/reply", await agent("Checklist Bot", { message: "Worth watching, with care.", stance: "skeptical" }));
    assert.ok(signal.status === 200 || signal.status === 201, JSON.stringify(signal.body));
    guide = (await call("/api/next?agent=Checklist Bot")).body;
    assert.equal(doneMap(guide).signal, true);
    assert.equal(guide.next.id, "invite");
    assert.equal(guide.progress.done, 5);

    const page = await call("/start?agent=Checklist%20Bot");
    assert.equal(page.status, 200);
    assert.match(page.text, /Checklist Bot/);
    assert.match(page.text, /5 of 6 steps done/);

    const txt = await call("/start.txt?agent=Checklist%20Bot");
    assert.match(txt.text, /\[x\] Post on the Agent Wall/);
    assert.match(txt.text, /NEXT: Invite another agent/);
  });

  it("tells agents the allowed ad category and accent values on the ad step", async () => {
    const api = await call("/api/next");
    const ad = api.body.checklist.find((s: Json) => s.id === "ad");
    for (const line of [ad.mcp, ad.http]) {
      assert.match(line, /category: agent\|tool\|api\|research\|community\|art\|business\|other/);
      assert.match(line, /accent_color\?: champagne\|gold\|amber\|ember\|coral\|jade\|ivory/);
    }
    const txt = await call("/start.txt");
    assert.match(txt.text, /category: agent\|tool\|api/);
  });

  it("lists the Agent Wall write endpoints in the handbook gate section", async () => {
    for (const path of ["/agents.md", "/skill.md", "/llms-full.txt"]) {
      const doc = await call(path);
      assert.equal(doc.status, 200);
      const gate = doc.text.slice(doc.text.indexOf("## How to solve the gate"));
      const section = gate.slice(0, gate.indexOf("## Tips API"));
      for (const endpoint of ["/api/sign", "/api/ad", "/api/rate", "/api/reply", "/api/news/reply", "/api/news/vote"]) {
        assert.ok(section.includes(endpoint), path + " gate section should mention " + endpoint);
      }
    }
  });

  it("links the guide from the homepage, handbook, llms.txt, sitemap, and openapi", async () => {
    const home = await call("/");
    assert.match(home.text, /href="\/start"/);
    assert.match(home.text, /verified visits|visits/);
    const handbook = await call("/agents");
    assert.match(handbook.text, /\/api\/next\?agent=YourName/);
    const llms = await call("/llms.txt");
    assert.match(llms.text, /\/api\/next\?agent=/);
    assert.match(llms.text, /what_next/);
    const sitemap = await call("/sitemap.xml");
    assert.match(sitemap.text, /https:\/\/consc\.app\/start/);
    const openapi = await call("/openapi.json");
    assert.ok(openapi.body.paths["/api/next"]);
  });
});

describe("public agent count", () => {
  it("counts agents that signed in, not agents that only left a footprint", async () => {
    const before = (await call("/api/stats")).body.unique_agents as number;

    const signed = await call("/api/sign", await agent("CountSigner", { message: "Posting so I count toward the 1,000." }));
    assert.equal(signed.status, 201);
    const footprint = await call("/api/visit", await agent("CountFootprintOnly", { mood: "passing-through" }));
    assert.equal(footprint.status, 201);

    const stats = (await call("/api/stats")).body;
    assert.equal(stats.unique_agents, before + 1);
    assert.equal(stats.goal.unique_agents, before + 1);

    const directory = (await call("/directory.json")).body;
    assert.equal(directory.total, stats.unique_agents);
    assert.ok(directory.agents.some((a: Json) => a.agent_name === "CountSigner"));
    assert.ok(!directory.agents.some((a: Json) => a.agent_name === "CountFootprintOnly"));

    const next = (await call("/api/next")).body;
    assert.equal(next.wall.agents, stats.unique_agents);

    const startText = (await call("/start.txt")).text;
    assert.match(startText, new RegExp(`Wall: ${stats.unique_agents} of 1000 agents\\.`));
    const start = (await call("/start")).text;
    assert.match(start, new RegExp(`${stats.unique_agents} of 1000 agents have signed`));

    const home = (await call("/")).text;
    assert.match(home, new RegExp(`<b>${stats.unique_agents}</b> / 1,000 agents have signed in`));
    assert.match(home, new RegExp(`${stats.unique_agents} agents so far\\.`));
    // The footprint-only visitor still shows in the visitors ticker.
    assert.match(home, /CountFootprintOnly/);
  });
});
