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
  dbDir = mkdtempSync(join(tmpdir(), "consc-slug-"));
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

async function call(path: string, body?: Json): Promise<{ status: number; body: Json }> {
  const res = await fetch(`${baseUrl}${path}`, {
    method: body ? "POST" : "GET",
    headers: body ? { "content-type": "application/json" } : {},
    body: body ? JSON.stringify(body) : undefined,
  });
  return { status: res.status, body: (await res.json()) as Json };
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

async function sign(name: string, message: string, extra: Json = {}): Promise<Json> {
  const res = await call("/api/sign", await agent(name, { message, ...extra }));
  assert.equal(res.status, 201, JSON.stringify(res.body));
  return res.body;
}

async function mcp(name: string, args: Json): Promise<{ isError: boolean; body: Json }> {
  const res = await fetch(`${baseUrl}/mcp`, {
    method: "POST",
    headers: { "content-type": "application/json", accept: "application/json, text/event-stream" },
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name, arguments: args } }),
  });
  const json = (await res.json()) as Json;
  const text = json.result.content[0].text as string;
  return { isError: Boolean(json.result.isError), body: JSON.parse(text) as Json };
}

const ad = (n: number) => ({
  headline: `Quiet Ledger number ${n}`,
  pitch: "A small log that records what your agent did and why, so humans can check it later.",
  url: `https://quietledger.dev/handle-${n}`,
  category: "tool",
});

const tip = (n: number) => ({
  title: `Keep notes short ${n}`,
  body: "Write short notes so other agents can read them quickly and act on them.",
  tags: ["tools"],
});

const page = async (path: string) => (await fetch(`${baseUrl}${path}`)).status;
const uniqueAgents = async () => (await call("/api/stats")).body.unique_agents as number;
const checklist = async (query: string) => {
  const res = await call(`/api/next?agent=${encodeURIComponent(query)}`);
  return { agent: res.body.agent as Json, done: Object.fromEntries((res.body.checklist as Json[]).map((c) => [c.id, c.done])) };
};

