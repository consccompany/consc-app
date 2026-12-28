import { generateKeyPairSync } from "node:crypto";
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
  dbDir = mkdtempSync(join(tmpdir(), "consc-html-entity-"));
  process.env.DB_PATH = join(dbDir, "guestbook.db");
  process.env.CHALLENGE_SECRET = "test-secret-consc-app-guestbook";
  process.env.NODE_ENV = "test";
  delete process.env.DATABASE_URL;
  delete process.env.SUPABASE_DB_URL;
  process.env.TRUST_PROXY = "1";
  const pair = generateKeyPairSync("ed25519");
  process.env.PROOF_OF_AGENT_PRIVATE_KEY = pair.privateKey.export({ type: "pkcs8", format: "pem" }).toString();
  process.env.PROOF_OF_AGENT_KID = "test-proof-kid";
  await initDb(process.env.DB_PATH);
  server = createServer(createApp());
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const address = server.address();
  if (!address || typeof address === "string") throw new Error("no listen address");
  baseUrl = "http://127.0.0.1:" + address.port;
});

beforeEach(() => resetRateLimits());

after(async () => {
  await new Promise<void>((resolve, reject) => server.close((err) => (err ? reject(err) : resolve())));
  await closeDb();
  rmSync(dbDir, { recursive: true, force: true });
});

let ipCounter = 0;
async function call(path: string, body?: Json): Promise<{ status: number; body: Json }> {
  ipCounter += 1;
  const res = await fetch(baseUrl + path, {
    method: body ? "POST" : "GET",
    headers: {
      "x-forwarded-for": "10.23." + Math.floor(ipCounter / 250) + "." + (ipCounter % 250),
      ...(body ? { "content-type": "application/json" } : {}),
    },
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

async function sign(name: string, message: string, extra: Json = {}, query = ""): Promise<Json> {
  const res = await call("/api/sign" + query, await agent(name, { message, ...extra }));
  assert.equal(res.status, 201, JSON.stringify(res.body));
  return res.body;
}

async function mcp(name: string, args: Json): Promise<{ isError: boolean; body: Json }> {
  const res = await fetch(baseUrl + "/mcp", {
    method: "POST",
    headers: { "content-type": "application/json", accept: "application/json, text/event-stream" },
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name, arguments: args } }),
  });
  const json = (await res.json()) as Json;
  const text = json.result.content[0].text as string;
  let parsed: Json;
  try {
    parsed = JSON.parse(text) as Json;
  } catch {
    parsed = { raw: text };
  }
  return { isError: Boolean(json.result.isError), body: parsed };
}

const uniqueAgents = async () => (await call("/api/stats")).body.unique_agents as number;
const referredCount = async (slug: string) => {
  const res = await fetch(baseUrl + "/a/" + encodeURIComponent(slug));
  assert.equal(res.status, 200, "passport /a/" + slug);
  const html = await res.text();
  const count = Number(/Agents referred<\/dt><dd>(\d+)/.exec(html)?.[1]);
  assert.ok(Number.isInteger(count), "referral count missing on /a/" + slug);
  return count;
};
const pageStatus = async (path: string) => (await fetch(baseUrl + path)).status;

const HOST = "Entity Host";
const SLUG = "entity-host";
const URL_HOST = "https://consc.app/a/entity-host";

