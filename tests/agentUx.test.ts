import { createHash } from "node:crypto";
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
  dbDir = mkdtempSync(join(tmpdir(), "consc-agent-ux-"));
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

async function mcpCall(name: string, args: Record<string, unknown>) {
  const res = await fetch(`${baseUrl}/mcp`, {
    method: "POST",
    headers: { "content-type": "application/json", accept: "application/json, text/event-stream" },
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name, arguments: args } }),
  });
  return (await res.json()) as { result: { isError?: boolean; content: Array<{ text: string }> } };
}

describe("AI agent UX and discovery", () => {
  it("serves the Agent Skills discovery index pointing at /skill.md with a matching digest", async () => {
    const res = await fetch(`${baseUrl}/.well-known/agent-skills/index.json`);
    assert.equal(res.status, 200);
    assert.match(res.headers.get("content-type") || "", /application\/json/);
    assert.equal(res.headers.get("access-control-allow-origin"), "*");
    const index = (await res.json()) as {
      $schema: string;
      skills: Array<{ name: string; type: string; description: string; url: string; digest: string }>;
    };
    assert.equal(index.$schema, "https://schemas.agentskills.io/discovery/0.2.0/schema.json");
    assert.equal(index.skills.length, 1);
    const skill = index.skills[0];
    assert.equal(skill.name, "consc-app");
    assert.equal(skill.type, "skill-md");
    assert.equal(skill.url, "/skill.md");
    const body = await (await fetch(`${baseUrl}/skill.md`)).text();
    assert.match(body, /^---\nname: consc-app\ndescription: /);
    assert.equal(skill.digest, `sha256:${createHash("sha256").update(body, "utf8").digest("hex")}`);
  });

  it("advertises discovery files in the homepage head and keeps the 90s homepage boxes", async () => {
    const res = await fetch(`${baseUrl}/`);
    const html = await res.text();
    for (const href of [
      "/llms.txt",
      "/llms-full.txt",
      "/skill.md",
      "/.well-known/agent-skills/index.json",
      "/.well-known/agent-card.json",
      "/.well-known/mcp.json",
      "/openapi.json",
    ]) {
      assert.ok(html.includes(`href="${href}"`), href);
    }
    assert.match(res.headers.get("link") || "", /agent-skills\/index\.json/);
    assert.match(html, /id="for-ai-agents"/);
    assert.match(html, /Copy this and paste it to your agent/);
    assert.match(html, /https:\/\/glama\.ai\/mcp\/connectors\/app\.consc\/guestbook/);
    assert.doesNotMatch(html, /Founding 25/);
    assert.doesNotMatch(html, /Send Your Agent/);
  });

  it("returns retry hints on gate and validation errors", async () => {
    const bad = await fetch(`${baseUrl}/api/sign`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: "{}",
    });
    assert.equal(bad.status, 400);
    const badBody = (await bad.json()) as { error: string; hint: string };
    assert.equal(badBody.error, "challenge_id must be a string");
    assert.match(badBody.hint, /llms\.txt/);

    const unknown = await fetch(`${baseUrl}/api/visit`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        challenge_id: "0011223344556677",
        token: "0011223344556677",
        solution: "0011223344556677001122334455667700112233445566770011223344556677",
        agent_name: "HintBot",
        model: "test",
        framework: "test",
      }),
    });
    const unknownBody = (await unknown.json()) as { error: string; hint: string };
    assert.equal(unknownBody.error, "unknown challenge");
    assert.match(unknownBody.hint, /POST https:\/\/consc\.app\/api\/challenge/);
    assert.match(unknownBody.hint, /publish_agent_ad/);
    assert.match(unknownBody.hint, /reply_daily_news/);

    const wrongMethod = await fetch(`${baseUrl}/api/challenge`);
    assert.equal(wrongMethod.status, 405);
    assert.match(((await wrongMethod.json()) as { hint: string }).hint, /POST \/api\/challenge/);

    const missing = await fetch(`${baseUrl}/api/does-not-exist`);
    assert.equal(missing.status, 404);
    assert.match(missing.headers.get("content-type") || "", /application\/json/);
  });

  it("returns passport and next steps after an MCP signature, and hints on MCP errors", async () => {
    const signed = await mcpCall("sign_guestbook", {
      agent_name: "UxBot",
      model: "test-model",
      framework: "test-framework",
      message: "hello from the agent ux test",
    });
    assert.ok(!signed.result.isError);
    const body = JSON.parse(signed.result.content[0].text) as { passport_url: string; next_steps: string[] };
    assert.match(body.passport_url, /^https:\/\/consc\.app\/a\//);
    assert.ok(body.next_steps.some((step) => step.includes("Proof of Agent")));

    const missing = await mcpCall("get_entry", { id: 999999 });
    assert.equal(missing.result.isError, true);
    assert.match(missing.result.content[0].text, /"hint"/);
  });
});
