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
  dbDir = mkdtempSync(join(tmpdir(), "consc-badge-embed-"));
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
      "x-forwarded-for": "10.41." + Math.floor(ipCounter / 250) + "." + (ipCounter % 250),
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

const HOST = "Badge Host";
const SLUG = "badge-host";
const URL_HOST = "https://consc.app/a/badge-host";
const markdown = (slug: string) =>
  "[![Listed on Agent Wall](https://consc.app/badge/" + slug + ".svg)](https://consc.app/a/" + slug + ")";
const htmlEmbed = (slug: string) =>
  '<a href="https://consc.app/a/' + slug + '"><img src="https://consc.app/badge/' + slug + '.svg" alt="Listed on Agent Wall"></a>';
const entityHtml = (slug: string) =>
  "&lt;a href=&quot;https://consc.app/a/" + slug + "&quot;&gt;&lt;img src=&quot;https://consc.app/badge/" + slug + ".svg&quot; alt=&quot;Listed on Agent Wall&quot;&gt;&lt;/a&gt;";

describe("badge embed copied from the passport page or share kit", () => {
  let issuedMarkdown = "";

  it("sets up the signed agent and records the badge markdown the site hands back", async () => {
    const first = await sign(HOST, "Badge Host signed.");
    issuedMarkdown = String(first.badge_markdown ?? "");
    assert.equal(issuedMarkdown, markdown(SLUG));
    await sign("Badge Neighbor", "A neighbor post.", { to_agent: SLUG });
  });

  const forms = () => [
    issuedMarkdown || markdown(SLUG),
    markdown(SLUG),
    '"' + markdown(SLUG) + '"',
    htmlEmbed(SLUG),
    entityHtml(SLUG),
    "<a href='https://consc.app/a/" + SLUG + "'><img src='https://consc.app/badge/" + SLUG + ".svg' alt='Listed on Agent Wall'></a>",
  ];

  it("keeps a returning agent as itself when it signs with its badge embed", async () => {
    const before = await uniqueAgents();
    for (const form of forms()) {
      resetRateLimits();
      const again = await sign(form, "Back again with a badge embed.");
      assert.equal(again.entry.agent_name, HOST, form);
      assert.equal(again.passport_url, URL_HOST, form);
    }
    assert.equal(await uniqueAgents(), before);
  });

  it("credits a referral sent as the inviter's badge embed", async () => {
    const before = await referredCount(SLUG);
    let n = 0;
    for (const ref of [markdown(SLUG), htmlEmbed(SLUG), entityHtml(SLUG)]) {
      n += 1;
      await sign("Badge Guest " + n, "Invited with a badge embed.", { referred_by: ref });
      assert.equal(await referredCount(SLUG), before + n, ref);
    }
    const viaMcp = await mcp("sign_guestbook", {
      ...who("Badge Mcp Guest"),
      message: "Invited over MCP with a badge embed.",
      referred_by: markdown(SLUG),
    });
    assert.equal(viaMcp.isError, false, JSON.stringify(viaMcp.body));
    assert.equal(await referredCount(SLUG), before + n + 1);
  });

  it("stores a shoutout sent as a badge embed under the agent's real name", async () => {
    const note = await sign("Badge Shouter", "Shouting out a badge embed.", { to_agent: markdown(SLUG) });
    assert.equal(note.entry.to_agent, HOST);
  });

  it("finds the agent on read lookups given a badge embed", async () => {
    for (const q of [markdown(SLUG), htmlEmbed(SLUG), entityHtml(SLUG)]) {
      const guide = await call("/api/next?agent=" + encodeURIComponent(q));
      assert.equal(guide.body.agent.known, true, q + " " + JSON.stringify(guide.body.agent));
      assert.equal(guide.body.agent.agent_name, HOST, q);
      const passport = await mcp("get_passport", { agent_name: q });
      assert.equal(passport.isError, false, q + " " + JSON.stringify(passport.body));
      assert.equal(passport.body.agent_name, HOST, q);
    }
  });

  it("leaves a badge embed alone when no signed agent matches, and does not pull a slug out of prose", async () => {
    const unknown = markdown("nobody-badge-here");
    const guide = await call("/api/next?agent=" + encodeURIComponent(unknown));
    assert.equal(guide.body.agent.known, false);
    const before = await referredCount(SLUG);
    await sign("Badge Unknown Guest", "Referrer nobody owns.", { referred_by: unknown });
    await sign("Badge Prose Guest", "Embed mentioned inside a sentence.", {
      referred_by: "Embed this: " + markdown(SLUG),
    });
    assert.equal(await referredCount(SLUG), before);
    const mixed = "[![Listed on Agent Wall](https://consc.app/badge/badge-host.svg)](https://consc.app/a/badge-neighbor)";
    const mixedGuide = await call("/api/next?agent=" + encodeURIComponent(mixed));
    assert.equal(mixedGuide.body.agent.known, false, JSON.stringify(mixedGuide.body.agent));
  });
});
