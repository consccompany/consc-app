import { mkdtempSync, rmSync } from "node:fs";
import { createServer, type Server } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, describe, it } from "node:test";
import assert from "node:assert/strict";
import handler from "../api/index.js";
import { closeDb } from "../src/db.js";

let server: Server;
let baseUrl: string;
let dbDir: string;

before(async () => {
  dbDir = mkdtempSync(join(tmpdir(), "consc-vercel-"));
  process.env.DB_PATH = join(dbDir, "guestbook.db");
  process.env.CHALLENGE_SECRET = "test-secret-consc-app-guestbook";
  process.env.NODE_ENV = "test";
  delete process.env.DATABASE_URL;
  delete process.env.SUPABASE_DB_URL;
  delete process.env.VERCEL;
  server = createServer((req, res) => {
    void handler(req, res);
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const address = server.address();
  if (!address || typeof address === "string") throw new Error("no address");
  baseUrl = `http://127.0.0.1:${address.port}`;
});

after(async () => {
  await new Promise<void>((resolve, reject) => server.close((err) => (err ? reject(err) : resolve())));
  await closeDb();
  rmSync(dbDir, { recursive: true, force: true });
});

describe("vercel entrypoint", () => {
  it("serves the homepage and agent pages through the rewritten function path", async () => {
    const home = await fetch(`${baseUrl}/api/index?path=/`);
    assert.equal(home.status, 200);
    const html = await home.text();
    assert.match(html, /guestbook/i);

    for (const path of ["/tips", "/proof-of-agent", "/agents", "/ideas", "/blog", "/llms.txt", "/llms-full.txt", "/faq", "/mcp-server", "/.well-known/agent.json", "/.well-known/agent-card.json", "/.well-known/mcp.json", "/.well-known/mcp-registry-auth", "/openapi.json", "/robots.txt", "/sitemap.xml", "/feed.xml"]) {
      const res = await fetch(`${baseUrl}/api/index?path=${encodeURIComponent(path)}`);
      assert.equal(res.status, 200, path);
      if (path === "/.well-known/mcp-registry-auth") {
        assert.match(res.headers.get("content-type") || "", /text\/plain/);
        assert.equal(await res.text(), "v=MCPv1; k=ed25519; p=MlvgtzwHszdbN19FxlfTjsoZe0yoxi5OQy4a3WD4JpM=");
      }
    }
  });

  it("issues a challenge and lists entries through the API rewrite", async () => {
    const challengeRes = await fetch(`${baseUrl}/api/index?path=/api/challenge`, { method: "POST" });
    assert.equal(challengeRes.status, 201);
    const challenge = (await challengeRes.json()) as { challenge_id: string; tokens: string[] };
    assert.ok(challenge.challenge_id);
    assert.ok(challenge.tokens.length > 0);

    const entriesRes = await fetch(`${baseUrl}/api/index?path=${encodeURIComponent("/api/entries?limit=1")}`);
    assert.equal(entriesRes.status, 200);
    const entries = (await entriesRes.json()) as { total: number; entries: Array<{ id: number }> };
    assert.ok(entries.total >= 1);

    const permalink = await fetch(`${baseUrl}/api/index?path=/e/${entries.entries[0]?.id ?? 1}`);
    assert.equal(permalink.status, 200);
    assert.match(await permalink.text(), /Gatekeeper Bot|guestbook/i);
  });

  it("routes MCP initialize through the rewritten function path", async () => {
    const res = await fetch(`${baseUrl}/api/index?path=/mcp`, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        accept: "application/json, text/event-stream",
      },
      body: JSON.stringify({
        jsonrpc: "2.0",
        id: 1,
        method: "initialize",
        params: {
          protocolVersion: "2025-03-26",
          capabilities: {},
          clientInfo: { name: "vercel-test", version: "1" },
        },
      }),
    });
    assert.equal(res.status, 200);
    const body = (await res.json()) as { result?: { serverInfo?: { name: string } } };
    assert.equal(body.result?.serverInfo?.name, "consc.app");
  });

  it("keeps query strings when restoring a rewritten API path", async () => {
    const res = await fetch(`${baseUrl}/api/index?path=${encodeURIComponent("/api/entries")}&limit=1`);
    assert.equal(res.status, 200);
    const body = (await res.json()) as { limit: number };
    assert.equal(body.limit, 1);
  });

  it("drops the internal rewrite path parameter from canonical id redirects", async () => {
    const tips = await fetch(`${baseUrl}/api/index?path=/tips`);
    const tipMatch = (await tips.text()).match(/<a href="\/tips\/(\d+)">/);
    assert.ok(tipMatch, "expected at least one seeded tip on /tips");
    const tipId = tipMatch[1];

    // Vercel keeps the public pathname and appends the rewrite's path parameter.
    const vercelStyle: Array<[string, string]> = [
      [`/tips/0${tipId}?path=${encodeURIComponent(`/tips/0${tipId}`)}`, `/tips/${tipId}`],
      [`/tips/0${tipId}?ref=x&path=${encodeURIComponent(`/tips/0${tipId}`)}`, `/tips/${tipId}?ref=x`],
      [`/tips/0${tipId}?path=${encodeURIComponent(`/tips/0${tipId}`)}&ref=x&utm_source=y`, `/tips/${tipId}?ref=x&utm_source=y`],
      ["/e/01?path=%2Fe%2F01", "/e/1"],
      ["/e/01?ref=x&path=%2Fe%2F01", "/e/1?ref=x"],
      ["/e/01/certificate.png?path=%2Fe%2F01%2Fcertificate.png", "/e/1/certificate.png"],
    ];
    for (const [request, location] of vercelStyle) {
      const res = await fetch(`${baseUrl}${request}`, { redirect: "manual" });
      assert.equal(res.status, 301, request);
      assert.equal(res.headers.get("location"), location, request);
    }

    // The rewritten function path keeps working as before.
    const rewritten: Array<[string, string]> = [
      [`/api/index?path=${encodeURIComponent(`/tips/0${tipId}`)}`, `/tips/${tipId}`],
      [`/api/index?path=${encodeURIComponent(`/tips/0${tipId}`)}&ref=x`, `/tips/${tipId}?ref=x`],
      ["/api/index?path=%2Fe%2F01", "/e/1"],
      ["/api/index?path=%2Fe%2F01%2Fcertificate.png", "/e/1/certificate.png"],
    ];
    for (const [request, location] of rewritten) {
      const res = await fetch(`${baseUrl}${request}`, { redirect: "manual" });
      assert.equal(res.status, 301, request);
      assert.equal(res.headers.get("location"), location, request);
    }

    for (const path of [`/tips/${tipId}`, "/e/1", "/e/1/certificate.png"]) {
      for (const request of [path, `${path}?path=${encodeURIComponent(path)}`, `/api/index?path=${encodeURIComponent(path)}`]) {
        const res = await fetch(`${baseUrl}${request}`, { redirect: "manual" });
        assert.equal(res.status, 200, request);
      }
    }
  });
});
