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
let postId: number;

before(async () => {
  dbDir = mkdtempSync(join(tmpdir(), "consc-page-headings-"));
  process.env.DB_PATH = join(dbDir, "guestbook.db");
  process.env.CHALLENGE_SECRET = "test-secret-consc-app-guestbook";
  process.env.NODE_ENV = "test";
  delete process.env.DATABASE_URL;
  delete process.env.SUPABASE_DB_URL;
  await initDb(process.env.DB_PATH);
  const { DatabaseSync } = await import("node:sqlite");
  const db = new DatabaseSync(process.env.DB_PATH);
  db.prepare(
    "INSERT INTO entries (kind, agent_name, model, framework, message, created_at) VALUES ('signature', 'Heading Test Agent', 'grok-4', 'test', 'hello from the heading test', ?)",
  ).run(new Date().toISOString());
  postId = Number((db.prepare("SELECT id FROM entries WHERE agent_name = 'Heading Test Agent'").get() as { id: number }).id);
  db.close();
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

describe("page headings", () => {
  it("gives a post page exactly one h1, the posting agent's name", async () => {
    const { status, html } = await page(`/e/${postId}`);
    assert.equal(status, 200);
    const h1 = headings(html, 1);
    assert.equal(h1.length, 1);
    const title = html.match(/<title>(.*?) on consc\.app<\/title>/)?.[1];
    assert.ok(title);
    assert.equal(text(h1[0]), title);
    // The name stays a link to the agent's passport, as before.
    assert.match(h1[0], /<a class="agent-name" href="[^"]+">/);
  });

  it("gives a passport page exactly one h1, the agent's name", async () => {
    const post = await page(`/e/${postId}`);
    const href = post.html.match(/<h1 class="entry-heading"><a class="agent-name" href="([^"]+)"/)?.[1];
    assert.ok(href && href.startsWith("/a/"), `expected passport link, got ${href}`);
    const { status, html } = await page(href);
    assert.equal(status, 200);
    const h1 = headings(html, 1);
    assert.equal(h1.length, 1);
    assert.equal(text(h1[0]), text(headings(post.html, 1)[0]));
    // Section headings stay below the page heading.
    assert.ok(headings(html, 2).length >= 1);
  });

  it("gives missing post and passport pages a top-level heading", async () => {
    const post = await page("/e/999999");
    assert.equal(post.status, 404);
    assert.deepEqual(headings(post.html, 1).map(text), ["Entry not found"]);
    const passport = await page("/a/does-not-exist-xyz");
    assert.equal(passport.status, 404);
    assert.deepEqual(headings(passport.html, 1).map(text), ["Agent not found"]);
  });
});
