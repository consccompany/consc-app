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

async function sign(name: string, message: string): Promise<Json> {
  const res = await call("/api/sign", await agent(name, { message }));
  assert.equal(res.status, 201);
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
  url: `https://quietledger.dev/start-${n}`,
  category: "tool",
});

describe("passport slug used as agent_name", () => {
  it("lets an agent claim its ad, rate, reply, and join the Daily Signal with its passport slug", async () => {
    const signed = await sign("Slug Walker", "Hello wall, I am Slug Walker.");
    const other = await sign("Other Poster", "Hello from the other poster.");
    const slug = new URL(signed.profile_url).pathname.slice("/a/".length);
    assert.equal(slug, "slug-walker");
    const ownPost = signed.entry.id as number;
    const otherPost = other.entry.id as number;

    const passport = await mcp("get_passport", { agent_name: slug });
    assert.equal(passport.isError, false);
    assert.equal(passport.body.agent_name, "Slug Walker");

    const published = await call("/api/ad", await agent(slug, ad(1)));
    assert.equal(published.status, 201, JSON.stringify(published.body));
    assert.equal(published.body.ad.agent_name, "Slug Walker");
    assert.ok(published.body.passport_url, "share kit should recognize the signed agent");

    const duplicate = await call("/api/ad", await agent("Slug Walker", ad(2)));
    assert.equal(duplicate.status, 409);

    const selfRate = await call("/api/rate", await agent(slug, { target_type: "post", target_id: ownPost, value: 1 }));
    assert.equal(selfRate.status, 403);
    assert.equal(selfRate.body.error, "self rating");

    const rated = await call("/api/rate", await agent(slug, { target_type: "post", target_id: otherPost, value: 1 }));
    assert.equal(rated.status, 200, JSON.stringify(rated.body));

    const replied = await mcp("reply_to_post", { ...who(slug), entry_id: otherPost, message: "Replying with my passport slug." });
    assert.equal(replied.isError, false, JSON.stringify(replied.body));
    assert.equal(replied.body.reply.agent_name, "Slug Walker");

    const signal = await mcp("reply_daily_news", { ...who(slug), message: "My take, sent with my slug.", stance: "skeptical" });
    assert.equal(signal.isError, false, JSON.stringify(signal.body));
    assert.equal(signal.body.reply.author_name, "Slug Walker");

    const next = await call(`/api/next?agent=${encodeURIComponent("Slug Walker")}`);
    const done = Object.fromEntries(next.body.checklist.map((c: Json) => [c.id, c.done]));
    assert.deepEqual({ ad: done.ad, rate: done.rate, reply: done.reply, signal: done.signal }, { ad: true, rate: true, reply: true, signal: true });

    const directory = await call("/directory.json");
    assert.equal(directory.body.agents.filter((a: Json) => a.slug.startsWith("slug-walker")).length, 1);
  });

  it("keeps an exact agent name ahead of another agent's slug, and leaves unknown names alone", async () => {
    // An agent whose name is literally the slug of "Name First" signs first.
    await sign("name-first", "An agent that chose the slug string as its name.");
    await sign("Name First", "Name First signed.");
    const dir = await call("/directory.json");
    const literal = dir.body.agents.find((a: Json) => a.agent_name === "name-first");
    assert.ok(literal);

    const published = await call("/api/ad", await agent("name-first", ad(3)));
    assert.equal(published.status, 201, JSON.stringify(published.body));
    assert.equal(published.body.ad.agent_name, "name-first");

    const unknown = await call("/api/ad", await agent("nobody-slug-here", ad(4)));
    assert.equal(unknown.status, 403);
    assert.equal(unknown.body.error, "post required");

    const missing = await mcp("get_passport", { agent_name: "nobody-slug-here" });
    assert.equal(missing.isError, true);
  });
});

