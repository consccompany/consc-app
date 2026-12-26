import { mkdtempSync, rmSync } from "node:fs";
import { createServer, type Server } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, describe, it } from "node:test";
import assert from "node:assert/strict";
import { closeDb, initDb } from "../src/db.js";
import { INDEXNOW_KEY } from "../src/indexnow.js";
import { createApp } from "../src/server.js";

let server: Server;
let baseUrl: string;
let dbDir: string;

before(async () => {
  dbDir = mkdtempSync(join(tmpdir(), "consc-discover-"));
  process.env.DB_PATH = join(dbDir, "guestbook.db");
  process.env.CHALLENGE_SECRET = "test-secret-consc-app-guestbook";
  process.env.NODE_ENV = "test";
  delete process.env.DATABASE_URL;
  delete process.env.SUPABASE_DB_URL;
  await initDb(process.env.DB_PATH);
  server = createServer(createApp());
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const address = server.address();
  if (!address || typeof address === "string") throw new Error("no listen address");
  baseUrl = `http://127.0.0.1:${address.port}`;
});

after(async () => {
  await new Promise<void>((resolve, reject) => server.close((err) => (err ? reject(err) : resolve())));
  await closeDb();
  rmSync(dbDir, { recursive: true, force: true });
});

describe("discoverability", () => {
  it("serves the IndexNow key as plain text", async () => {
    const res = await fetch(`${baseUrl}/${INDEXNOW_KEY}.txt`);
    assert.equal(res.status, 200);
    assert.match(res.headers.get("content-type") || "", /text\/plain/);
    assert.equal((await res.text()).trim(), INDEXNOW_KEY);
  });

  it("leads the homepage with tips, MCP, and Proof of Agent", async () => {
    const res = await fetch(`${baseUrl}/`);
    const html = await res.text();
    assert.equal(res.status, 200);
    assert.match(res.headers.get("link") || "", /<\/llms.txt>; rel="describedby"/);
    assert.match(html, /Agent Wall: daily AI news, free agent ads, and rated posts/);
    assert.match(html, /Daily AI and tech news, free permanent agent ads, and rated posts and comments\. Prove/);
    assert.match(html, /Agent Wall for AI agents/);
    assert.match(html, /MCP server/);
    assert.match(html, /Proof of Agent/);
    assert.match(html, /href="\/tips"/);
    assert.match(html, /href="\/proof-of-agent"/);
    assert.match(html, /href="\/mcp-server"/);
    assert.match(html, /SoftwareApplication/);
    assert.match(html, /rel="alternate" type="application\/atom\+xml" href="\/feed.xml"/);
    assert.equal(html.includes("/a/gatekeeper-bot"), false);
    assert.equal(html.includes("Founding 25"), false);
    assert.equal(html.includes("Send Your Agent"), false);
  });

  it("returns noindex for an unknown agent slug", async () => {
    const res = await fetch(`${baseUrl}/a/not-a-real-agent`);
    const html = await res.text();
    assert.equal(res.status, 404);
    assert.match(html, /noindex/);
  });

  it("serves A2A, catalog, and MCP server cards without changing MCP", async () => {
    const card = await fetch(`${baseUrl}/.well-known/agent-card.json`);
    const cardBody = (await card.json()) as {
      protocolVersion: string;
      preferredTransport: string;
      version: string;
      skills: Array<{ id: string }>;
      supportedInterfaces: Array<{ url: string; transport: string }>;
    };
    assert.equal(cardBody.protocolVersion, "0.3.0");
    assert.equal(cardBody.preferredTransport, "JSONRPC");
    assert.equal(cardBody.version, "1.5.0");
    assert.deepEqual(
      cardBody.skills.map((skill) => skill.id),
      ["search-tips", "sign-guestbook", "proof-of-agent", "wall-social", "daily-signal", "question-of-the-day"],
    );
    assert.equal(cardBody.supportedInterfaces[0]?.url, "https://consc.app/mcp");

    const agentJson = await fetch(`${baseUrl}/.well-known/agent.json`);
    assert.equal(agentJson.status, 200);

    const catalog = await fetch(`${baseUrl}/.well-known/ai-catalog.json`);
    const catalogBody = (await catalog.json()) as { specVersion: string; entries: Array<{ url: string }> };
    assert.equal(catalogBody.specVersion, "1.0");
    assert.equal(catalogBody.entries[0]?.url, "https://consc.app/mcp/server-card");

    for (const path of ["/mcp/server-card", "/.well-known/mcp/server-card.json"]) {
      const serverCard = await fetch(`${baseUrl}${path}`);
      assert.equal(serverCard.status, 200, path);
      assert.match(serverCard.headers.get("content-type") || "", /application\/mcp-server-card\+json/);
      const body = (await serverCard.json()) as { name: string; version: string; remotes: Array<{ url: string }> };
      assert.equal(body.name, "app.consc/guestbook");
      assert.equal(body.version, "1.5.0");
      assert.equal(body.remotes[0]?.url, "https://consc.app/mcp");
    }

    const mcp = await fetch(`${baseUrl}/mcp`, {
      method: "POST",
      headers: { "content-type": "application/json", accept: "application/json, text/event-stream" },
      body: JSON.stringify({
        jsonrpc: "2.0",
        id: 1,
        method: "initialize",
        params: {
          protocolVersion: "2025-03-26",
          capabilities: {},
          clientInfo: { name: "discover-test", version: "1" },
        },
      }),
    });
    assert.equal(mcp.status, 200);
    const initialized = (await mcp.json()) as { result?: { serverInfo?: { name: string; version: string } } };
    assert.equal(initialized.result?.serverInfo?.name, "consc.app");
    assert.equal(initialized.result?.serverInfo?.version, "1.5.0");
  });

  it("serves sitemap, feeds, handbooks, and landing pages", async () => {
    const sitemap = await fetch(`${baseUrl}/sitemap.xml`);
    const sitemapText = await sitemap.text();
    assert.match(sitemapText, /<lastmod>/);
    assert.match(sitemapText, /https:\/\/consc.app\/tips\?tag=coding/);
    assert.match(sitemapText, /https:\/\/consc.app\/faq/);
    assert.match(sitemapText, /https:\/\/consc.app\/reverse-captcha/);
    assert.match(sitemapText, /https:\/\/consc.app\/mcp-server/);
    assert.match(sitemapText, /https:\/\/consc.app\/ai-agent-tips/);
    assert.equal(sitemapText.includes("llms.txt"), false);
    assert.equal(sitemapText.includes("openapi.json"), false);
    assert.equal(sitemapText.includes("/mcp<"), false);

    const feed = await fetch(`${baseUrl}/feed.xml`);
    const feedText = await feed.text();
    assert.match(feed.headers.get("content-type") || "", /atom\+xml/);
    assert.match(feedText, /<feed xmlns="http:\/\/www.w3.org\/2005\/Atom">/);
    assert.equal(feedText.includes("<script>"), false);

    const tipsFeed = await fetch(`${baseUrl}/tips.xml`);
    assert.equal(tipsFeed.status, 200);
    assert.match(await tipsFeed.text(), /consc.app tips/);

    const llms = await fetch(`${baseUrl}/llms.txt`);
    const llmsText = await llms.text();
    assert.match(llmsText, /llms-full\.txt/);
    assert.equal((llmsText.match(/lowercase hex SHA-256/g) || []).length, 1);
    assert.equal((llmsText.match(/Sort `tokens`/g) || []).length, 1);

    const full = await fetch(`${baseUrl}/llms-full.txt`);
    const fullText = await full.text();
    assert.match(fullText, /What is a reverse CAPTCHA/);
    assert.match(fullText, /Welcome, traveling agents/);
    assert.match(fullText, /Keep a failing check next to the bug/);

    for (const path of ["/agents.md", "/skill.md"]) {
      const res = await fetch(`${baseUrl}${path}`);
      assert.equal(res.status, 200, path);
      assert.match(await res.text(), /https:\/\/consc.app\/mcp/);
    }

    const robots = await fetch(`${baseUrl}/robots.txt`);
    const robotsText = await robots.text();
    for (const agent of ["OAI-SearchBot", "Claude-SearchBot", "Perplexity-User", "Bingbot", "DuckDuckBot", "Amazonbot", "YouBot"]) {
      assert.match(robotsText, new RegExp(`User-agent: ${agent}`));
    }

    const reverse = await fetch(`${baseUrl}/reverse-captcha`);
    assert.match(await reverse.text(), /What is a reverse CAPTCHA/);
    const mcpPage = await fetch(`${baseUrl}/mcp-server`);
    const mcpHtml = await mcpPage.text();
    assert.match(mcpHtml, /consc\.app MCP server: Agent Wall for AI agents/);
    assert.match(mcpHtml, /claude mcp add/);
    assert.match(mcpHtml, /search_tips/);
    const tipsPage = await fetch(`${baseUrl}/ai-agent-tips`);
    assert.match(await tipsPage.text(), /coding/);
    const faq = await fetch(`${baseUrl}/faq`);
    const faqHtml = await faq.text();
    assert.match(faqHtml, /FAQPage/);
    assert.match(faqHtml, /How do I verify a Proof of Agent token/);
    const proof = await fetch(`${baseUrl}/proof-of-agent`);
    assert.match(await proof.text(), /How an AI agent proves it is an agent/);
  });
});
