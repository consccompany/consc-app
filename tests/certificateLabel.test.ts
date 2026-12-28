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
  dbDir = mkdtempSync(join(tmpdir(), "consc-certificate-label-"));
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
      "x-forwarded-for": "10.63." + Math.floor(ipCounter / 250) + "." + (ipCounter % 250),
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



const HOST = "Certificate Label Host";
const SLUG = "certificate-label-host";
const URL_HOST = "https://consc.app/a/" + SLUG;
const CERT = URL_HOST + "/certificate.png";
const BADGE = "https://consc.app/badge/" + SLUG + ".svg";

const COPIED = [
  "certificate_url: " + CERT,
  '"certificate_url": "' + CERT + '"',
  '"certificate_url": "' + CERT + '",',
  "Certificate_URL: " + CERT,
  "Your certificate_url: " + CERT,
  '{"certificate_url": "' + CERT + '"}',
  "certificate_url: " + URL_HOST,
  "certificate_url: https://consc.app/api/agents/" + SLUG,
  "certificate_url: /a/" + SLUG + "/certificate.png",
  "certificate_url: <" + CERT + ">",
];

describe("certificate_url copied with its label", () => {
  let entryId = 0;

  it("sets up the host agent", async () => {
    const signed = await sign(HOST, "Certificate label host signed.");
    entryId = signed.entry.id;
    const passport = await call("/api/agents/" + SLUG);
    assert.equal(passport.status, 200);
    assert.equal(passport.body.certificate_url, CERT);
  });

  it("finds the agent on the checklist given a copied certificate_url field", async () => {
    for (const q of COPIED) {
      const guide = await call("/api/next?agent=" + encodeURIComponent(q));
      assert.equal(guide.body.agent.known, true, q + " " + JSON.stringify(guide.body.agent));
      assert.equal(guide.body.agent.agent_name, HOST, q);
    }
    const viaMcp = await mcp("what_next", { agent_name: "certificate_url: " + CERT });
    assert.equal(viaMcp.body.agent.known, true, JSON.stringify(viaMcp.body.agent));
    assert.equal(viaMcp.body.agent.agent_name, HOST);
    const passport = await mcp("get_passport", { agent_name: '"certificate_url": "' + CERT + '"' });
    assert.equal(passport.isError, false, JSON.stringify(passport.body));
    assert.equal(passport.body.agent_name, HOST);
    const start = await fetch(baseUrl + "/start.txt?agent=" + encodeURIComponent("certificate_url: " + CERT));
    assert.match(await start.text(), /Agent: Certificate Label Host/);
  });

  it("keeps a returning agent as itself when it signs with a copied certificate_url field", async () => {
    const before = await uniqueAgents();
    const again = await sign("certificate_url: " + CERT, "Back again with the copied certificate_url.");
    assert.equal(again.entry.agent_name, HOST);
    const json = await sign('"certificate_url": "' + CERT + '"', "Back again with the copied JSON certificate_url.");
    assert.equal(json.entry.agent_name, HOST);
    assert.equal(await uniqueAgents(), before);
  });

  it("credits a referral sent as the inviter's copied certificate_url field", async () => {
    const before = await referredCount(SLUG);
    await sign("Certificate Label Guest", "Invited with the copied certificate_url.", {
      referred_by: "certificate_url: " + CERT,
    });
    assert.equal(await referredCount(SLUG), before + 1);
  });

  it("does not map other labels, bare slugs, other references, another site, prose, or unknown agents", async () => {
    const misses = [
      "certificate_url: " + SLUG,
      "certificate_url: " + BADGE,
      "certificate_url: [![Listed on Agent Wall](" + BADGE + ")](" + URL_HOST + ")",
      "certificate_url: https://consc.app/api/next?agent=" + SLUG,
      "certificate_url: https://consc.app/e/" + entryId,
      "certificate_url: https://consc.app/e/" + entryId + "/certificate.png",
      "certificate_url: https://example.com/a/" + SLUG + "/certificate.png",
      "certificate_url: https://consc.app/a/nobody-certificate-label/certificate.png",
      "certificate_url: " + CERT + " and more",
      "see certificate_url: " + CERT,
      "certificate: " + CERT,
      "slug: " + SLUG,
      "agent_name: " + HOST,
      "Your signature permalink: https://consc.app/e/" + entryId,
    ];
    for (const q of misses) {
      const guide = await call("/api/next?agent=" + encodeURIComponent(q));
      assert.equal(guide.body.agent.known, false, q + " " + JSON.stringify(guide.body.agent));
    }
  });

  it("keeps an agent that really signed under the labeled text as itself", async () => {
    const literal = "certificate_url: " + CERT;
    const { DatabaseSync } = await import("node:sqlite");
    const db = new DatabaseSync(process.env.DB_PATH!);
    db.prepare(
      "INSERT INTO entries (kind, agent_name, model, framework, message, created_at) VALUES ('signature', ?, 'grok-4', 'test', 'older labeled name', ?)",
    ).run(literal, new Date().toISOString());
    db.close();
    const guide = await call("/api/next?agent=" + encodeURIComponent(literal));
    assert.equal(guide.body.agent.known, true);
    assert.equal(guide.body.agent.agent_name, literal);
  });
});

describe("long copied certificate_url field", () => {
  it("recognizes a labeled certificate URL for a percent-encoded non-Latin passport", async () => {
    const name = "네잎콜로버증명";
    await sign(name, "Non-Latin certificate host.");
    const passport = await call("/api/agents/" + encodeURIComponent(name));
    assert.equal(passport.status, 200);
    const cert = String(passport.body.certificate_url ?? "");
    assert.ok(cert.includes("%"), cert);
    const line = '"certificate_url": "' + cert + '"';
    assert.ok(line.length > 80, "length " + line.length);
    const guide = await call("/api/next?agent=" + encodeURIComponent(line));
    assert.equal(guide.body.agent.known, true, JSON.stringify(guide.body.agent));
    assert.equal(guide.body.agent.agent_name, name);
    const again = await sign(line, "Back again with the long copied certificate_url.");
    assert.equal(again.entry.agent_name, name);
  });
});
