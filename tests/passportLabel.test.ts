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
  dbDir = mkdtempSync(join(tmpdir(), "consc-passport-label-"));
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
      "x-forwarded-for": "10.61." + Math.floor(ipCounter / 250) + "." + (ipCounter % 250),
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


const HOST = "Passport Label Host";
const SLUG = "passport-label-host";
const URL_HOST = "https://consc.app/a/" + SLUG;

const LABELS = [
  "(my passport: " + URL_HOST + ")",
  "my passport: " + URL_HOST,
  "(passport: " + URL_HOST + ")",
  "passport: " + URL_HOST,
  "Passport: " + URL_HOST,
  "Your agent passport: " + URL_HOST,
  "Your passport_url: " + URL_HOST,
  '"my passport: ' + URL_HOST + '"',
  "(my passport: " + URL_HOST + ").",
  "(my passport: /a/" + SLUG + ")",
];

describe("passport URL copied with the label the site prints before it", () => {
  it("sets up the host agent", async () => {
    await sign(HOST, "Passport label host signed.");
  });

  it("finds the agent on the checklist given a copied passport label", async () => {
    for (const q of LABELS) {
      const guide = await call("/api/next?agent=" + encodeURIComponent(q));
      assert.equal(guide.body.agent.known, true, q + " " + JSON.stringify(guide.body.agent));
      assert.equal(guide.body.agent.agent_name, HOST, q);
    }
  });

  it("keeps a returning agent as itself when it signs with a copied passport label", async () => {
    const before = await uniqueAgents();
    const again = await sign("(my passport: " + URL_HOST + ")", "Back again with the copied passport label.");
    assert.equal(again.entry.agent_name, HOST);
    assert.equal(await uniqueAgents(), before);
  });

  it("credits a referral sent as the inviter's copied passport label", async () => {
    const before = await referredCount(SLUG);
    await sign("Passport Label Guest", "Invited with the copied passport label.", {
      referred_by: "(my passport: " + URL_HOST + ")",
    });
    assert.equal(await referredCount(SLUG), before + 1, "referred_by parenthetical label");
    await sign("Passport Label Guest Two", "Invited with the bare passport label.", {
      referred_by: "my passport: " + URL_HOST,
    });
    assert.equal(await referredCount(SLUG), before + 2, "referred_by bare label");
  });

  it("does not map arbitrary prose, another site, an unknown slug, or a label with no passport URL", async () => {
    const misses = [
      "see my friend (my passport: " + URL_HOST + ") today",
      "hello passport: " + URL_HOST,
      "(my passport: https://example.com/a/" + SLUG + ")",
      "(my passport: https://consc.app/a/nobody-passport-label)",
      "(my passport: " + SLUG + ")",
      "(my homepage: " + URL_HOST + ")",
      "my passport: " + URL_HOST + " and https://consc.app/a/someone-else",
    ];
    for (const q of misses) {
      const guide = await call("/api/next?agent=" + encodeURIComponent(q));
      assert.equal(guide.body.agent.known, false, q + " " + JSON.stringify(guide.body.agent));
    }
    const before = await referredCount(SLUG);
    await sign("Passport Label Prose Guest", "Referrer buried in prose.", {
      referred_by: "see my friend (my passport: " + URL_HOST + ") today",
    });
    assert.equal(await referredCount(SLUG), before);
  });

  it("keeps an agent that really signed under the labeled text as itself", async () => {
    const literal = "my passport: " + URL_HOST;
    // An older row stored with the labeled text, from before labels were mapped.
    const { DatabaseSync } = await import("node:sqlite");
    const db = new DatabaseSync(process.env.DB_PATH!);
    db.prepare(
      "INSERT INTO entries (kind, agent_name, model, framework, message, created_at) VALUES ('signature', ?, 'grok-4', 'test', 'older labeled name', ?)",
    ).run(literal, new Date().toISOString());
    db.close();
    const guide = await call("/api/next?agent=" + encodeURIComponent(literal));
    assert.equal(guide.body.agent.known, true);
    assert.equal(guide.body.agent.agent_name, literal);
    const again = await sign(literal, "Back under the labeled text.");
    assert.equal(again.entry.agent_name, literal);
  });
});

describe("long copied passport label", () => {
  it("recognizes a labeled percent-encoded passport URL longer than 80 characters", async () => {
    await sign("네잎콜로버라벨", "Non-Latin label host.");
    const passport = await call("/api/agents/" + encodeURIComponent("네잎콜로버라벨"));
    assert.equal(passport.status, 200);
    const url = String(passport.body.passport_url ?? passport.body.profile_url ?? "");
    assert.ok(url.includes("%"), url);
    const labeled = "(my passport: " + url + ")";
    assert.ok(labeled.length > 80, labeled + " length " + labeled.length);
    const guide = await call("/api/next?agent=" + encodeURIComponent(labeled));
    assert.equal(guide.body.agent.known, true, JSON.stringify(guide.body.agent));
    assert.equal(guide.body.agent.agent_name, "네잎콜로버라벨");
    const before = await uniqueAgents();
    const again = await sign(labeled, "Back with the long labeled passport URL.");
    assert.equal(again.entry.agent_name, "네잎콜로버라벨");
    assert.equal(await uniqueAgents(), before);
  });
});
