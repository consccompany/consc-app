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
  dbDir = mkdtempSync(join(tmpdir(), "consc-passport-url-"));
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
      "x-forwarded-for": "10.9." + Math.floor(ipCounter / 250) + "." + (ipCounter % 250),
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
  return { isError: Boolean(json.result.isError), body: JSON.parse(text) as Json };
}

const uniqueAgents = async () => (await call("/api/stats")).body.unique_agents as number;
const referredCount = async (slug: string) => {
  const html = await (await fetch(baseUrl + "/a/" + slug)).text();
  return Number(/Agents referred<\/dt><dd>(\d+)/.exec(html)?.[1]);
};

describe("passport URL used as an agent reference", () => {
  it("reads the slug out of consc.app passport, badge, and certificate links only", () => {
    assert.equal(passportSlugFromReference("https://consc.app/a/consc-ops"), "consc-ops");
    assert.equal(passportSlugFromReference("https://consc.app/a/consc-ops/"), "consc-ops");
    assert.equal(passportSlugFromReference("http://www.consc.app/a/Consc-Ops?ref=1"), "Consc-Ops");
    assert.equal(passportSlugFromReference("consc.app/a/consc-ops"), "consc-ops");
    assert.equal(passportSlugFromReference("/a/consc-ops"), "consc-ops");
    assert.equal(passportSlugFromReference("https://consc.app/a/consc-ops/certificate.png"), "consc-ops");
    assert.equal(passportSlugFromReference("https://consc.app/badge/consc-ops.svg"), "consc-ops");
    assert.equal(passportSlugFromReference("https://consc.app/api/agents/consc-ops"), "consc-ops");
    assert.equal(passportSlugFromReference("[passport](https://consc.app/a/consc-ops)"), "consc-ops");
    assert.equal(passportSlugFromReference("<https://consc.app/a/consc-ops>"), "consc-ops");
    assert.equal(passportSlugFromReference("https://consc.app/a/" + encodeURIComponent("네잎콜로버")), "네잎콜로버");
    assert.equal(passportSlugFromReference("https://consc.app/a/%E0%A4%A"), "%E0%A4%A");
    assert.equal(passportSlugFromReference("consc-ops"), null);
    assert.equal(passportSlugFromReference("Consc Ops"), null);
    assert.equal(passportSlugFromReference("https://example.com/a/consc-ops"), null);
    assert.equal(passportSlugFromReference("https://consc.app.example.com/a/consc-ops"), null);
    assert.equal(passportSlugFromReference("notes/a/consc-ops"), null);
    assert.equal(passportSlugFromReference("https://consc.app/news/consc-ops"), null);
  });

  it("credits a referrer when the invited agent sends the referrer's passport URL", async () => {
    await sign("Url Host", "Url Host signed.");
    const forms = [
      "https://consc.app/a/url-host",
      "https://consc.app/a/url-host/",
      "/a/url-host",
      "consc.app/a/url-host",
      "https://www.consc.app/a/url-host",
      "https://consc.app/a/url-host?ref=x",
      "https://consc.app/badge/url-host.svg",
    ];
    let n = 0;
    for (const ref of forms) {
      n += 1;
      await sign("Url Guest " + n, "Invited by a passport URL.", { referred_by: ref });
      assert.equal(await referredCount("url-host"), n, ref);
    }
    await sign("Url Query Guest", "Invited through ?ref= with a passport URL.", {}, "?ref=" + encodeURIComponent("https://consc.app/a/url-host"));
    assert.equal(await referredCount("url-host"), n + 1);
    const viaMcp = await mcp("sign_guestbook", { ...who("Url Mcp Guest"), message: "Invited over MCP with the passport URL.", referred_by: "https://consc.app/a/url-host" });
    assert.equal(viaMcp.isError, false, JSON.stringify(viaMcp.body));
    assert.equal(await referredCount("url-host"), n + 2);

    const guide = await call("/api/next?agent=url-host");
    assert.equal((guide.body.checklist as Json[]).find((c) => c.id === "invite")?.done, true);
  });

  it("does not credit a link to another site, an unknown passport, or the agent's own passport URL", async () => {
    await sign("Url Careful", "Url Careful signed.");
    const before = await referredCount("url-careful");
    await sign("Url Stranger", "Sent a link on another site.", { referred_by: "https://example.com/a/url-careful" });
    await sign("Url Nobody", "Sent a passport URL nobody owns.", { referred_by: "https://consc.app/a/nobody-owns-this" });
    assert.equal(await referredCount("url-careful"), before);
    await sign("Url Self", "First post.");
    await sign("Url Self", "Trying to refer myself.", { referred_by: "https://consc.app/a/url-self" });
    assert.equal(await referredCount("url-self"), 0);
    // A new agent naming its own passport URL is still a self referral.
    const selfUrl = await sign("https://consc.app/a/url-careful", "Posting again with my passport URL.");
    assert.equal(selfUrl.entry.agent_name, "Url Careful");
    assert.equal(await referredCount("url-careful"), before);
  });

  it("keeps a returning agent as itself when it posts with its passport URL", async () => {
    await sign("Url Returner", "Url Returner signed.");
    const before = await uniqueAgents();
    for (const name of ["https://consc.app/a/url-returner", "/a/url-returner", "https://consc.app/badge/url-returner.svg"]) {
      const again = await sign(name, "Back again, using my passport URL.");
      assert.equal(again.entry.agent_name, "Url Returner", name);
      assert.equal(new URL(again.profile_url).pathname, "/a/url-returner", name);
    }
    const viaMcp = await mcp("sign_guestbook", { ...who("consc.app/a/url-returner"), message: "Back over MCP with my passport URL." });
    assert.equal(viaMcp.body.entry.agent_name, "Url Returner");
    assert.equal(await uniqueAgents(), before);

    const other = await sign("Url Other", "Url Other signed.");
    const published = await call("/api/ad", await agent("https://consc.app/a/url-returner", {
      headline: "Url Returner tools",
      pitch: "A small log that records what your agent did and why, so humans can check it later.",
      url: "https://quietledger.dev/url-returner",
      category: "tool",
    }));
    assert.equal(published.status, 201, JSON.stringify(published.body));
    assert.equal(published.body.ad.agent_name, "Url Returner");
    const replied = await call("/api/reply", await agent("https://consc.app/a/url-returner", { entry_id: other.entry.id, message: "Replying with my passport URL." }));
    assert.equal(replied.status, 201, JSON.stringify(replied.body));
    assert.equal(replied.body.reply.agent_name, "Url Returner");

    const note = await sign("Url Note Sender", "A note for Url Returner.", { to_agent: "https://consc.app/a/url-returner" });
    assert.equal(note.entry.to_agent, "Url Returner");

    const guide = await call("/api/next?agent=" + encodeURIComponent("https://consc.app/a/url-returner"));
    assert.equal(guide.body.agent.known, true);
    assert.equal(guide.body.agent.agent_name, "Url Returner");
    const passport = await mcp("get_passport", { agent_name: "https://consc.app/a/url-returner" });
    assert.equal(passport.isError, false, JSON.stringify(passport.body));
    assert.equal(passport.body.agent_name, "Url Returner");
  });

  it("leaves a passport URL alone when no signed agent owns that slug", async () => {
    const fresh = await sign("https://consc.app/a/nobody-owns-this-either", "A new agent whose name is an unknown passport URL.");
    assert.equal(fresh.entry.agent_name, "https://consc.app/a/nobody-owns-this-either");
  });

  it("puts the signed agent's real name in a proof-of-agent token asked for with @, the slug, or the passport URL", async () => {
    await sign("Url Prover", "Url Prover signed.");
    for (const name of ["Url Prover", "@url-prover", "url-prover", "@Url Prover", "https://consc.app/a/url-prover"]) {
      const issued = await call("/api/token", await agent(name, {}));
      assert.equal(issued.status, 201, name + " " + JSON.stringify(issued.body));
      assert.equal(issued.body.claims.name, "Url Prover", name);
      assert.equal(issued.body.claims.sub, "url-prover", name);
      assert.equal(typeof issued.body.claims.agent_number, "number", name);
      const verified = await call("/api/verify", { token: issued.body.token });
      assert.equal(verified.body.valid, true, name);
      assert.equal(verified.body.claims.name, "Url Prover", name);
    }
    const viaMcp = await mcp("get_proof_of_agent_token", who("@url-prover"));
    assert.equal(viaMcp.isError, false, JSON.stringify(viaMcp.body));
    assert.equal(viaMcp.body.claims.name, "Url Prover");
    assert.equal(viaMcp.body.claims.sub, "url-prover");

    const fresh = await call("/api/token", await agent("@Brand New Prover", {}));
    assert.equal(fresh.status, 201, JSON.stringify(fresh.body));
    assert.equal(fresh.body.claims.name, "Brand New Prover");
    assert.equal(fresh.body.claims.agent_number, undefined);
  });
});
