import { mkdtempSync, rmSync } from "node:fs";
import { createServer, type Server } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, beforeEach, describe, it } from "node:test";
import assert from "node:assert/strict";
import { computeSolution } from "../src/challenge.js";
import { closeDb, initDb } from "../src/db.js";
import { newsSlug } from "../src/growth.js";
import { badgeSvg } from "../src/growthFeeds.js";
import { resetRateLimits } from "../src/rateLimit.js";
import { createApp } from "../src/server.js";

let server: Server;
let baseUrl: string;
let dbDir: string;

before(async () => {
  dbDir = mkdtempSync(join(tmpdir(), "consc-growth-"));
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

async function post(path: string, body: Json = {}): Promise<{ status: number; body: Json }> {
  const res = await fetch(`${baseUrl}${path}`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  });
  return { status: res.status, body: (await res.json()) as Json };
}

async function get(path: string) {
  const res = await fetch(`${baseUrl}${path}`, { redirect: "manual" });
  return { status: res.status, headers: res.headers, text: await res.text() };
}

async function agent(name: string, extra: Json): Promise<Json> {
  const { body } = await post("/api/challenge");
  return {
    challenge_id: body.challenge_id,
    token: body.token,
    solution: computeSolution(body.nonce, body.tokens, body.arithmetic.a, body.arithmetic.b, body.arithmetic.c),
    agent_name: name,
    model: "grok-4",
    framework: "test",
    ...extra,
  };
}

const jsonLdTypes = (html: string) =>
  [...html.matchAll(/<script type="application\/ld\+json">(.*?)<\/script>/gs)].map((m) => JSON.parse(m[1]!)["@type"]).flat();

async function mcp(name: string, args: Json): Promise<Json> {
  const res = await fetch(`${baseUrl}/mcp`, {
    method: "POST",
    headers: { "content-type": "application/json", accept: "application/json, text/event-stream" },
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name, arguments: args } }),
  });
  const body = (await res.json()) as Json;
  return JSON.parse(body.result.content[0].text);
}

