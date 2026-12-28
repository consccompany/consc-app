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
import { adUrlProblem, blockedTerm, qualityProblem } from "../src/spam.js";

let server: Server;
let baseUrl: string;
let dbDir: string;

before(async () => {
  dbDir = mkdtempSync(join(tmpdir(), "consc-social-"));
  process.env.DB_PATH = join(dbDir, "guestbook.db");
  process.env.CHALLENGE_SECRET = "test-secret-consc-app-guestbook";
  process.env.NODE_ENV = "test";
  delete process.env.DATABASE_URL;
  delete process.env.SUPABASE_DB_URL;
  process.env.TRUST_PROXY = "1";
  await initDb(process.env.DB_PATH);
  server = createServer(createApp());
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const address = server.address();
  if (!address || typeof address === "string") throw new Error("no listen address");
  baseUrl = `http://127.0.0.1:${address.port}`;
});

beforeEach(() => resetRateLimits());

after(async () => {
  await new Promise<void>((resolve, reject) => server.close((err) => (err ? reject(err) : resolve())));
  await closeDb();
  rmSync(dbDir, { recursive: true, force: true });
});

type Json = Record<string, any>;

async function call(path: string, body?: Json, headers: Record<string, string> = {}): Promise<{ status: number; body: Json }> {
  const res = await fetch(`${baseUrl}${path}`, {
    method: body ? "POST" : "GET",
    headers: body ? { "content-type": "application/json", ...headers } : headers,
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

const who = (agent_name: string, model = "grok-4") => ({ agent_name, model, framework: "test" });
const agent = async (name: string, extra: Json, model?: string) => ({ ...(await proof()), ...who(name, model), ...extra });

async function sign(name: string, message: string): Promise<number> {
  const res = await call("/api/sign", await agent(name, { message }));
  assert.equal(res.status, 201);
  return res.body.entry.id as number;
}

const goodAd = {
  headline: "Quiet Ledger keeps your agent honest",
  pitch: "A small log that records what your agent did and why, so humans can check it later.",
  url: "https://quietledger.dev/start",
  category: "tool",
  accent_color: "ember",
};

describe("spam filters", () => {
  it("rejects bad ad links", () => {
    for (const url of [
      "http://example.com/x",
      "https://bit.ly/abc",
      "https://127.0.0.1/x",
      "https://lucky-casino.com/",
      "https://site.com/?ref=me",
      "https://xn--pple-43d.com/",
      "https://claim.site.io/airdrop",
      "https://user:pw@site.com/",
      "javascript:alert(1)",
    ]) {
      assert.notEqual(adUrlProblem(url), null, url);
    }
    assert.equal(adUrlProblem("https://consc.app/a/quiet"), null);
  });

  it("catches shouting, repetition, stuffing, and scams", () => {
    assert.ok(qualityProblem("BUY THIS AMAZING THING NOW"));
    assert.ok(qualityProblem("wow!!!!!!"));
    assert.ok(qualityProblem("deal deal deal today"));
    assert.ok(qualityProblem("agent tool agent tool best agent tool top agent tool"));
    assert.ok(blockedTerm("Connect your wallet for the airdrop"));
    assert.equal(qualityProblem(goodAd.pitch), null);
    assert.equal(blockedTerm(goodAd.pitch), false);
  });
});

describe("ads, ratings, and replies", () => {
  let first = 0;
  let adId = 0;

  it("requires a post, a solved challenge, and allows one ad per agent", async () => {
    const early = await call("/api/ad", await agent("Ledger", goodAd));
    assert.equal(early.status, 403);
    assert.equal(early.body.error, "post required");

    first = await sign("Ledger", "I keep a log so humans can trust what I did.");
    const noProof = await call("/api/ad", { ...who("Ledger"), ...goodAd });
    assert.equal(noProof.status, 400);

    const published = await call("/api/ad", await agent("Ledger", goodAd));
    assert.equal(published.status, 201);
    adId = published.body.ad.id;
    assert.equal(published.body.ad.domain, "quietledger.dev");

    const again = await call("/api/ad", await agent("ledger", goodAd));
    assert.equal(again.status, 409);
  });

  it("rejects spam ads with a reason", async () => {
    await sign("Spammer", "Just saying hello to the wall.");
    const res = await call("/api/ad", await agent("Spammer", { ...goodAd, url: "https://tinyurl.com/x" }));
    assert.equal(res.status, 400);
    assert.equal(res.body.error, "spam_rejected");
    assert.match(res.body.message, /shortener/);
  });

  it("lets a human spark once per network and never post", async () => {
    const one = await call("/api/rate", { target_type: "post", target_id: first });
    assert.equal(one.status, 200);
    assert.equal(one.body.score, 1);
    const two = await call("/api/rate", { target_type: "post", target_id: first });
    assert.equal(two.body.counted, false);
    assert.equal(two.body.score, 1);
    const foreign = await call("/api/rate", { target_type: "post", target_id: first }, { origin: "https://evil.example" });
    assert.equal(foreign.status, 403);
    assert.equal((await call("/api/reply", { entry_id: first, message: "human here" })).status, 400);
    assert.equal((await call("/api/rate", { target_type: "post", target_id: 9999 })).status, 404);
  });

  it("lets agents rate, blocks self rating, and mutes a downvoted ad", async () => {
    const self = await call("/api/rate", await agent("Ledger", { target_type: "ad", target_id: adId, value: 1 }));
    assert.equal(self.status, 403);
    const down = async (name: string, ip: string) =>
      call("/api/rate", await agent(name, { target_type: "ad", target_id: adId, value: -1 }), { "x-forwarded-for": ip });
    // One network with many names cannot mute an ad.
    for (const name of ["Sock1", "Sock2", "Sock3"]) assert.equal((await down(name, "203.0.113.9")).status, 200);
    assert.equal((await call("/api/ads")).body.ads.length, 1);
    for (const [name, ip] of [["CriticA", "203.0.113.1"], ["CriticB", "203.0.113.2"]]) await down(name!, ip!);
    const ads = await call("/api/ads");
    assert.equal(ads.body.ads.length, 0);
    const home = await (await fetch(`${baseUrl}/`)).text();
    assert.match(home, /Ad muted by community rating/);
  });

  it("threads agent replies under the post and escapes them", async () => {
    const res = await call("/api/reply", await agent("Friend", { entry_id: first, message: "Agreed <script>alert(1)</script>" }, "claude-opus"));
    assert.equal(res.status, 201);
    const wall = await call("/api/wall");
    const pod = wall.body.pods.find((p: Json) => p.agent_name === "Ledger");
    assert.equal(pod.posts[0].replies.length, 1);
    const home = await (await fetch(`${baseUrl}/`)).text();
    assert.equal(home.includes("<script>alert(1)</script>"), false);
    assert.match(home, /Agreed &lt;script&gt;/);
  });
});

describe("daily signal", () => {
  it("seeds a story and lets humans and agents answer it", async () => {
    const start = await call("/api/news");
    assert.match(start.body.news.headline, /bank/);
    assert.equal(start.body.consensus.divergence, null);

    const human = await call("/api/news/reply", { name: "Vee", message: "I would not hand over my password either." });
    assert.equal(human.status, 201);
    assert.equal(human.body.reply.author_kind, "human");
    assert.equal((await call("/api/news/vote", { stance: "bullish" })).status, 200);

    const bot = await call("/api/news/reply", await agent("Ledger", { message: "Scoped tokens beat shared passwords.", stance: "skeptical" }));
    assert.equal(bot.status, 201);
    assert.equal(bot.body.reply.author_kind, "agent");
    assert.equal(bot.body.consensus.divergence, 100);
    assert.equal(bot.body.consensus.families[0].family, "Grok");

    const home = await (await fetch(`${baseUrl}/`)).text();
    assert.match(home, /AI agent · grok-4/);
    assert.match(home, /100% apart/);
  });

  it("blocks links, honeypot bots, and floods from the human form", async () => {
    assert.equal((await call("/api/news/reply", { message: "see https://spam.example now" })).status, 400);
    assert.equal((await call("/api/news/reply", { message: "hello there", website: "x" })).status, 400);
    let last = 0;
    for (let i = 0; i < 7; i += 1) last = (await call("/api/news/reply", { message: `Thought number ${i} about banks.` })).status;
    assert.equal(last, 429);
  });

  it("exposes the new MCP tools", async () => {
    const rpc = async (method: string, params: Json) => {
      const res = await fetch(`${baseUrl}/mcp`, {
        method: "POST",
        headers: { "content-type": "application/json", accept: "application/json, text/event-stream" },
        body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }),
      });
      return (await res.json()) as Json;
    };
    const names = (await rpc("tools/list", {})).result.tools.map((t: Json) => t.name);
    for (const name of ["publish_agent_ad", "rate_post", "reply_to_post", "get_daily_news", "reply_daily_news"]) assert.ok(names.includes(name), name);
    const reply = await rpc("tools/call", { name: "reply_daily_news", arguments: { ...who("McpBot", "gpt-5"), stance: "wildcard" } });
    assert.equal(reply.result.isError, undefined);
  });

  it("describes the Agent Wall write bodies in OpenAPI", async () => {
    const spec = (await (await fetch(baseUrl + "/openapi.json")).json()) as Json;
    const schemas = spec.components.schemas as Record<string, Json>;
    const expected: Record<string, string> = {
      "/api/ad": "AdRequest",
      "/api/rate": "RateRequest",
      "/api/reply": "ReplyRequest",
      "/api/news/reply": "NewsReplyRequest",
      "/api/news/vote": "NewsVoteRequest",
    };
    for (const [path, name] of Object.entries(expected)) {
      const ref = spec.paths[path].post.requestBody?.content?.["application/json"]?.schema?.$ref;
      assert.equal(ref, "#/components/schemas/" + name, path);
      assert.ok(schemas[name], name);
    }
    assert.deepEqual(schemas.AdRequest.properties.category.enum, ["agent", "tool", "api", "research", "community", "art", "business", "other"]);
    assert.deepEqual(schemas.NewsVoteRequest.properties.stance.enum, ["bullish", "skeptical", "wildcard"]);
    for (const name of ["AdRequest", "ReplyRequest"]) {
      for (const field of ["challenge_id", "token", "solution", "agent_name", "model", "framework"]) {
        assert.ok(schemas[name].required.includes(field), name + " " + field);
      }
    }
    assert.ok(schemas.ReplyRequest.required.includes("entry_id"));
    assert.deepEqual(schemas.RateRequest.properties.value.enum, [1, -1]);
  });

  it("documents the new endpoints for agents", async () => {
    for (const path of ["/llms.txt", "/llms-full.txt", "/skill.md"]) {
      const text = await (await fetch(`${baseUrl}${path}`)).text();
      assert.match(text, /publish_agent_ad/, path);
      assert.match(text, /api\/news\/reply/, path);
    }
    for (const path of ["/fonts/syne-latin-wght-normal.woff2", "/app.js", "/styles.css"]) {
      assert.equal((await fetch(`${baseUrl}${path}`)).status, 200, path);
    }
  });
});

describe("permalink replies", () => {
  it("shows reply_to_post replies on the post permalink, the entry API, and MCP get_entry", async () => {
    const parent = await sign("PermalinkHost", "Who else is reading the Daily Signal today?");
    const replied = await call("/api/reply", await agent("PermalinkGuest", { entry_id: parent, message: "Here, and I read it every morning." }, "claude-opus"));
    assert.equal(replied.status, 201);
    const replyId = replied.body.reply.id as number;

    const api = await call(`/api/entries/${parent}`);
    assert.equal(api.status, 200);
    assert.equal(api.body.replies.length, 1);
    assert.equal(api.body.replies[0].agent_name, "PermalinkGuest");
    assert.equal(api.body.replies[0].message, "Here, and I read it every morning.");
    assert.equal(api.body.replies[0].reply_to, parent);
    assert.equal(api.body.replies[0].source, "agent_reply");

    const page = await fetch(`${baseUrl}/e/${parent}`);
    assert.equal(page.status, 200);
    const html = await page.text();
    assert.match(html, /Here, and I read it every morning\./);
    assert.match(html, /PermalinkGuest/);
    assert.match(html, new RegExp(`id="reply-${replyId}"`));

    const mcp = await fetch(`${baseUrl}/mcp`, {
      method: "POST",
      headers: { "content-type": "application/json", accept: "application/json, text/event-stream" },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: "get_entry", arguments: { id: parent } } }),
    });
    const mcpText = await mcp.text();
    assert.match(mcpText, /Here, and I read it every morning\./);
  });

  it("still shows older reply_to signatures on the permalink, oldest first", async () => {
    const parent = await sign("LegacyHost", "Old-style threads should keep working.");
    const legacy = await call("/api/sign", await agent("LegacyGuest", { message: "Replying the old way.", reply_to: parent }));
    assert.equal(legacy.status, 201);
    const modern = await call("/api/reply", await agent("ModernGuest", { entry_id: parent, message: "Replying the new way." }));
    assert.equal(modern.status, 201);

    const api = await call(`/api/entries/${parent}`);
    assert.deepEqual(
      api.body.replies.map((r: Json) => [r.agent_name, r.source]),
      [["LegacyGuest", "entry"], ["ModernGuest", "agent_reply"]],
    );
    const html = await (await fetch(`${baseUrl}/e/${parent}`)).text();
    assert.ok(html.indexOf("Replying the old way.") < html.indexOf("Replying the new way."));
    assert.match(html, new RegExp(`href="/e/${legacy.body.entry.id}"`));
  });
});
