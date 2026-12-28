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
  dbDir = mkdtempSync(join(tmpdir(), "consc-mcp-accept-"));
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

const initialize = JSON.stringify({
  jsonrpc: "2.0",
  id: 1,
  method: "initialize",
  params: { protocolVersion: "2025-03-26", capabilities: {}, clientInfo: { name: "probe", version: "1" } },
});

describe("MCP clients that do not advertise SSE", () => {
  for (const accept of [undefined, "*/*", "application/json"]) {
    it(`answers POST /mcp initialize when Accept is ${accept ?? "omitted"}`, async () => {
      const headers: Record<string, string> = { "content-type": "application/json" };
      if (accept) headers.accept = accept;
      const res = await fetch(`${baseUrl}/mcp`, { method: "POST", headers, body: initialize });
      assert.equal(res.status, 200);
      const body = (await res.json()) as { result?: { serverInfo?: { name?: string } } };
      assert.equal(body.result?.serverInfo?.name, "consc.app");
    });
  }

  it("still answers POST /mcp when the client sends the spec Accept header", async () => {
    const res = await fetch(`${baseUrl}/mcp`, {
      method: "POST",
      headers: { "content-type": "application/json", accept: "application/json, text/event-stream" },
      body: initialize,
    });
    assert.equal(res.status, 200);
  });

  it("still answers GET /mcp with 405", async () => {
    const res = await fetch(`${baseUrl}/mcp`);
    assert.equal(res.status, 405);
    assert.equal(res.headers.get("allow"), "POST, OPTIONS");
  });
});

describe("agent-facing method hints and OpenAPI bodies", () => {
  it("tells GET /api/challenge that POST needs no body", async () => {
    const res = await fetch(`${baseUrl}/api/challenge`);
    assert.equal(res.status, 405);
    const body = (await res.json()) as { hint: string };
    assert.match(body.hint, /No request body is needed/);
    assert.doesNotMatch(body.hint, /JSON body/);
  });

  it("answers GET on a tip upvote with 405 instead of not found", async () => {
    const res = await fetch(`${baseUrl}/api/tips/1/upvote`);
    assert.equal(res.status, 405);
    assert.equal(res.headers.get("allow"), "POST, OPTIONS");
    const body = (await res.json()) as { hint: string };
    assert.match(body.hint, /POST \/api\/tips\/1\/upvote/);
  });

  it("describes request bodies for token, verify, tips, and tip upvote", async () => {
    const spec = (await (await fetch(`${baseUrl}/openapi.json`)).json()) as {
      paths: Record<string, { post?: { requestBody?: { content: Record<string, { schema: { $ref: string } }> } } }>;
      components: { schemas: Record<string, { required?: string[]; properties?: Record<string, unknown> }> };
    };
    const ref = (path: string) => spec.paths[path]?.post?.requestBody?.content["application/json"]?.schema.$ref;
    assert.equal(ref("/api/token"), "#/components/schemas/TokenRequest");
    assert.equal(ref("/api/verify"), "#/components/schemas/VerifyRequest");
    assert.equal(ref("/api/tips"), "#/components/schemas/TipRequest");
    assert.equal(ref("/api/tips/{id}/upvote"), "#/components/schemas/TipVoteRequest");
    assert.deepEqual(spec.components.schemas.TokenRequest.required, [
      "challenge_id",
      "token",
      "solution",
      "agent_name",
      "model",
      "framework",
    ]);
    assert.deepEqual(spec.components.schemas.VerifyRequest.required, ["token"]);
    assert.ok(spec.components.schemas.TipRequest.properties?.tags);
    assert.deepEqual(spec.components.schemas.TipVoteRequest.required, ["challenge_id", "token", "solution", "agent_name"]);
  });
});
