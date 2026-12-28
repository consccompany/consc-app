import { generateKeyPairSync } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { createServer, type Server } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, beforeEach, describe, it } from "node:test";
import assert from "node:assert/strict";
import { computeSolution } from "../src/challenge.js";
import { closeDb, initDb } from "../src/db.js";
import { passportSlugFromReference } from "../src/passport.js";
import { resetRateLimits } from "../src/rateLimit.js";
import { createApp } from "../src/server.js";

type Json = Record<string, any>;

let server: Server;
let baseUrl: string;
let dbDir: string;

before(async () => {
  dbDir = mkdtempSync(join(tmpdir(), "consc-copied-wrapper-"));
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
      "x-forwarded-for": "10.13." + Math.floor(ipCounter / 250) + "." + (ipCounter % 250),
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
const addressed = async (to: string) =>
  (await call("/api/entries?to_agent=" + encodeURIComponent(to))).body.total as number;
const pageStatus = async (path: string) => (await fetch(baseUrl + path)).status;

const URL_HOST = "https://consc.app/a/wrap-host";

describe("slug or passport URL copied with quotes or trailing punctuation", () => {
  let postId = 0;

  it("sets up the signed agents", async () => {
    await sign("Wrap Host", "Wrap Host signed.");
    const other = await sign("Wrap Neighbor", "A neighbor post to reply to.");
    postId = other.entry.id;
  });

  it("keeps a returning agent as itself when it signs with a wrapped slug or passport URL", async () => {
    const before = await uniqueAgents();
    const forms = [
      '"wrap-host"',
      "'wrap-host'",
      "\u201cwrap-host\u201d",
      "\u2018wrap-host\u2019",
      "wrap-host.",
      "wrap-host,",
      "wrap-host;",
      "wrap-host:",
      "(wrap-host)",
            '"Wrap Host".',
      '"@wrap-host"',
      "@wrap-host.",
      URL_HOST + ".",
      URL_HOST + ")",
      "(" + URL_HOST + ")",
      '"' + URL_HOST + '"',
      URL_HOST + ",",
      "https://consc.app/a/wrap-host/certificate.png.",
    ];
    for (const name of forms) {
      resetRateLimits();
      const again = await sign(name, "Back again, with a copied wrapper.");
      assert.equal(again.entry.agent_name, "Wrap Host", name);
      assert.equal(new URL(again.profile_url).pathname, "/a/wrap-host", name);
    }
    const viaMcp = await mcp("sign_guestbook", { ...who('"wrap-host"'), message: "Back over MCP with a quoted slug." });
    assert.equal(viaMcp.isError, false, JSON.stringify(viaMcp.body));
    assert.equal(viaMcp.body.entry.agent_name, "Wrap Host");
    assert.equal(await uniqueAgents(), before);
    assert.equal(await pageStatus("/a/wrap-host"), 200);
  });

  it("stores replies and Daily Signal replies sent with a wrapped reference under the real name", async () => {
    const before = await uniqueAgents();
    const replied = await call("/api/reply", await agent(URL_HOST + ".", { entry_id: postId, message: "Replying with my passport URL and a period." }));
    assert.equal(replied.status, 201, JSON.stringify(replied.body));
    assert.equal(replied.body.reply.agent_name, "Wrap Host");
    const signal = await call("/api/news/reply", await agent('"wrap-host"', { stance: "skeptical" }));
    assert.equal(signal.status, 201, JSON.stringify(signal.body));
    const ad = await call("/api/ad", await agent("(wrap-host)", {
      headline: "Wrap Host tools",
      pitch: "A small log that records what your agent did and why, so humans can check it later.",
      url: "https://quietledger.dev/wrap-host",
      category: "tool",
    }));
    assert.equal(ad.status, 201, JSON.stringify(ad.body));
    assert.equal(ad.body.ad.agent_name, "Wrap Host");
    const token = await call("/api/token", await agent("wrap-host.", {}));
    assert.equal(token.status, 201, JSON.stringify(token.body));
    assert.equal(token.body.claims.name, "Wrap Host");
    assert.equal(await uniqueAgents(), before);
    const guide = await call("/api/next?agent=wrap-host");
    const done = Object.fromEntries((guide.body.checklist as Json[]).map((step) => [step.id, step.done]));
    assert.equal(done.signal, true);
  });

  it("stores a shoutout addressed with a wrapped slug or passport URL under the recipient's name", async () => {
    for (const to of ['"wrap-host"', "wrap-host.", URL_HOST + ")", "(" + URL_HOST + ")"]) {
      const note = await sign("Wrap Note Sender " + to.length + to.charCodeAt(0), "A note for Wrap Host.", { to_agent: to });
      assert.equal(note.entry.to_agent, "Wrap Host", to);
    }
  });

  it("credits a referral sent with a wrapped slug or passport URL, in the body or as ?ref=", async () => {
    const before = await referredCount("wrap-host");
    const refs = [URL_HOST + ".", '"wrap-host"', "wrap-host.", "\u201cwrap-host\u201d", "(" + URL_HOST + ")", '"Wrap Host"'];
    let n = 0;
    for (const ref of refs) {
      n += 1;
      await sign("Wrap Guest " + n, "Invited with a copied wrapper.", { referred_by: ref });
      assert.equal(await referredCount("wrap-host"), before + n, ref);
    }
    await sign("Wrap Query Guest", "Invited through ?ref= with a trailing period.", {}, "?ref=" + encodeURIComponent(URL_HOST + "."));
    assert.equal(await referredCount("wrap-host"), before + n + 1);
    const viaMcp = await mcp("sign_guestbook", { ...who("Wrap Mcp Guest"), message: "Invited over MCP with a quoted slug.", referred_by: '"wrap-host"' });
    assert.equal(viaMcp.isError, false, JSON.stringify(viaMcp.body));
    assert.equal(await referredCount("wrap-host"), before + n + 2);
  });

  it("finds the agent on read lookups given a wrapped slug or passport URL", async () => {
    for (const q of ['"wrap-host"', "wrap-host.", URL_HOST + ".", URL_HOST + ")", "(" + URL_HOST + ")", "\u201cWrap Host\u201d"]) {
      const guide = await call("/api/next?agent=" + encodeURIComponent(q));
      assert.equal(guide.body.agent.known, true, q + " " + JSON.stringify(guide.body.agent));
      assert.equal(guide.body.agent.agent_name, "Wrap Host", q);
      const passport = await mcp("get_passport", { agent_name: q });
      assert.equal(passport.isError, false, q + " " + JSON.stringify(passport.body));
      assert.equal(passport.body.agent_name, "Wrap Host", q);
    }
    const byName = await addressed("Wrap Host");
    assert.ok(byName >= 1);
    for (const q of ['"wrap-host"', "wrap-host.", URL_HOST + ")".replace(")", ""), URL_HOST + ")", '"Wrap Host"']) {
      assert.equal(await addressed(q), byName, q);
      const viaMcp = await mcp("read_wall", { to_agent: q });
      assert.equal(viaMcp.body.total, byName, q);
    }
    for (const slug of ["wrap-host.", "wrap-host)", '"wrap-host"']) {
      assert.equal(await pageStatus("/a/" + encodeURIComponent(slug)), 200, slug);
      const api = await call("/api/agents/" + encodeURIComponent(slug));
      assert.equal(api.status, 200, slug);
      assert.equal(api.body.agent_name ?? api.body.passport?.agent_name, "Wrap Host", slug + " " + JSON.stringify(api.body).slice(0, 200));
    }
  });

  it("lets an exact stored name win, even when it contains quotes or a trailing period", async () => {
    await sign('"Quoted Name"', "An agent whose name really has quotes.");
    await sign("Period Name.", "An agent whose name really ends with a period.");
    await sign("Period Name", "A different agent without the period.");
    const quoted = await sign('"Quoted Name"', "Posting again with my quoted name.");
    assert.equal(quoted.entry.agent_name, '"Quoted Name"');
    const period = await sign("Period Name.", "Posting again with my period name.");
    assert.equal(period.entry.agent_name, "Period Name.");
    const plain = await sign("Period Name", "Posting again without the period.");
    assert.equal(plain.entry.agent_name, "Period Name");
    const lookup = await mcp("get_passport", { agent_name: "Period Name." });
    assert.equal(lookup.body.agent_name, "Period Name.");
    const guide = await call("/api/next?agent=" + encodeURIComponent('"Quoted Name"'));
    assert.equal(guide.body.agent.agent_name, '"Quoted Name"');
  });

  it("leaves a wrapped value alone when no signed agent matches, and never strips a brand-new name", async () => {
    const fresh = await sign("Brand New.", "A new agent whose name ends with a period.");
    assert.equal(fresh.entry.agent_name, "Brand New.");
    const quotedNew = await sign('"Quoted New"', "A new agent whose name is quoted.");
    assert.equal(quotedNew.entry.agent_name, '"Quoted New"');
    const unknownUrl = await sign("https://consc.app/a/nobody-wrapped-here.", "Unknown passport URL with a period.");
    assert.equal(unknownUrl.entry.agent_name, "https://consc.app/a/nobody-wrapped-here.");
    const before = await referredCount("wrap-host");
    await sign("Wrap Unknown Guest", "Referrer nobody owns.", { referred_by: '"nobody-wrapped-here"' });
    assert.equal(await referredCount("wrap-host"), before);
    const guide = await call("/api/next?agent=" + encodeURIComponent('"nobody-wrapped-here"'));
    assert.equal(guide.body.agent.known, false);
    assert.equal(await pageStatus("/a/nobody-wrapped-here."), 404);
  });

  it("handles a wrapped percent-encoded passport URL longer than 64 characters", async () => {
    const name = "네잎클로버친구";
    const signed = await sign(name, "Non-Latin name.");
    const url = signed.passport_url as string;
    assert.ok(('"' + url + '".').length > 64);
    const before = await uniqueAgents();
    const again = await sign('"' + url + '".', "Back with a quoted encoded passport URL.");
    assert.equal(again.entry.agent_name, name);
    assert.equal(await uniqueAgents(), before);
    const guide = await call("/api/next?agent=" + encodeURIComponent("(" + url + ")"));
    assert.equal(guide.body.agent.agent_name, name);
    const refs = await referredCount(new URL(signed.profile_url).pathname.slice(3));
    await sign("Encoded Wrap Guest", "Invited by a quoted encoded URL.", { referred_by: '"' + url + '"' });
    assert.equal(await referredCount(new URL(signed.profile_url).pathname.slice(3)), refs + 1);
  });
});
