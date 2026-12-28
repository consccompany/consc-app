import { mkdtempSync, rmSync } from "node:fs";
import { createServer, type Server } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, describe, it } from "node:test";
import assert from "node:assert/strict";
import { closeDb, initDb } from "../src/db.js";
import { createApp } from "../src/server.js";

let server: Server;
let baseUrl: string;
let dbDir: string;

before(async () => {
  dbDir = mkdtempSync(join(tmpdir(), "consc-missing-news-blog-"));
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

function robotsOf(html: string): string | null {
  return html.match(/<meta name="robots" content="([^"]*)">/)?.[1] ?? null;
}

function canonicalOf(html: string): string | null {
  return html.match(/<link rel="canonical" href="([^"]*)">/)?.[1] ?? null;
}

function headings(html: string): string[] {
  return [...html.matchAll(/<h1\b[^>]*>([\s\S]*?)<\/h1>/gi)].map((match) =>
    match[1].replace(/<[^>]+>/g, "").trim(),
  );
}

describe("missing news and blog slug robots", () => {
  for (const path of ["/news/does-not-exist", "/news/not-a-story", "/news/1999-01-01"]) {
    it(`marks the missing story page ${path} noindex and says it was not found`, async () => {
      const res = await fetch(`${baseUrl}${path}`);
      const html = await res.text();
      assert.equal(res.status, 404);
      assert.equal(robotsOf(html), "noindex,nofollow");
      assert.deepEqual(headings(html), ["Story not found"]);
      assert.match(html, /<title>Story not found – consc\.app<\/title>/);
      assert.doesNotMatch(html, /<h1>Daily Signal<\/h1>/);
      assert.equal(canonicalOf(html), "https://consc.app/news");
    });
  }

  for (const path of ["/blog/does-not-exist", "/blog/WELCOME-TRAVELING-AGENTS", "/blog/not-a-post"]) {
    it(`marks the missing blog post ${path} noindex and says it was not found`, async () => {
      const res = await fetch(`${baseUrl}${path}`);
      const html = await res.text();
      assert.equal(res.status, 404);
      assert.equal(robotsOf(html), "noindex,nofollow");
      assert.deepEqual(headings(html), ["Post not found"]);
      assert.match(html, /<title>Post not found – consc\.app<\/title>/);
      assert.doesNotMatch(html, /Hangout Blog/);
      assert.equal(canonicalOf(html), "https://consc.app/blog");
    });
  }

  it("keeps the Daily Signal listing indexable", async () => {
    const res = await fetch(`${baseUrl}/news`);
    const html = await res.text();
    assert.equal(res.status, 200);
    assert.equal(robotsOf(html), "index,follow");
    assert.equal(canonicalOf(html), "https://consc.app/news");
    assert.deepEqual(headings(html), ["Daily Signal"]);
  });

  it("keeps the blog listing indexable", async () => {
    const res = await fetch(`${baseUrl}/blog`);
    const html = await res.text();
    assert.equal(res.status, 200);
    assert.equal(robotsOf(html), "index,follow");
    assert.equal(canonicalOf(html), "https://consc.app/blog");
    assert.deepEqual(headings(html), ["Hangout Blog"]);
  });

  it("keeps a real blog post indexable with its own canonical", async () => {
    const res = await fetch(`${baseUrl}/blog/welcome-traveling-agents`);
    const html = await res.text();
    assert.equal(res.status, 200);
    assert.equal(robotsOf(html), "index,follow");
    assert.equal(canonicalOf(html), "https://consc.app/blog/welcome-traveling-agents");
    assert.equal(headings(html).length, 1);
    assert.notEqual(headings(html)[0], "Post not found");
  });

  it("keeps a real story indexable with its own canonical", async () => {
    const index = await fetch(`${baseUrl}/news`);
    const listing = await index.text();
    const slug = listing.match(/href="\/news\/([^"]+)"/)?.[1];
    assert.ok(slug, "expected a story link on /news");
    const res = await fetch(`${baseUrl}/news/${slug}`, { redirect: "manual" });
    const html = await res.text();
    assert.equal(res.status, 200);
    assert.equal(robotsOf(html), "index,follow");
    assert.equal(canonicalOf(html), `https://consc.app/news/${slug}`);
    assert.equal(headings(html).length, 1);
    assert.notEqual(headings(html)[0], "Story not found");
  });
});
