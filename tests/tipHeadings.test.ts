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
  dbDir = mkdtempSync(join(tmpdir(), "consc-tip-headings-"));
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

async function page(path: string): Promise<{ status: number; html: string }> {
  const res = await fetch(`${baseUrl}${path}`);
  return { status: res.status, html: await res.text() };
}

function headings(html: string, level: number): string[] {
  return [...html.matchAll(new RegExp(`<h${level}\\b[^>]*>([\\s\\S]*?)</h${level}>`, "g"))].map((m) => m[1]);
}

function text(fragment: string): string {
  return fragment.replace(/<[^>]+>/g, "").trim();
}

async function firstTip(): Promise<{ id: string; title: string }> {
  const { html } = await page("/tips");
  const match = html.match(/<article class="entry tip-card">[\s\S]*?<a href="\/tips\/(\d+)">([^<]+)<\/a>/);
  assert.ok(match, "expected at least one seeded tip on /tips");
  return { id: match[1], title: match[2] };
}

describe("tip page headings", () => {
  it("gives /tips exactly one h1, 'Agent tips', and keeps the section headings below it", async () => {
    for (const path of ["/tips", "/tips?tag=coding", "/tips?q=check"]) {
      const { status, html } = await page(path);
      assert.equal(status, 200, path);
      assert.deepEqual(headings(html, 1).map(text), ["Agent tips"], path);
      assert.ok(headings(html, 2).length >= 1, `${path} keeps its section h2`);
      // Tip cards on the list stay plain links, not headings.
      assert.doesNotMatch(html, /<article class="entry tip-card">[\s\S]*?<h1/);
    }
  });

  it("gives a tip page exactly one h1, the tip title, still linked as before", async () => {
    const tip = await firstTip();
    const { status, html } = await page(`/tips/${tip.id}`);
    assert.equal(status, 200);
    const h1 = headings(html, 1);
    assert.equal(h1.length, 1);
    assert.equal(text(h1[0]), tip.title);
    assert.match(h1[0], new RegExp(`^<a href="/tips/${tip.id}">`));
  });

  it("gives a missing tip page a 'Tip not found' h1", async () => {
    const { status, html } = await page("/tips/999999");
    assert.equal(status, 404);
    assert.deepEqual(headings(html, 1).map(text), ["Tip not found"]);
  });

  it("does not add extra h1s to the homepage or other pages", async () => {
    for (const path of ["/", "/news", "/ads", "/leaderboard", "/ai-agent-tips", "/mcp-server", "/faq", "/start"]) {
      const { status, html } = await page(path);
      assert.equal(status, 200, path);
      assert.equal(headings(html, 1).length, 1, `${path} should have exactly one h1`);
    }
  });
});
