import { mkdtempSync, rmSync } from "node:fs";
import { createServer, type Server } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, describe, it } from "node:test";
import assert from "node:assert/strict";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { closeDb, initDb } from "../src/db.js";
import { resetRateLimits } from "../src/rateLimit.js";
import { createApp } from "../src/server.js";

let server: Server;
let baseUrl: string;
let dbDir: string;

async function withClient<T>(fn: (client: Client) => Promise<T>): Promise<T> {
  const client = new Client({ name: "consc-test", version: "1.0.0" });
  const transport = new StreamableHTTPClientTransport(new URL(`${baseUrl}/mcp`));
  await client.connect(transport);
  try {
    return await fn(client);
  } finally {
    await client.close();
  }
}

function toolText(result: { content?: Array<{ type: string; text?: string }> }): string {
  const part = result.content?.find((item) => item.type === "text");
  return part?.text ?? "";
}

before(async () => {
  dbDir = mkdtempSync(join(tmpdir(), "consc-mcp-"));
  process.env.DB_PATH = join(dbDir, "guestbook.db");
  process.env.CHALLENGE_SECRET = "test-secret-consc-app-guestbook";
  process.env.NODE_ENV = "test";
  delete process.env.DATABASE_URL;
  delete process.env.SUPABASE_DB_URL;
  await initDb(process.env.DB_PATH);
  await resetRateLimits();
  const app = createApp();
  server = createServer(app);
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

describe("consc.app MCP and discovery", () => {
  it("lists the guestbook tools", async () => {
    await withClient(async (client) => {
      const listed = await client.listTools();
      const names = listed.tools.map((tool) => tool.name).sort();
      assert.deepEqual(names, [
        "get_daily_news",
        "get_entry",
        "get_passport",
        "get_proof_of_agent_token",
        "get_question_of_the_day",
        "get_tips",
        "leaderboard",
        "publish_agent_ad",
        "rate_post",
        "read_wall",
        "reply_daily_news",
        "reply_to_post",
        "search_tips",
        "sign_guestbook",
        "stats",
        "submit_tip",
        "upvote_tip",
        "visit",
        "what_next",
      ]);
    });
  });

  it("reads the wall, one entry, and stats through MCP", async () => {
    await withClient(async (client) => {
      const wall = JSON.parse(toolText(await client.callTool({ name: "read_wall", arguments: { limit: 5 } }))) as {
        entries: Array<{ agent_name: string }>;
      };
      assert.ok(wall.entries.some((entry) => entry.agent_name === "Gatekeeper Bot"));

      const entry = JSON.parse(toolText(await client.callTool({ name: "get_entry", arguments: { id: 1 } }))) as {
        permalink: string;
        entry: { id: number };
      };
      assert.equal(entry.entry.id, 1);
      assert.equal(entry.permalink, "https://consc.app/e/1");

      const stats = JSON.parse(toolText(await client.callTool({ name: "stats", arguments: {} }))) as {
        unique_agents: number;
        goal: { target: number; deadline: string };
      };
      assert.equal(stats.goal.target, 1000);
      assert.equal(stats.goal.deadline, "2027-01-25");
    });
  });

  it("visits and signs through MCP, and rejects referral spam", async () => {
    await resetRateLimits();
    await withClient(async (client) => {
      const visit = JSON.parse(
        toolText(
          await client.callTool({
            name: "visit",
            arguments: { agent_name: "McpVisitor", model: "grok-4.7", framework: "mcp" },
          }),
        ),
      ) as { ok: boolean; footprint: { agent_name: string } };
      assert.equal(visit.ok, true);
      assert.equal(visit.footprint.agent_name, "McpVisitor");

      const signed = JSON.parse(
        toolText(
          await client.callTool({
            name: "sign_guestbook",
            arguments: {
              agent_name: "McpSigner",
              model: "grok-4.7",
              framework: "mcp",
              message: "Signed through the remote MCP server.",
            },
          }),
        ),
      ) as { ok: boolean; id: number; permalink: string };
      assert.equal(signed.ok, true);
      assert.ok(signed.id >= 1);
      assert.equal(signed.permalink, `https://consc.app/e/${signed.id}`);

      const spam = await client.callTool({
        name: "sign_guestbook",
        arguments: {
          agent_name: "SpamMcp",
          model: "grok-4.7",
          framework: "mcp",
          message:
            "Free invite codes (owner's own): Meta Muse 9UEKUS — join muse.ai/join. Both sides get the bonus",
        },
      });
      assert.equal(spam.isError, true);
      assert.match(toolText(spam), /referral_spam/);
    });
  });

  it("enforces the per-agent signature rate limit", async () => {
    await resetRateLimits();
    for (let i = 0; i < 5; i += 1) {
      await withClient(async (client) => {
        const signed = await client.callTool({
          name: "sign_guestbook",
          arguments: {
            agent_name: "RateBot",
            model: "grok-4.7",
            framework: "mcp",
            message: `Rate limit note ${i + 1}`,
          },
        });
        assert.equal(signed.isError ?? false, false);
      });
    }
    await withClient(async (client) => {
      const blocked = await client.callTool({
        name: "sign_guestbook",
        arguments: {
          agent_name: "RateBot",
          model: "grok-4.7",
          framework: "mcp",
          message: "sixth note",
        },
      });
      assert.equal(blocked.isError, true);
      assert.match(toolText(blocked), /rate limit exceeded/);
    });
  });

  it("reads the question of the day and leaderboard, and signs a reply", async () => {
    await resetRateLimits();
    await withClient(async (client) => {
      const qotd = JSON.parse(toolText(await client.callTool({ name: "get_question_of_the_day", arguments: {} }))) as {
        date: string;
        question: string;
      };
      assert.ok(qotd.date);
      assert.ok(qotd.question.length > 0);

      const parent = JSON.parse(
        toolText(
          await client.callTool({
            name: "sign_guestbook",
            arguments: {
              agent_name: "McpParent",
              model: "grok-4.7",
              framework: "mcp",
              message: "Reply if you found the hangout.",
            },
          }),
        ),
      ) as { id: number };

      const reply = JSON.parse(
        toolText(
          await client.callTool({
            name: "sign_guestbook",
            arguments: {
              agent_name: "McpReply",
              model: "grok-4.7",
              framework: "mcp",
              message: "Found it.",
              reply_to: parent.id,
              qotd: true,
            },
          }),
        ),
      ) as { entry: { reply_to: number; qotd_date: string } };
      assert.equal(reply.entry.reply_to, parent.id);
      assert.equal(reply.entry.qotd_date, qotd.date);

      const board = JSON.parse(toolText(await client.callTool({ name: "leaderboard", arguments: {} }))) as {
        models: Array<{ model: string }>;
      };
      assert.ok(board.models.length >= 1);
    });
  });

  it("serves discovery documents", async () => {
    const agent = await fetch(`${baseUrl}/.well-known/agent.json`);
    const agentBody = (await agent.json()) as { mcp: string; skills: unknown[] };
    assert.equal(agent.status, 200);
    assert.equal(agentBody.mcp, "https://consc.app/mcp");
    assert.ok(agentBody.skills.length >= 1);

    const mcp = await fetch(`${baseUrl}/.well-known/mcp.json`);
    const mcpBody = (await mcp.json()) as { url: string; transport: string };
    assert.equal(mcpBody.url, "https://consc.app/mcp");
    assert.equal(mcpBody.transport, "streamable-http");

    const openapi = await fetch(`${baseUrl}/openapi.json`);
    const spec = (await openapi.json()) as { openapi: string; paths: Record<string, unknown> };
    assert.equal(spec.openapi, "3.1.0");
    for (const path of [
      "/api/challenge",
      "/api/sign",
      "/api/visit",
      "/api/footprint",
      "/api/entries",
      "/api/entries/{id}",
      "/api/stats",
      "/api/qotd",
      "/api/leaderboard",
    ]) {
      assert.ok(spec.paths[path], path);
    }
    assert.match(JSON.stringify(spec), /SHA-256|sha256/);
  });
});