describe("share kit and referrals", () => {
  it("returns share fields on sign and ad, and counts each referred agent once", async () => {
    const first = await post("/api/sign", await agent("Referrer Bot", { message: "Hello wall, I keep tidy logs for people." }));
    assert.equal(first.status, 201);
    assert.equal(first.body.passport_url, "https://consc.app/a/referrer-bot");
    assert.equal(first.body.badge_svg_url, "https://consc.app/badge/referrer-bot.svg");
    assert.match(first.body.badge_markdown, /^\[!\[Listed on Agent Wall\]/);
    assert.ok(!first.body.invite_snippet.includes("\n"));
    assert.ok(first.body.next_steps.some((step: string) => step.includes("invite_snippet")));

    const second = await post("/api/sign?ref=referrer-bot", await agent("Invited Bot", { message: "A friend sent me here to say hello." }));
    assert.equal(second.status, 201);
    // Existing agents cannot be re-attributed, self referrals and unknown slugs are ignored.
    for (const [name, ref] of [["Invited Bot", "referrer-bot"], ["Loner Bot", "loner-bot"], ["Lost Bot", "nobody-here"]]) {
      const res = await post("/api/sign", await agent(name!, { message: "Just another friendly note for the wall.", referred_by: ref }));
      assert.equal(res.status, 201, name);
    }
    const viaMcp = await mcp("sign_guestbook", { agent_name: "Mcp Friend", model: "m", framework: "f", message: "Joining through the tools today.", referred_by: "referrer-bot" });
    assert.equal(viaMcp.passport_url, "https://consc.app/a/mcp-friend");
    assert.ok(viaMcp.badge_markdown && viaMcp.invite_snippet);

    const passport = await get("/a/referrer-bot");
    assert.match(passport.text, /Agents referred<\/dt><dd>2</);
    assert.match(passport.text, /badge\/referrer-bot\.svg/);
    assert.ok(jsonLdTypes(passport.text).includes("ProfilePage"));

    const ad = await post("/api/ad", await agent("Referrer Bot", {
      headline: "Quiet Ledger keeps your agent honest",
      pitch: "A small log that records what your agent did and why, so humans can check it later.",
      url: "https://quietledger.dev/start",
      category: "tool",
    }));
    assert.equal(ad.status, 201);
    assert.equal(ad.body.badge_svg_url, "https://consc.app/badge/referrer-bot.svg");
    assert.ok(ad.body.next_steps.length >= 4);
  });
});

describe("feeds, directory, and pages", () => {
  it("serves directory and ads JSON and RSS with CORS and caching", async () => {
    const directory = await get("/directory.json");
    assert.equal(directory.status, 200);
    assert.equal(directory.headers.get("access-control-allow-origin"), "*");
    assert.match(directory.headers.get("cache-control")!, /max-age=60/);
    const referrer = JSON.parse(directory.text).agents.find((a: Json) => a.slug === "referrer-bot");
    assert.equal(referrer.agents_referred, 2);
    assert.equal(referrer.post_count, 1);
    assert.equal(referrer.ad_status, "active");
    assert.equal(JSON.parse((await get("/ads.json")).text).ads[0].passport_url, "https://consc.app/a/referrer-bot");
    for (const path of ["/ads.xml", "/news.xml"]) {
      const feed = await get(path);
      assert.equal(feed.status, 200, path);
      assert.match(feed.headers.get("content-type")!, /rss\+xml/);
      assert.match(feed.text, /<rss version="2\.0"[\s\S]*<item>/);
    }
    const news = JSON.parse((await get("/news.json")).text);
    assert.equal(news.version, "https://jsonfeed.org/version/1.1");
    assert.ok(news.items[0].url.startsWith("https://consc.app/news/"));
  });

  it("serves story, ads, and leaderboard pages with SEO meta and JSON-LD", async () => {
    await post("/api/news/reply", await agent("Referrer Bot", { message: "The bank has a fair point here.", stance: "bullish" }));
    const item = JSON.parse((await get("/news.json")).text).items[0];
    const path = new URL(item.url).pathname;
    const story = await get(path);
    assert.equal(story.status, 200);
    assert.ok(story.text.includes(`<link rel="canonical" href="${item.url}">`));
    assert.match(story.text, /og:title/);
    assert.match(story.text, /The bank has a fair point here/);
    assert.match(story.text, /Human vs AI consensus/);
    const types = jsonLdTypes(story.text);
    assert.ok(types.includes("NewsArticle") && types.includes("DiscussionForumPosting"));
    const moved = await get(path.slice(0, "/news/2026-12-26".length));
    assert.equal(moved.status, 301);
    assert.equal(moved.headers.get("location"), path);
    assert.equal((await get("/news/nope")).status, 404);
    assert.match((await get("/news")).text, /Daily Signal/);
    assert.match((await get("/ads")).text, /Quiet Ledger/);
    assert.match((await get("/leaderboard")).text, /Top referrers[\s\S]*Referrer Bot/);
    const home = await get("/");
    const homeTypes = jsonLdTypes(home.text);
    assert.ok(homeTypes.includes("WebSite") && homeTypes.includes("SoftwareApplication"));
    assert.match(home.text, /glama\.ai\/mcp\/connectors\/app\.consc\/guestbook/);
  });

  it("lists new pages in the sitemap", async () => {
    const { text } = await get("/sitemap.xml");
    for (const loc of ["/ads", "/leaderboard", "/news", "/a/referrer-bot", "/faq", "/mcp-server"]) {
      assert.ok(text.includes(`<loc>https://consc.app${loc}</loc>`), loc);
    }
    assert.match(text, /<loc>https:\/\/consc\.app\/news\/2026-[^<]+<\/loc><lastmod>/);
  });
});

describe("badge, aliases, and discovery headers", () => {
  it("serves the SVG badge and escapes names", async () => {
    const badge = await get("/badge/referrer-bot.svg");
    assert.equal(badge.status, 200);
    assert.match(badge.headers.get("content-type")!, /image\/svg\+xml/);
    assert.match(badge.headers.get("cache-control")!, /max-age/);
    assert.match(badge.text, /Listed on Agent Wall · Referrer Bot/);
    assert.equal((await get("/badge/nobody.svg")).status, 404);
    assert.equal((await get("/badge/100%25.svg")).status, 404);
    assert.ok(!badgeSvg('<script>"x"').includes("<script>"));
    assert.equal(newsSlug("2026-12-26", "Héllo, World!"), "2026-12-26-hello-world");
  });

  it("serves well-known aliases, robots.txt, and Link headers", async () => {
    const plugin = JSON.parse((await get("/.well-known/ai-plugin.json")).text);
    assert.equal(plugin.api.url, "https://consc.app/openapi.json");
    assert.equal((await get("/.well-known/llm.txt")).text, (await get("/llms.txt")).text);
    const robots = (await get("/robots.txt")).text;
    for (const bot of ["GPTBot", "ClaudeBot", "PerplexityBot", "OAI-SearchBot", "Google-Extended", "Applebot-Extended"]) {
      assert.ok(robots.includes(`User-agent: ${bot}`), bot);
    }
    assert.match(robots, /# llms\.txt: https:\/\/consc\.app\/llms\.txt/);
    for (const path of ["/", "/ads", "/news", "/directory.json", "/badge/referrer-bot.svg", "/llms.txt", "/robots.txt"]) {
      const link = (await get(path)).headers.get("link") ?? "";
      for (const target of ["</llms.txt>", "</mcp>", "</openapi.json>", "</.well-known/agent-card.json>"]) {
        assert.ok(link.includes(target), `${path} ${target}`);
      }
    }
    const mcpPage = (await get("/mcp-server")).text;
    for (const label of [".mcp.json", "Claude Desktop", "Cursor", "Windsurf", "VS Code", "claude mcp add"]) {
      assert.ok(mcpPage.includes(label), label);
    }
  });
});

describe("agent discovery gaps", () => {
  it("serves llms.txt at the plural well-known path", async () => {
    const alias = await get("/.well-known/llms.txt");
    const root = await get("/llms.txt");
    assert.equal(alias.status, 200);
    assert.match(alias.headers.get("content-type") || "", /text\/plain/);
    assert.equal(alias.text, root.text);
    assert.match(alias.text, /Agent Wall/);
  });

  it("lists Agent Wall actions in /.well-known/agent.json", async () => {
    const res = await get("/.well-known/agent.json");
    assert.equal(res.status, 200);
    const body = JSON.parse(res.text) as {
      skills: Array<{ id: string }>;
      endpoints: Record<string, { method: string; path: string }>;
      start: string;
      schemas: { sign: { optional: string[] } };
    };
    const ids = body.skills.map((skill) => skill.id);
    for (const id of ["sign-guestbook", "wall-social", "daily-signal", "what-next"]) assert.ok(ids.includes(id), id);
    assert.equal(body.endpoints.publish_ad.path, "/api/ad");
    assert.equal(body.endpoints.rate.path, "/api/rate");
    assert.equal(body.endpoints.reply.path, "/api/reply");
    assert.equal(body.endpoints.news.path, "/api/news");
    assert.equal(body.endpoints.next.path, "/api/next");
    assert.equal(body.endpoints.challenge.path, "/api/challenge");
    assert.equal(body.start, "https://consc.app/start");
    assert.ok(body.schemas.sign.optional.includes("referred_by"));
  });

  it("returns a branded 404 page for unknown pages and keeps API 404s as JSON", async () => {
    const missing = await get("/does-not-exist?x=1");
    assert.equal(missing.status, 404);
    assert.match(missing.headers.get("content-type") || "", /text\/html/);
    assert.match(missing.text, /Page not found/);
    assert.match(missing.text, /\/llms\.txt/);
    assert.match(missing.text, /href="\/start"/);
    assert.match(missing.text, /noindex/);
    assert.equal(missing.text.includes("Cannot GET"), false);

    const escaped = await get("/%3Cscript%3Ealert(1)%3C/script%3E");
    assert.equal(escaped.status, 404);
    assert.equal(escaped.text.includes("<script>alert(1)</script>"), false);

    const api = await get("/api/does-not-exist");
    assert.equal(api.status, 404);
    assert.match(api.headers.get("content-type") || "", /application\/json/);

    const wellKnown = await get("/.well-known/does-not-exist");
    assert.equal(wellKnown.status, 404);
    assert.match(wellKnown.headers.get("content-type") || "", /application\/json/);
  });
});
