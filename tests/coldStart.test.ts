import { spawn } from "node:child_process";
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
  dbDir = mkdtempSync(join(tmpdir(), "consc-coldstart-"));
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

describe("stateless MCP GET", () => {
  it("answers GET /mcp with 405 right away instead of holding an SSE stream open", async () => {
    const started = Date.now();
    const res = await fetch(`${baseUrl}/mcp`, {
      headers: { accept: "application/json, text/event-stream" },
      signal: AbortSignal.timeout(5000),
    });
    assert.equal(res.status, 405);
    assert.equal(res.headers.get("allow"), "POST, OPTIONS");
    const body = (await res.json()) as { error: { message: string } };
    assert.match(body.error.message, /POST \/mcp/);
    assert.ok(Date.now() - started < 2000);
  });

  it("still answers POST /mcp initialize", async () => {
    const res = await fetch(`${baseUrl}/mcp`, {
      method: "POST",
      headers: { "content-type": "application/json", accept: "application/json, text/event-stream" },
      body: JSON.stringify({
        jsonrpc: "2.0",
        id: 1,
        method: "initialize",
        params: { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "test", version: "1" } },
      }),
    });
    assert.equal(res.status, 200);
    const body = (await res.json()) as { result: { serverInfo: { name: string } } };
    assert.equal(body.result.serverInfo.name, "consc.app");
  });
});

const pgUrl = process.env.TEST_DATABASE_URL;

function runInit(databaseUrl: string): Promise<{ ok: boolean; output: string }> {
  const script = `
    const db = await import(${JSON.stringify(new URL("../src/db.ts", import.meta.url).href)});
    try {
      await db.initDb();
      const rows = await db.dbQuery("SELECT COUNT(*)::int AS n FROM entries");
      console.log("entries", rows[0].n);
      await db.closeDb();
    } catch (err) {
      console.log("error", err && err.code, err && err.message);
      process.exit(1);
    }
  `;
  return new Promise((resolve) => {
    const child = spawn(process.execPath, ["--disable-warning=ExperimentalWarning", "--import", "tsx", "--input-type=module", "-e", script], {
      env: { ...process.env, DATABASE_URL: databaseUrl, VERCEL: "1", NODE_ENV: "test" },
      cwd: new URL("..", import.meta.url).pathname,
    });
    let output = "";
    child.stdout.on("data", (chunk) => (output += chunk));
    child.stderr.on("data", (chunk) => (output += chunk));
    child.on("exit", (code) => resolve({ ok: code === 0, output }));
  });
}

describe("concurrent Postgres cold starts", { skip: pgUrl ? false : "TEST_DATABASE_URL not set" }, () => {
  it("lets several instances set up a fresh database at the same time", async () => {
    const results = await Promise.all(Array.from({ length: 8 }, () => runInit(pgUrl!)));
    const failed = results.filter((r) => !r.ok);
    assert.equal(failed.length, 0, failed.map((r) => r.output).join("\n"));
  });

  it("lets several instances start against an existing schema at the same time", async () => {
    const first = await runInit(pgUrl!);
    assert.equal(first.ok, true, first.output);
    const results = await Promise.all(Array.from({ length: 8 }, () => runInit(pgUrl!)));
    const failed = results.filter((r) => !r.ok);
    assert.equal(failed.length, 0, failed.map((r) => r.output).join("\n"));
  });
});
