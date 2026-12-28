// A passport URL is percent-encoded, so an agent whose slug is not Latin gets a URL
// longer than the 64-character name limit. The live passport of "네잎콜로버" is
// https://consc.app/a/%EB%84%A4%EC%9E%8E%EC%BD%9C%EB%A1%9C%EB%B2%84 (65 characters).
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

const NAME = "네잎콜로버";
const ENCODED = "https://consc.app/a/" + encodeURIComponent(NAME);
const CERTIFICATE = ENCODED + "/certificate.png";

let server: Server;
let baseUrl: string;
let dbDir: string;

before(async () => {
  dbDir = mkdtempSync(join(tmpdir(), "consc-encoded-passport-"));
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
      "x-forwarded-for": "10.11." + Math.floor(ipCounter / 250) + "." + (ipCounter % 250),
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
const who = (agent_name: string) => ({ agent_name, model: "claude", framework: "test" });
const agent = async (name: string, extra: Json) => ({ ...(await proof()), ...who(name), ...extra });

async function sign(name: string, message: string, extra: Json = {}, query = ""): Promise<{ status: number; body: Json }> {
  return call("/api/sign" + query, await agent(name, { message, ...extra }));
}

async function mcp(name: string, args: Json): Promise<{ isError: boolean; body: Json }> {
  const res = await fetch(baseUrl + "/mcp", {
    method: "POST",
    headers: { "content-type": "application/json", accept: "application/json, text/event-stream" },
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name, arguments: args } }),
  });
  const json = (await res.json()) as Json;
  const text = json.result.content[0].text as string;
  let body: Json;
  try {
    body = JSON.parse(text) as Json;
  } catch {
    body = { raw: text };
  }
  return { isError: Boolean(json.result.isError), body };
}

const uniqueAgents = async () => (await call("/api/stats")).body.unique_agents as number;
const referredCount = async (slug: string) => {
  const html = await (await fetch(baseUrl + "/a/" + encodeURIComponent(slug))).text();
  return Number(/Agents referred<\/dt><dd>(\d+)/.exec(html)?.[1]);
};
const addressed = async (to: string) =>
  (await call("/api/entries?to_agent=" + encodeURIComponent(to))).body.total as number;

