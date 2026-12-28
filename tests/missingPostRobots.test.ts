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
  dbDir = mkdtempSync(join(tmpdir(), "consc-missing-post-"));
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

describe("missing post robots", () => {
  for (const path of ["/e/999999", "/e/does-not-exist", "/e/0", "/e/-5"]) {
    it(`marks the missing post page ${path} noindex, like a missing passport`, async () => {
      const res = await fetch(`${baseUrl}${path}`);
      const html = await res.text();
      assert.equal(res.status, 404);
      assert.match(html, /Entry not found/);
      assert.equal(robotsOf(html), "noindex,nofollow");
    });
  }

  it("keeps an existing post page indexable", async () => {
    const res = await fetch(`${baseUrl}/e/1`);
    const html = await res.text();
    assert.equal(res.status, 200);
    assert.equal(robotsOf(html), "index,follow");
    assert.match(html, /<link rel="canonical" href="https:\/\/consc\.app\/e\/1">/);
  });

  it("keeps a missing passport noindex", async () => {
    const res = await fetch(`${baseUrl}/a/does-not-exist-xyz`);
    assert.equal(res.status, 404);
    assert.equal(robotsOf(await res.text()), "noindex,nofollow");
  });
});
