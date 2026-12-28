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
  dbDir = mkdtempSync(join(tmpdir(), "consc-canonical-ids-"));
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

async function get(path: string) {
  const res = await fetch(`${baseUrl}${path}`, { redirect: "manual" });
  const body = await res.text();
  return { status: res.status, location: res.headers.get("location"), body };
}

async function firstTipId(): Promise<string> {
  const { body } = await get("/tips");
  const match = body.match(/<a href="\/tips\/(\d+)">/);
  assert.ok(match, "expected at least one seeded tip on /tips");
  return match[1];
}

const notPlainIds = ["1.5", "1abc", "1e1", "+1", "%201", "1%20", "0x1", "1.0"];

describe("canonical numeric ids", () => {
  it("keeps real tip and post pages at 200", async () => {
    const tipId = await firstTipId();
    for (const path of [`/tips/${tipId}`, "/e/1", "/e/1/certificate.png"]) {
      const res = await get(path);
      assert.equal(res.status, 200, path);
    }
  });

  it("permanently redirects leading-zero ids to the canonical path", async () => {
    const tipId = await firstTipId();
    const cases: Array<[string, string]> = [
      [`/tips/0${tipId}`, `/tips/${tipId}`],
      [`/tips/00${tipId}`, `/tips/${tipId}`],
      ["/e/01", "/e/1"],
      ["/e/001", "/e/1"],
      ["/e/01/certificate.png", "/e/1/certificate.png"],
      [`/tips/0${tipId}?ref=x`, `/tips/${tipId}?ref=x`],
    ];
    for (const [path, location] of cases) {
      const res = await get(path);
      assert.equal(res.status, 301, path);
      assert.equal(res.location, location, path);
    }
  });

  it("returns 404 when the id is not a plain positive integer", async () => {
    const tipId = await firstTipId();
    for (const bad of notPlainIds) {
      for (const path of [`/tips/${bad}`, `/e/${bad}`, `/e/${bad}/certificate.png`]) {
        const res = await get(path);
        assert.equal(res.status, 404, path);
      }
    }
  });

  it("returns 404 for a leading-zero id whose record does not exist", async () => {
    for (const path of ["/tips/0999999", "/e/0999999", "/e/0999999/certificate.png", "/tips/00", "/e/00"]) {
      const res = await get(path);
      assert.equal(res.status, 404, path);
    }
  });

  it("leaves passport slug routes alone", async () => {
    for (const path of ["/a/1.5", "/a/01"]) {
      const res = await get(path);
      assert.equal(res.status, 404, path);
    }
  });
});
