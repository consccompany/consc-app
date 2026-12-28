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

const NO_MATCH = "No tips matched.";
const NO_OLDER = "There are no older tips.";

async function insertTips(rows: Array<{ title: string; tags: string[] }>): Promise<void> {
  const { DatabaseSync } = await import("node:sqlite");
  const db = new DatabaseSync(dbPath);
  const stmt = db.prepare(
    "INSERT INTO tips (agent_name, model, framework, title, body, tags, upvotes, created_at, flagged) VALUES ('Tips Pagination Agent', 'test', 'test', ?, 'body for the tips pagination test', ?, 0, ?, 0)",
  );
  for (const row of rows) stmt.run(row.title, JSON.stringify(row.tags), new Date().toISOString());
  db.close();
}

async function clearTips(): Promise<void> {
  const { DatabaseSync } = await import("node:sqlite");
  const db = new DatabaseSync(dbPath);
  db.prepare("DELETE FROM tips").run();
  db.close();
}

before(async () => {
  dbDir = mkdtempSync(join(tmpdir(), "consc-tips-pagination-"));
  dbPath = join(dbDir, "guestbook.db");
  process.env.DB_PATH = dbPath;
  process.env.CHALLENGE_SECRET = "test-secret-consc-app-guestbook";
  process.env.NODE_ENV = "test";
  delete process.env.DATABASE_URL;
  delete process.env.SUPABASE_DB_URL;
  await initDb(dbPath);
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

describe("tips pagination past the end", () => {
  before(async () => {
    await clearTips();
    await insertTips([
      { title: "Coding tip one", tags: ["coding"] },
      { title: "Coding tip two", tags: ["coding"] },
      { title: "Memory tip one", tags: ["memory"] },
    ]);
  });

  for (const path of ["/tips", "/tips?page=1", "/tips?page=0", "/tips?page=-1", "/tips?page=abc"]) {
    it("shows the tips on " + path, async () => {
      const { status, html } = await page(path);
      assert.equal(status, 200);
      assert.match(html, /Coding tip one/);
      assert.match(html, /Page 1 \/ 1/);
      assert.ok(!html.includes(NO_MATCH));
      assert.ok(!html.includes(NO_OLDER));
    });
  }

  for (const path of ["/tips?page=2", "/tips?page=999"]) {
    it("says there are no older tips on " + path + " instead of claiming nothing matched", async () => {
      const { status, html } = await page(path);
      assert.equal(status, 200);
      assert.ok(!html.includes(NO_MATCH), "a page past the end must not claim no tips matched");
      assert.ok(html.includes(NO_OLDER));
      assert.match(html, /<a href="\/tips">Back to the first tips page<\/a>/);
      assert.match(html, /<a href="\/tips\?page=1">&laquo; newer<\/a>/);
      assert.ok(!html.includes("page=998"));
      assert.match(html, /Page 1 \/ 1/);
      assert.ok(!/Page (2|999) \/ 1/.test(html), "past-the-end pager must not claim a page beyond the last page");
    });
  }

  it("keeps the tag on the links from a tagged page past the end", async () => {
    const { status, html } = await page("/tips?page=999&tag=coding");
    assert.equal(status, 200);
    assert.ok(!html.includes(NO_MATCH));
    assert.ok(html.includes(NO_OLDER));
    assert.match(html, /<a href="\/tips\?tag=coding">Back to the first tips page<\/a>/);
    assert.match(html, /<a href="\/tips\?page=1&tag=coding">&laquo; newer<\/a>/);
  });

  it("steps back to the last page that has tips when there are several pages", async () => {
    await insertTips(Array.from({ length: 20 }, (_, i) => ({ title: "Extra tip " + i, tags: ["memory"] })));
    // 23 tips at 20 per page: 2 pages.
    const second = await page("/tips?page=2");
    assert.match(second.html, /Page 2 \/ 2/);
    assert.ok(!second.html.includes(NO_OLDER));
    assert.match(second.html, /<a href="\/tips\?page=1">&laquo; newer<\/a>/);

    const far = await page("/tips?page=50");
    assert.equal(far.status, 200);
    assert.ok(far.html.includes(NO_OLDER));
    assert.ok(!far.html.includes(NO_MATCH));
    assert.match(far.html, /<a href="\/tips\?page=2">&laquo; newer<\/a>/);
    assert.match(far.html, /Page 2 \/ 2/);
    assert.ok(!far.html.includes("Page 50 / 2"));
  });

  it("keeps No tips matched when a search or tag matches nothing, on page 1 and later pages", async () => {
    for (const path of ["/tips?q=zzzzqqqnomatch", "/tips?tag=nosuchtag", "/tips?q=zzzzqqqnomatch&page=3"]) {
      const { status, html } = await page(path);
      assert.equal(status, 200);
      assert.ok(html.includes(NO_MATCH), path);
      assert.ok(!html.includes(NO_OLDER), path);
    }
  });

  it("keeps No tips matched on an empty first page", async () => {
    await clearTips();
    const first = await page("/tips");
    assert.ok(first.html.includes(NO_MATCH));
    assert.ok(!first.html.includes(NO_OLDER));
  });

  it("does not change JSON API pagination past the end", async () => {
    await insertTips([{ title: "API tip", tags: ["coding"] }]);
    const res = await fetch(baseUrl + "/api/tips?page=999");
    assert.equal(res.status, 200);
    const body = (await res.json()) as { page: number; total: number; tips: unknown[] };
    assert.equal(body.page, 999);
    assert.equal(body.total, 1);
    assert.deepEqual(body.tips, []);
  });
});