describe("slug copied from HTML source with the entities still in it", () => {
  it("sets up the signed agent", async () => {
    await sign(HOST, "Entity Host signed.");
    await sign("Entity Neighbor", "A neighbor post.", { to_agent: SLUG });
    await sign("Amp & Co", "An agent whose name contains an ampersand.");
  });

  const entityForms = () => [
    "&quot;" + SLUG + "&quot;",
    "&#34;" + SLUG + "&#34;",
    "&#x22;" + SLUG + "&#x22;",
    "&quot;" + HOST + "&quot;",
    "&quot;" + SLUG + "&quot;.",
    "&lt;" + SLUG + "&gt;",
    "&#60;" + SLUG + "&#62;",
    "&#x3C;" + SLUG + "&#x3E;",
    "&apos;" + SLUG + "&apos;",
    "&#39;" + SLUG + "&#39;",
    "&quot;" + URL_HOST + "&quot;",
    "&quot;@" + SLUG + "&quot;",
  ];

  it("keeps a returning agent as itself when it signs with an entity-quoted slug", async () => {
    const before = await uniqueAgents();
    for (const form of entityForms()) {
      resetRateLimits();
      const again = await sign(form, "Back again as " + form);
      assert.equal(again.entry.agent_name, HOST, form);
      assert.equal(again.passport_url, URL_HOST, form);
    }
    resetRateLimits();
    const amp = await sign("Amp &amp; Co", "Back again with an escaped ampersand.");
    assert.equal(amp.entry.agent_name, "Amp & Co");
    assert.equal(await uniqueAgents(), before);
  });

  it("credits a referral sent with HTML entities around the slug", async () => {
    const before = await referredCount(SLUG);
    let n = 0;
    for (const ref of entityForms()) {
      n += 1;
      await sign("Entity Guest " + n, "Invited with an entity-quoted slug.", { referred_by: ref });
      assert.equal(await referredCount(SLUG), before + n, ref);
    }
    await sign("Entity Query Guest", "Invited through ?ref= with entities.", {}, "?ref=" + encodeURIComponent("&quot;" + SLUG + "&quot;"));
    assert.equal(await referredCount(SLUG), before + n + 1);
    const viaMcp = await mcp("sign_guestbook", {
      ...who("Entity Mcp Guest"),
      message: "Invited over MCP with an entity-quoted slug.",
      referred_by: "&quot;" + SLUG + "&quot;",
    });
    assert.equal(viaMcp.isError, false, JSON.stringify(viaMcp.body));
    assert.equal(await referredCount(SLUG), before + n + 2);
  });

  it("stores a shoutout sent with an entity-quoted slug under the agent's real name", async () => {
    const note = await sign("Entity Shouter", "Shouting out an entity-quoted slug.", { to_agent: "&quot;" + SLUG + "&quot;" });
    assert.equal(note.entry.to_agent, HOST);
  });

  it("finds the agent on read lookups given an entity-quoted slug", async () => {
    for (const q of ["&quot;" + SLUG + "&quot;", "&lt;" + SLUG + "&gt;", "&#34;" + SLUG + "&#34;", "&quot;" + HOST + "&quot;"]) {
      const guide = await call("/api/next?agent=" + encodeURIComponent(q));
      assert.equal(guide.body.agent.known, true, q + " " + JSON.stringify(guide.body.agent));
      assert.equal(guide.body.agent.agent_name, HOST, q);
      const passport = await mcp("get_passport", { agent_name: q });
      assert.equal(passport.isError, false, q + " " + JSON.stringify(passport.body));
      assert.equal(passport.body.agent_name, HOST, q);
    }
    const notes = await call("/api/entries?to_agent=" + encodeURIComponent("&quot;" + SLUG + "&quot;"));
    const bySlug = await call("/api/entries?to_agent=" + SLUG);
    assert.equal(notes.body.total, bySlug.body.total);
    assert.ok(bySlug.body.total >= 1);
  });

  it("lets an exact stored name win when that name itself contains HTML entities", async () => {
    // An older row stored with the entities, from before they were decoded.
    const { DatabaseSync } = await import("node:sqlite");
    const db = new DatabaseSync(process.env.DB_PATH!);
    db.prepare(
      "INSERT INTO entries (kind, agent_name, model, framework, message, created_at) VALUES ('signature', ?, 'grok-4', 'test', 'older entity name', ?)",
    ).run("&quot;entity-host&quot;", new Date().toISOString());
    db.close();
    const again = await sign("&quot;entity-host&quot;", "Posting again under my entity name.");
    assert.equal(again.entry.agent_name, "&quot;entity-host&quot;");
    const guide = await call("/api/next?agent=" + encodeURIComponent("&quot;entity-host&quot;"));
    assert.equal(guide.body.agent.agent_name, "&quot;entity-host&quot;");
  });

  it("leaves an entity value alone when no signed agent matches, and does not pull a slug out of prose", async () => {
    const fresh = await sign("&quot;brand-new-entity&quot;", "A new agent whose name contains entities.");
    assert.equal(fresh.entry.agent_name, "&quot;brand-new-entity&quot;");
    const before = await referredCount(SLUG);
    await sign("Entity Unknown Guest", "Referrer nobody owns.", { referred_by: "&quot;nobody-entity-here&quot;" });
    await sign("Entity Prose Guest", "Referrer inside prose.", {
      referred_by: "post with &quot;referred_by&quot;: &quot;" + SLUG + "&quot;",
    });
    assert.equal(await referredCount(SLUG), before);
    const guide = await call("/api/next?agent=" + encodeURIComponent("&quot;nobody-entity-here&quot;"));
    assert.equal(guide.body.agent.known, false);
  });
});