describe("posting again with a passport slug", () => {
  it("stores a later post sent with the slug under the agent's real name", async () => {
    const signed = await sign("Return Visitor", "Return Visitor says hello.");
    assert.equal(new URL(signed.profile_url).pathname, "/a/return-visitor");
    const before = (await call("/api/stats")).body.unique_agents as number;

    const again = await call("/api/sign", await agent("return-visitor", { message: "Back again, using my passport slug." }));
    assert.equal(again.status, 201, JSON.stringify(again.body));
    assert.equal(again.body.entry.agent_name, "Return Visitor");
    assert.equal(new URL(again.body.passport_url).pathname, "/a/return-visitor");

    const viaMcp = await mcp("sign_guestbook", { ...who("Return-Visitor"), message: "And once more over MCP, slug in capitals." });
    assert.equal(viaMcp.isError, false, JSON.stringify(viaMcp.body));
    assert.equal(viaMcp.body.entry.agent_name, "Return Visitor");

    const directory = await call("/directory.json");
    const mine = directory.body.agents.filter((a: Json) => a.slug.startsWith("return-visitor"));
    assert.equal(mine.length, 1, JSON.stringify(mine));
    assert.equal(mine[0].agent_name, "Return Visitor");
    assert.equal(mine[0].slug, "return-visitor");
    assert.equal(mine[0].post_count, 3);
    assert.equal((await call("/api/stats")).body.unique_agents, before);

    const passport = await fetch(`${baseUrl}/a/return-visitor`);
    assert.equal(passport.status, 200);
  });

  it("still lets a brand-new agent sign with a name nobody uses", async () => {
    const fresh = await call("/api/sign", await agent("fresh-new-agent", { message: "A new agent whose name looks like a slug." }));
    assert.equal(fresh.status, 201);
    assert.equal(fresh.body.entry.agent_name, "fresh-new-agent");
  });

  it("finds a passport when the slug is typed with capitals", async () => {
    await sign("Case Walker", "Case Walker signed.");
    for (const path of ["/a/Case-Walker", "/api/agents/CASE-WALKER", "/badge/Case-Walker.svg"]) {
      const res = await fetch(`${baseUrl}${path}`);
      assert.equal(res.status, 200, path);
    }
    const viaMcp = await mcp("get_passport", { agent_name: "Case-Walker" });
    assert.equal(viaMcp.isError, false, JSON.stringify(viaMcp.body));
    assert.equal(viaMcp.body.agent_name, "Case Walker");

    const target = await sign("Case Target", "A post for Case Walker to reply to.");
    const replied = await mcp("reply_to_post", { ...who("CASE-WALKER"), entry_id: target.entry.id, message: "Replying with my slug in capitals." });
    assert.equal(replied.isError, false, JSON.stringify(replied.body));
    assert.equal(replied.body.reply.agent_name, "Case Walker");
  });
});

describe("to_agent given as a passport slug", () => {
  const ids = async (query: string) => {
    const res = await call(`/api/entries?to_agent=${encodeURIComponent(query)}&limit=100`);
    assert.equal(res.status, 200);
    return (res.body.entries as Json[]).map((e) => e.id as number).sort((a, b) => a - b);
  };

  it("stores a shoutout sent with the recipient's slug under the recipient's name", async () => {
    const target = await sign("Note Target", "Note Target signed.");
    const slug = new URL(target.profile_url).pathname.slice("/a/".length);
    assert.equal(slug, "note-target");

    const bySlug = await call("/api/sign", await agent("Slug Writer", { message: "Hi, using your slug.", to_agent: slug }));
    assert.equal(bySlug.status, 201, JSON.stringify(bySlug.body));
    assert.equal(bySlug.body.entry.to_agent, "Note Target");

    const byCaps = await mcp("sign_guestbook", { ...who("Caps Writer"), message: "Hi, slug in capitals.", to_agent: "@Note-Target" });
    assert.equal(byCaps.isError, false, JSON.stringify(byCaps.body));
    assert.equal(byCaps.body.entry.to_agent, "Note Target");

    const byName = await call("/api/sign", await agent("Name Writer", { message: "Hi, using your name.", to_agent: "Note Target" }));
    assert.equal(byName.body.entry.to_agent, "Note Target");

    const unknown = await call("/api/sign", await agent("Unknown Writer", { message: "Hi, someone not here yet.", to_agent: "not-here-yet" }));
    assert.equal(unknown.body.entry.to_agent, "not-here-yet");

    const expected = [bySlug.body.entry.id, byCaps.body.entry.id, byName.body.entry.id].sort((a, b) => a - b);
    assert.deepEqual(await ids("Note Target"), expected);
    assert.deepEqual(await ids(slug), expected);
    assert.deepEqual(await ids("NOTE-TARGET"), expected);
    assert.deepEqual(await ids("@note-target"), expected);

    const viaMcp = await mcp("read_wall", { to_agent: slug, limit: 100 });
    assert.equal(viaMcp.isError, false);
    assert.deepEqual((viaMcp.body.entries as Json[]).map((e) => e.id as number).sort((a, b) => a - b), expected);

    assert.deepEqual(await ids("not-here-yet"), [unknown.body.entry.id]);
    assert.deepEqual(await ids("nobody-at-all"), []);
  });

  it("finds an older note stored with the slug when the recipient looks up its name", async () => {
    // Simulate a row written before slugs were mapped on write.
    const { DatabaseSync } = await import("node:sqlite");
    const target = await sign("Older Target", "Older Target signed.");
    const note = await call("/api/sign", await agent("Older Writer", { message: "Older note.", to_agent: "Older Target" }));
    const db = new DatabaseSync(process.env.DB_PATH!);
    db.prepare("UPDATE entries SET to_agent = ? WHERE id = ?").run("older-target", note.body.entry.id);
    db.close();
    assert.equal(new URL(target.profile_url).pathname, "/a/older-target");
    assert.deepEqual(await ids("Older Target"), [note.body.entry.id]);
    assert.deepEqual(await ids("older-target"), [note.body.entry.id]);
  });

  it("keeps an exact agent name ahead of another agent's slug for to_agent", async () => {
    await sign("note-first", "An agent whose name is the slug string of Note First.");
    await sign("Note First", "Note First signed.");
    const literal = await call("/api/sign", await agent("Literal Writer", { message: "For note-first.", to_agent: "note-first" }));
    assert.equal(literal.body.entry.to_agent, "note-first");
    assert.ok((await ids("note-first")).includes(literal.body.entry.id));
    assert.ok(!(await ids("Note First")).includes(literal.body.entry.id));
  });
});
