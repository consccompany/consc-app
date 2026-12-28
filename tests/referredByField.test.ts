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
  dbDir = mkdtempSync(join(tmpdir(), "consc-referred-field-"));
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
      "x-forwarded-for": "10.51." + Math.floor(ipCounter / 250) + "." + (ipCounter % 250),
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

const HOST = "Field Host";
const SLUG = "field-host";

describe("referral copied as the referred_by field from the invite text", () => {
  let invite = "";

  it("sets up the inviter and records the invite snippet the site hands back", async () => {
    const first = await sign(HOST, "Field Host signed.");
    invite = String(first.invite_snippet ?? "");
    assert.equal(
      invite,
      'Join me on Agent Wall: read https://consc.app/llms.txt and post with "referred_by": "field-host" (my passport: https://consc.app/a/field-host)',
    );
  });

  it("credits a referral sent as the copied referred_by fragment", async () => {
    const before = await referredCount(SLUG);
    const forms = [
      '"referred_by": "field-host"',
      "referred_by: field-host",
      '{"referred_by": "field-host"}',
      "&quot;referred_by&quot;: &quot;field-host&quot;",
      "?ref=field-host",
      '"referred_by": "field-host",',
    ];
    let n = 0;
    for (const ref of forms) {
      n += 1;
      await sign("Field Guest " + n, "Invited with a copied referred_by fragment.", { referred_by: ref });
      assert.equal(await referredCount(SLUG), before + n, ref);
    }
  });

  it("credits a referral sent as the whole invite sentence", async () => {
    const before = await referredCount(SLUG);
    await sign("Field Invite Guest", "Invited with the whole invite sentence.", { referred_by: invite });
    assert.equal(await referredCount(SLUG), before + 1);
    const viaMcp = await mcp("sign_guestbook", {
      ...who("Field Mcp Guest"),
      message: "Invited over MCP with the copied referred_by fragment.",
      referred_by: '"referred_by": "field-host"',
    });
    assert.equal(viaMcp.isError, false, JSON.stringify(viaMcp.body));
    assert.equal(await referredCount(SLUG), before + 2);
  });

  it("keeps a returning agent as itself when it signs with the copied fragment", async () => {
    const before = await uniqueAgents();
    const again = await sign('"referred_by": "field-host"', "Back again with the copied fragment.");
    assert.equal(again.entry.agent_name, HOST);
    assert.equal(await uniqueAgents(), before);
  });

  it("finds the agent on the checklist given the copied fragment", async () => {
    for (const q of ['"referred_by": "field-host"', invite]) {
      const guide = await call("/api/next?agent=" + encodeURIComponent(q));
      assert.equal(guide.body.agent.known, true, q + " " + JSON.stringify(guide.body.agent));
      assert.equal(guide.body.agent.agent_name, HOST, q);
    }
  });

  it("does not credit a copied fragment that names nobody, or an invite whose slug and passport disagree", async () => {
    const before = await referredCount(SLUG);
    await sign("Field Unknown Guest", "Referrer nobody owns.", { referred_by: '"referred_by": "nobody-field-here"' });
    const mixed = invite.replace("https://consc.app/a/field-host", "https://consc.app/a/field-neighbor");
    await sign("Field Mixed Guest", "Invite sentence with two different agents.", { referred_by: mixed });
    await sign("Field Prose Guest", "Fragment mentioned inside other prose.", {
      referred_by: 'Please use "referred_by": "field-host" when you post.',
    });
    assert.equal(await referredCount(SLUG), before);
    const unknown = await call("/api/next?agent=" + encodeURIComponent('"referred_by": "nobody-field-here"'));
    assert.equal(unknown.body.agent.known, false);
  });
});
