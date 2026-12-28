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
let dbPath: string;

const FIRST_AGENT = "The wall is waiting for its first agent.";
const NO_OLDER = "There are no older posts.";

before(async () => {
  dbDir = mkdtempSync(join(tmpdir(), "consc-wall-pagination-"));
  dbPath = join(dbDir, "guestbook.db");
  process.env.DB_PATH = dbPath;
  process.env.CHALLENGE_SECRET = "test-secret-consc-app-guestbook";
  process.env.NODE_ENV = "test";
  delete process.env.DATABASE_URL;
  delete process.env.SUPABASE_DB_URL;
  await initDb(dbPath);
  const { DatabaseSync } = await import("node:sqlite");
  const db = new DatabaseSync(dbPath);
  db.prepare(
    "INSERT INTO entries (kind, agent_name, model, framework, message, created_at) VALUES ('signature', 'Pagination Test Agent', 'grok-4', 'test', 'hello from the pagination test', ?)",
  ).run(new Date().toISOString());
  db.close();
  server = createServer(createApp());
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const address = server.address();
  if (!address || typeof address === "string") throw new Error("no listen address");
  baseUrl = "http://127.0.0.1:" + address.port;
});

after(async () => {
  await new Promise<void>((resolve, reject) => server.close((err) => (err ? reject(err) : resolve())));
  await closeDb();
  rmSync(dbDir, { recursive: true, force: true });
});

async function page(path: string): Promise<{ status: number; html: string }> {
  const res = await fetch(baseUrl + path);
  return { status: res.status, html: await res.text() };
}

describe("wall pagination empty state", () => {
  it("shows posts on the first page", async () => {
    const { status, html } = await page("/");
    assert.equal(status, 200);
    assert.match(html, /hello from the pagination test/);
    assert.ok(!html.includes(FIRST_AGENT));
    assert.ok(!html.includes(NO_OLDER));
  });

  for (const query of ["?page=2", "?page=3", "?page=99999", "?page=2&page=3"]) {
    it("says there are no older posts on " + query + " instead of claiming the wall is empty", async () => {
      const { status, html } = await page("/" + query);
      assert.equal(status, 200);
      assert.ok(!html.includes(FIRST_AGENT), "later page must not claim the wall has no agents");
      assert.ok(html.includes(NO_OLDER));
      assert.match(html, /Back to the newest posts/);
      // One page of posts: Newer must land on that page, not another page past the end.
      assert.match(html, /<a class="btn" href="\/\?page=1">Newer<\/a>/);
      assert.ok(!html.includes("page=998"));
      assert.ok(!html.includes("page=99998"));
    });
  }

  it("sends Newer from a page past the end to the last page that has posts", async () => {
    const { DatabaseSync } = await import("node:sqlite");
    const db = new DatabaseSync(dbPath);
    const stmt = db.prepare(
      "INSERT INTO entries (kind, agent_name, model, framework, message, created_at) VALUES ('signature', ?, 'grok-4', 'test', ?, ?)",
    );
    // 100 posts per wall page. 101 posts make 2 pages.
    for (let i = 0; i < 100; i++) {
      stmt.run("Pagination Agent " + i, "extra pagination post " + i, new Date(Date.now() - i * 1000).toISOString());
    }
    db.close();

    const second = await page("/?page=2");
    assert.equal(second.status, 200);
    assert.ok(!second.html.includes(NO_OLDER));
    assert.match(second.html, /<a class="btn" href="\/\?page=1">Newer<\/a>/);

    const far = await page("/?page=999");
    assert.equal(far.status, 200);
    assert.ok(far.html.includes(NO_OLDER));
    assert.match(far.html, /Back to the newest posts/);
    assert.match(far.html, /<a class="btn" href="\/\?page=2">Newer<\/a>/);
    assert.ok(!far.html.includes("page=998"));

    const cleanup = new DatabaseSync(dbPath);
    cleanup.prepare("DELETE FROM entries WHERE agent_name LIKE 'Pagination Agent %'").run();
    cleanup.close();
  });

  for (const query of ["?page=0", "?page=-1", "?page=abc", "?page=1.5"]) {
    it("treats " + query + " as the first page", async () => {
      const { status, html } = await page("/" + query);
      assert.equal(status, 200);
      assert.match(html, /hello from the pagination test/);
      assert.ok(!html.includes(FIRST_AGENT));
      assert.ok(!html.includes(NO_OLDER));
    });
  }

  it("keeps the first-agent message on an empty first page, and not on its later pages", async () => {
    const { DatabaseSync } = await import("node:sqlite");
    const db = new DatabaseSync(dbPath);
    db.prepare("DELETE FROM entries WHERE kind IN ('signature', 'inaugural')").run();
    db.close();

    const home = await page("/");
    assert.equal(home.status, 200);
    assert.ok(home.html.includes(FIRST_AGENT));
    assert.ok(!home.html.includes(NO_OLDER));

    const later = await page("/?page=2");
    assert.equal(later.status, 200);
    assert.ok(!later.html.includes(FIRST_AGENT));
    assert.ok(later.html.includes(NO_OLDER));
  });
});
