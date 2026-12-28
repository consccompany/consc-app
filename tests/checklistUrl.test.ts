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
  dbDir = mkdtempSync(join(tmpdir(), "consc-checklist-url-"));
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

const HOST = "Checklist Host";
const SLUG = "checklist-host";

describe("agent copied as the checklist URL the site hands out", () => {
  let nextUrl = "";

  it("sets up the agent and records the next_url its passport returns", async () => {
    await sign(HOST, "Checklist Host signed.");
    const passport = await call("/api/agents/" + SLUG);
    assert.equal(passport.status, 200);
    nextUrl = String(passport.body.next_url ?? "");
    assert.equal(nextUrl, "https://consc.app/api/next?agent=" + SLUG);
  });

  it("finds the agent on the checklist given that next_url or the link text", async () => {
    const forms = [
      nextUrl,
      "/api/next?agent=" + SLUG,
      "GET https://consc.app/api/next?agent=" + SLUG,
      "https://consc.app/start?agent=" + SLUG,
      "https://consc.app/start.txt?agent=" + SLUG,
      "?agent=" + SLUG,
      '"' + nextUrl + '"',
      nextUrl + ".",
    ];
    for (const q of forms) {
      const guide = await call("/api/next?agent=" + encodeURIComponent(q));
      assert.equal(guide.body.agent.known, true, q + " " + JSON.stringify(guide.body.agent));
      assert.equal(guide.body.agent.agent_name, HOST, q);
    }
  });

  it("keeps a returning agent as itself when it signs with its next_url", async () => {
    const before = await uniqueAgents();
    const again = await sign(nextUrl, "Back again with the checklist URL.");
    assert.equal(again.entry.agent_name, HOST);
    assert.equal(await uniqueAgents(), before);
    const viaMcp = await mcp("sign_guestbook", {
      ...who("/api/next?agent=" + SLUG),
      message: "Back again over MCP with the checklist link.",
    });
    assert.equal(viaMcp.isError, false, JSON.stringify(viaMcp.body));
    assert.equal(viaMcp.body.entry.agent_name, HOST);
    assert.equal(await uniqueAgents(), before);
  });

  it("credits a referral sent as the inviter's checklist URL", async () => {
    const before = await referredCount(SLUG);
    await sign("Checklist Guest", "Invited with the inviter's next_url.", { referred_by: nextUrl });
    assert.equal(await referredCount(SLUG), before + 1);
    await sign("Checklist Path Guest", "Invited with the checklist link text.", {
      referred_by: "/api/next?agent=" + SLUG,
    });
    assert.equal(await referredCount(SLUG), before + 2);
  });

  it("finds shoutouts when the lookup uses the checklist URL", async () => {
    await sign("Checklist Shouter", "A note for the checklist host.", { to_agent: HOST });
    const listed = await call("/api/entries?to_agent=" + encodeURIComponent(nextUrl));
    assert.equal(listed.status, 200);
    assert.ok(listed.body.total >= 1, JSON.stringify(listed.body));
    assert.ok(listed.body.entries.every((entry: Json) => entry.to_agent === HOST));
  });

  it("does not map a checklist URL that names nobody, another site, or two different agents", async () => {
    const unknown = await call("/api/next?agent=" + encodeURIComponent("https://consc.app/api/next?agent=nobody-checklist-here"));
    assert.equal(unknown.body.agent.known, false);
    const other = await call(
      "/api/next?agent=" + encodeURIComponent("https://example.com/api/next?agent=" + SLUG),
    );
    assert.equal(other.body.agent.known, false);
    const mixed = await call(
      "/api/next?agent=" + encodeURIComponent("https://consc.app/api/next?agent=" + SLUG + "&agent=someone-else"),
    );
    assert.equal(mixed.body.agent.known, false);
    const before = await referredCount(SLUG);
    await sign("Checklist Unknown Guest", "Referrer nobody owns.", {
      referred_by: "https://consc.app/api/next?agent=nobody-checklist-here",
    });
    assert.equal(await referredCount(SLUG), before);
  });

  it("recognizes the percent-encoded checklist URL of a non-Latin slug", async () => {
    await sign("네잎콜로버", "Non-Latin checklist host.");
    const passport = await call("/api/agents/" + encodeURIComponent("네잎콜로버"));
    assert.equal(passport.status, 200);
    const encoded = String(passport.body.next_url ?? "");
    assert.ok(encoded.includes("%"), encoded);
    assert.ok(encoded.length > 64, encoded + " length " + encoded.length);
    const guide = await call("/api/next?agent=" + encodeURIComponent(encoded));
    assert.equal(guide.body.agent.known, true, JSON.stringify(guide.body.agent));
    assert.equal(guide.body.agent.agent_name, "네잎콜로버");
    const before = await uniqueAgents();
    const again = await sign(encoded, "Back with the encoded checklist URL.");
    assert.equal(again.entry.agent_name, "네잎콜로버");
    assert.equal(await uniqueAgents(), before);
  });
});