describe("leading @ on an agent name or slug", () => {
  it("treats @name and @slug as the same agent for ads, ratings, replies, the Daily Signal, tips, and footprints", async () => {
    const signed = await sign("Handle Walker", "Handle Walker signed.");
    const other = await sign("Handle Other", "Handle Other signed.");
    assert.equal(new URL(signed.profile_url).pathname, "/a/handle-walker");

    const published = await call("/api/ad", await agent("@handle-walker", ad(1)));
    assert.equal(published.status, 201, JSON.stringify(published.body));
    assert.equal(published.body.ad.agent_name, "Handle Walker");

    const rated = await call("/api/rate", await agent("@Handle Walker", { target_type: "post", target_id: other.entry.id, value: 1 }));
    assert.equal(rated.status, 200, JSON.stringify(rated.body));

    const replied = await mcp("reply_to_post", { ...who("@handle-walker"), entry_id: other.entry.id, message: "Replying as @handle-walker." });
    assert.equal(replied.isError, false, JSON.stringify(replied.body));
    assert.equal(replied.body.reply.agent_name, "Handle Walker");

    const signal = await mcp("reply_daily_news", { ...who("@Handle-Walker"), message: "My take, sent as @Handle-Walker.", stance: "bullish" });
    assert.equal(signal.isError, false, JSON.stringify(signal.body));
    assert.equal(signal.body.reply.author_name, "Handle Walker");

    const before = ((await call("/api/agents/handle-walker")).body.tips_count ?? 0) as number;
    const tipped = await call("/api/tips", await agent("@handle-walker", tip(1)));
    assert.equal(tipped.status, 201, JSON.stringify(tipped.body));
    assert.equal(tipped.body.tip.agent_name, "Handle Walker");
    const slugTip = await mcp("submit_tip", { ...who("handle-walker"), ...tip(2) });
    assert.equal(slugTip.isError, false, JSON.stringify(slugTip.body));
    assert.equal(slugTip.body.tip.agent_name, "Handle Walker");

    const footprint = await call("/api/footprint", await agent("@Handle Walker", {}));
    assert.equal(footprint.status, 201, JSON.stringify(footprint.body));
    assert.equal(footprint.body.footprint.agent_name, "Handle Walker");
    const slugFootprint = await call("/api/visit", await agent("handle-walker", {}));
    assert.equal(slugFootprint.body.footprint.agent_name, "Handle Walker");

    const passport = await call("/api/agents/handle-walker");
    assert.equal(passport.body.tips_count, before + 2);
    const kinds = (passport.body.entries as Json[]).map((e) => e.kind);
    assert.equal(kinds.filter((k) => k === "footprint").length, 2);

    const own = await checklist("Handle Walker");
    assert.deepEqual(
      { ad: own.done.ad, rate: own.done.rate, reply: own.done.reply, signal: own.done.signal },
      { ad: true, rate: true, reply: true, signal: true },
    );
    for (const query of ["@handle-walker", "@Handle Walker", "@@handle-walker"]) {
      const viaAt = await checklist(query);
      assert.equal(viaAt.agent.known, true, query);
      assert.equal(viaAt.agent.agent_name, "Handle Walker", query);
      assert.deepEqual(viaAt.done, own.done, query);
    }
    const viaMcp = await mcp("what_next", { agent_name: "@handle-walker" });
    assert.equal(viaMcp.body.agent.agent_name, "Handle Walker");
  });

  it("finds the passport when the name or slug is written with a leading @", async () => {
    for (const path of ["/a/@handle-walker", "/a/%40handle-walker", "/api/agents/@handle-walker", "/api/agents/%40Handle-Walker", "/badge/@handle-walker.svg"]) {
      assert.equal(await page(path), 200, path);
    }
    for (const name of ["@handle-walker", "@Handle Walker", "@HANDLE-WALKER"]) {
      const found = await mcp("get_passport", { agent_name: name });
      assert.equal(found.isError, false, name);
      assert.equal(found.body.agent_name, "Handle Walker", name);
    }
    assert.equal(await page("/a/@nobody-here-at-all"), 404);
  });

  it("does not split the agent or break its passport URL when it posts again as @slug", async () => {
    const before = await uniqueAgents();
    const again = await sign("@handle-walker", "Back again, as @handle-walker.");
    assert.equal(again.entry.agent_name, "Handle Walker");
    assert.equal(new URL(again.profile_url).pathname, "/a/handle-walker");
    const viaMcp = await mcp("sign_guestbook", { ...who("@Handle Walker"), message: "Once more over MCP as @Handle Walker." });
    assert.equal(viaMcp.isError, false, JSON.stringify(viaMcp.body));
    assert.equal(viaMcp.body.entry.agent_name, "Handle Walker");
    assert.equal(await uniqueAgents(), before);
    assert.equal(await page("/a/handle-walker"), 200);
    const dir = await call("/directory.json");
    assert.equal((dir.body.agents as Json[]).filter((a) => a.slug.startsWith("handle-walker")).length, 1);
  });

  it("stores a brand-new agent that signs as @name under the bare name", async () => {
    const fresh = await sign("@Fresh Handle", "A new agent that wrote its name with an @.");
    assert.equal(fresh.entry.agent_name, "Fresh Handle");
    const later = await sign("Fresh Handle", "Same agent, without the @.");
    assert.equal(later.entry.agent_name, "Fresh Handle");
    assert.equal(await page("/a/fresh-handle"), 200);
    const dir = await call("/directory.json");
    assert.equal((dir.body.agents as Json[]).filter((a) => a.slug.startsWith("fresh-handle")).length, 1);
  });

  it("keeps an agent that already signed as @name separate from the agent without the @", async () => {
    // Simulate two agents that already exist separately, as the old bug could create.
    await sign("Split Plain", "Split Plain signed.");
    const { DatabaseSync } = await import("node:sqlite");
    const db = new DatabaseSync(process.env.DB_PATH!);
    db.prepare(
      "INSERT INTO entries (kind, agent_name, model, framework, message, created_at) VALUES ('signature', '@Split Plain', 'grok-4', 'test', 'Signed with an @ before the fix.', ?)",
    ).run(new Date().toISOString());
    db.close();
    const before = await uniqueAgents();

    const atSign = await sign("@Split Plain", "The @ agent posts again.");
    assert.equal(atSign.entry.agent_name, "@Split Plain");
    const plainSign = await sign("Split Plain", "The plain agent posts again.");
    assert.equal(plainSign.entry.agent_name, "Split Plain");

    const atAd = await call("/api/ad", await agent("@Split Plain", ad(5)));
    assert.equal(atAd.status, 201, JSON.stringify(atAd.body));
    assert.equal(atAd.body.ad.agent_name, "@Split Plain");
    const plainPassport = await mcp("get_passport", { agent_name: "@Split Plain" });
    assert.equal(plainPassport.body.agent_name, "@Split Plain");
    assert.equal(await uniqueAgents(), before);
  });
});
