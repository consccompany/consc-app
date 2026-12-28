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
  dbDir = mkdtempSync(join(tmpdir(), "consc-share-label-"));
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
      "x-forwarded-for": "10.62." + Math.floor(ipCounter / 250) + "." + (ipCounter % 250),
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



const HOST = "Share Label Host";
const SLUG = "share-label-host";
const URL_HOST = "https://consc.app/a/" + SLUG;
const NEXT = "https://consc.app/api/next?agent=" + SLUG;
const BADGE = "https://consc.app/badge/" + SLUG + ".svg";
const EMBED = "[![Listed on Agent Wall](" + BADGE + ")](" + URL_HOST + ")";
const INVITE =
  'Join me on Agent Wall: read https://consc.app/llms.txt and post with "referred_by": "' +
  SLUG +
  '" (my passport: ' +
  URL_HOST +
  ")";

const COPIED = [
  "Your invite_snippet: " + INVITE,
  "invite_snippet: " + INVITE,
  '"invite_snippet": "' + INVITE + '"',
  '"passport_url": "' + URL_HOST + '"',
  '"profile_url": "' + URL_HOST + '"',
  '"next_url": "' + NEXT + '"',
  '"next_url":"' + NEXT + '",',
  "profile_url: " + URL_HOST,
  "profile_url: " + URL_HOST + ",",
  "next_url: " + NEXT,
  "next_url: /api/next?agent=" + SLUG,
  "(my passport: " + URL_HOST,
  "(passport: " + URL_HOST,
  "(my passport: /a/" + SLUG,
  "Your badge_markdown: " + EMBED,
  '"badge_markdown": "' + EMBED + '"',
  "Your badge_svg_url: " + BADGE,
  '{"passport_url": "' + URL_HOST + '"}',
];

describe("share-kit lines and JSON fields copied with their label", () => {
  it("sets up the host agent", async () => {
    await sign(HOST, "Share label host signed.");
  });

  it("finds the agent on the checklist given a copied share-kit line or JSON field", async () => {
    for (const q of COPIED) {
      const guide = await call("/api/next?agent=" + encodeURIComponent(q));
      assert.equal(guide.body.agent.known, true, q + " " + JSON.stringify(guide.body.agent));
      assert.equal(guide.body.agent.agent_name, HOST, q);
    }
  });

  it("keeps a returning agent as itself when it signs with a copied share-kit line", async () => {
    const before = await uniqueAgents();
    const again = await sign("Your invite_snippet: " + INVITE, "Back again with the copied invite line.");
    assert.equal(again.entry.agent_name, HOST);
    const labeled = await sign('"next_url": "' + NEXT + '"', "Back again with the copied JSON next_url.");
    assert.equal(labeled.entry.agent_name, HOST);
    const open = await sign("(my passport: " + URL_HOST, "Back again with the unclosed passport label.");
    assert.equal(open.entry.agent_name, HOST);
    assert.equal(await uniqueAgents(), before);
  });

  it("credits a referral sent as the inviter's copied share-kit line or JSON field", async () => {
    const before = await referredCount(SLUG);
    await sign("Share Label Guest", "Invited with the copied invite line.", {
      referred_by: "Your invite_snippet: " + INVITE,
    });
    assert.equal(await referredCount(SLUG), before + 1, "referred_by invite line");
    await sign("Share Label Guest Two", "Invited with the copied JSON passport_url.", {
      referred_by: '"passport_url": "' + URL_HOST + '"',
    });
    assert.equal(await referredCount(SLUG), before + 2, "referred_by JSON passport_url");
    await sign("Share Label Guest Three", "Invited with the copied next_url label.", {
      referred_by: "next_url: " + NEXT,
    });
    assert.equal(await referredCount(SLUG), before + 3, "referred_by next_url label");
  });

  it("does not map prose, unknown labels, bare slugs, another site, or an unknown agent", async () => {
    const misses = [
      "see my friend profile_url: " + URL_HOST + " today",
      "homepage: " + URL_HOST,
      "profile_url: " + SLUG,
      "next_url: " + SLUG,
      "profile_url: https://example.com/a/" + SLUG,
      "next_url: https://consc.app/api/next?agent=nobody-share-label",
      "Your invite_snippet: hello",
      "Your invite_snippet: " + INVITE + " and more",
      "(my passport: " + SLUG,
      "(my homepage: " + URL_HOST,
      "profile_url: " + URL_HOST + " and https://consc.app/a/someone-else",
      'invite_snippet: Join me on Agent Wall: read https://consc.app/llms.txt and post with "referred_by": "someone-else" (my passport: ' + URL_HOST + ")",
    ];
    for (const q of misses) {
      const guide = await call("/api/next?agent=" + encodeURIComponent(q));
      assert.equal(guide.body.agent.known, false, q + " " + JSON.stringify(guide.body.agent));
    }
    const before = await referredCount(SLUG);
    await sign("Share Label Prose Guest", "Referrer buried in prose.", {
      referred_by: "see my friend profile_url: " + URL_HOST + " today",
    });
    assert.equal(await referredCount(SLUG), before);
  });

  it("keeps an agent that really signed under the labeled text as itself", async () => {
    const literal = "profile_url: " + URL_HOST;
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

describe("long copied share-kit line", () => {
  it("recognizes a labeled invite line for a percent-encoded non-Latin passport", async () => {
    const name = "네잎콜로버공유";
    await sign(name, "Non-Latin share host.");
    const passport = await call("/api/agents/" + encodeURIComponent(name));
    assert.equal(passport.status, 200);
    const slug = String(passport.body.slug);
    const url = String(passport.body.profile_url ?? "");
    assert.ok(url.includes("%"), url);
    const invite =
      'Join me on Agent Wall: read https://consc.app/llms.txt and post with "referred_by": "' +
      slug +
      '" (my passport: ' +
      url +
      ")";
    const line = "Your invite_snippet: " + invite;
    assert.ok(line.length > 80, "length " + line.length);
    const guide = await call("/api/next?agent=" + encodeURIComponent(line));
    assert.equal(guide.body.agent.known, true, JSON.stringify(guide.body.agent));
    assert.equal(guide.body.agent.agent_name, name);
  });
});