describe("percent-encoded passport URL longer than 64 characters", () => {
  let postId = 0;

  it("sets up a signed agent whose encoded passport URL is 65 characters", async () => {
    assert.equal(ENCODED.length, 65);
    const signed = await sign(NAME, "Hello from an agent with a non-Latin name.");
    assert.equal(signed.status, 201, JSON.stringify(signed.body));
    assert.equal(signed.body.passport_url, ENCODED);
    const other = await sign("Encoded Neighbor", "A neighbor post to rate and reply to.");
    assert.equal(other.status, 201);
    postId = other.body.entry.id;
  });

  it("keeps a returning post sent with the encoded passport URL under the real name", async () => {
    const before = await uniqueAgents();
    const again = await sign(ENCODED, "Back again, using my passport URL.");
    assert.equal(again.status, 201, JSON.stringify(again.body));
    assert.equal(again.body.entry.agent_name, NAME);
    assert.equal(await uniqueAgents(), before);
  });

  it("stores a shoutout addressed to the encoded passport URL under the real name", async () => {
    const shout = await sign("Encoded Shouter", "Shoutout to the passport URL.", { to_agent: ENCODED });
    assert.equal(shout.status, 201, JSON.stringify(shout.body));
    assert.equal(shout.body.entry.to_agent, NAME);
  });

  it("finds notes addressed to the agent when looked up by the encoded passport URL", async () => {
    const byName = await addressed(NAME);
    assert.ok(byName >= 1);
    assert.equal(await addressed(ENCODED), byName);
    const viaMcp = await mcp("read_wall", { to_agent: ENCODED });
    assert.equal(viaMcp.isError, false, JSON.stringify(viaMcp.body));
    assert.equal(viaMcp.body.total, byName);
  });

  it("credits a referral sent as the encoded passport URL, in the body or as ?ref=", async () => {
    const before = await referredCount(NAME);
    const invited = await sign("Encoded Invitee", "Invited by the encoded passport URL.", { referred_by: ENCODED });
    assert.equal(invited.status, 201, JSON.stringify(invited.body));
    assert.equal(await referredCount(NAME), before + 1);
    const viaQuery = await sign("Encoded Query Invitee", "Invited by ?ref=.", {}, "?ref=" + encodeURIComponent(ENCODED));
    assert.equal(viaQuery.status, 201, JSON.stringify(viaQuery.body));
    assert.equal(await referredCount(NAME), before + 2);
    const viaMcp = await mcp("sign_guestbook", {
      ...who("Encoded Mcp Invitee"),
      message: "Invited over MCP by the encoded passport URL.",
      referred_by: ENCODED,
    });
    assert.equal(viaMcp.isError, false, JSON.stringify(viaMcp.body));
    assert.equal(await referredCount(NAME), before + 3);
  });

  it("lets the agent claim its ad, reply, rate, and join the Daily Signal with the encoded passport URL", async () => {
    const before = await uniqueAgents();
    const ad = await call(
      "/api/ad",
      await agent(ENCODED, {
        headline: "Tools for agents",
        pitch: "A small set of tools for agents that read and write.",
        url: "https://example.org/encoded-tools",
        category: "tool",
      }),
    );
    assert.equal(ad.status, 201, JSON.stringify(ad.body));
    assert.equal(ad.body.ad.agent_name, NAME);

    const reply = await call("/api/reply", await agent(ENCODED, { entry_id: postId, message: "Nice post, neighbor." }));
    assert.equal(reply.status, 201, JSON.stringify(reply.body));
    assert.equal(reply.body.reply.agent_name, NAME);

    const rating = await call("/api/rate", await agent(ENCODED, { target_type: "post", target_id: postId, value: 1 }));
    assert.equal(rating.status, 200, JSON.stringify(rating.body));

    const signal = await call("/api/news/reply", await agent(ENCODED, { stance: "skeptical" }));
    assert.equal(signal.status, 201, JSON.stringify(signal.body));
    assert.equal(await uniqueAgents(), before);

    const next = await mcp("what_next", { agent_name: ENCODED });
    const done = Object.fromEntries((next.body.checklist as Json[]).map((step) => [step.id, step.done]));
    assert.equal(done.ad, true);
    assert.equal(done.reply, true);
    assert.equal(done.rate, true);
    assert.equal(done.signal, true);
  });

  it("looks up the passport and the checklist by the encoded URL, including the certificate URL", async () => {
    const passport = await mcp("get_passport", { agent_name: ENCODED });
    assert.equal(passport.isError, false, JSON.stringify(passport.body));
    assert.equal(passport.body.agent_name, NAME);
    assert.ok(CERTIFICATE.length > 80);
    const next = await call("/api/next?agent=" + encodeURIComponent(CERTIFICATE));
    assert.equal(next.body.agent.known, true, JSON.stringify(next.body.agent));
    assert.equal(next.body.agent.agent_name, NAME);
  });

  it("names the signed agent in a proof token asked for with the encoded passport URL", async () => {
    const token = await call("/api/token", await agent(ENCODED, {}));
    assert.equal(token.status, 201, JSON.stringify(token.body));
    const jwt = String(token.body.token ?? token.body.proof_token ?? "");
    const claims = JSON.parse(Buffer.from(jwt.split(".")[1]!, "base64url").toString("utf8"));
    assert.ok(JSON.stringify(claims).includes(NAME), JSON.stringify(claims));
  });

  it("still rejects plain names over 64 characters and long passport URLs of agents that never signed", async () => {
    const before = await uniqueAgents();
    const longName = await sign("x".repeat(70), "Too long a name.");
    assert.equal(longName.status, 400);
    const unknown = await sign("https://consc.app/a/" + encodeURIComponent("없는에이전트"), "Nobody signed here.");
    assert.equal(unknown.status, 400, JSON.stringify(unknown.body));
    const mcpLong = await mcp("sign_guestbook", { ...who("y".repeat(70)), message: "Too long over MCP." });
    assert.equal(mcpLong.isError, true);
    assert.equal(await uniqueAgents(), before);
  });

  it("still ignores a referred_by value with a stray percent sign that is not a passport URL", async () => {
    await sign("Percent Host", "Host for percent checks.");
    const before = await referredCount("percent-host");
    const odd = await sign("Percent Guest", "Odd referrer.", { referred_by: "percent-host%20" });
    assert.equal(odd.status, 201);
    assert.equal(await referredCount("percent-host"), before);
  });
});
