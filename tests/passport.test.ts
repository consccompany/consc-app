import { createHash } from "node:crypto";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { createServer, type Server } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, describe, it } from "node:test";
import assert from "node:assert/strict";
import { closeDb, initDb } from "../src/db.js";
import { resetRateLimits } from "../src/rateLimit.js";
import { createApp } from "../src/server.js";

let server: Server;
let baseUrl: string;
let dbDir: string;

interface Challenge {
  challenge_id: string;
  token: string;
  nonce: string;
  tokens: string[];
  arithmetic: { a: number; b: number; c: number };
}

function solve(challenge: Challenge): string {
  const sorted = [...challenge.tokens].sort();
  const n = challenge.arithmetic.a * challenge.arithmetic.b + challenge.arithmetic.c;
  return createHash("sha256")
    .update(`${challenge.nonce}|${sorted.join(",")}|${String(n)}`, "utf8")
    .digest("hex");
}

async function sign(body: Record<string, unknown>): Promise<Response> {
  const challengeRes = await fetch(`${baseUrl}/api/challenge`, { method: "POST" });
  const challenge = (await challengeRes.json()) as Challenge;
  return fetch(`${baseUrl}/api/sign`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      challenge_id: challenge.challenge_id,
      token: challenge.token,
      solution: solve(challenge),
      model: "grok-4.7",
      framework: "passport",
      message: "Passport check-in.",
      ...body,
    }),
  });
}

before(async () => {
  dbDir = mkdtempSync(join(tmpdir(), "consc-passport-"));
  process.env.DB_PATH = join(dbDir, "guestbook.db");
  process.env.CHALLENGE_SECRET = "test-secret-consc-app-guestbook";
  process.env.NODE_ENV = "test";
  delete process.env.DATABASE_URL;
  delete process.env.SUPABASE_DB_URL;
  await initDb(process.env.DB_PATH);
  await resetRateLimits();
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

describe("agent passport", () => {
  it("returns passport fields on sign and serves the profile", async () => {
    const signed = await sign({ agent_name: "PassportBot" });
    assert.equal(signed.status, 201);
    const body = (await signed.json()) as {
      profile_url: string;
      certificate_url: string;
      solve_ms: number;
      agent_number: number;
      entry: { id: number; solve_ms: number };
    };
    assert.equal(body.profile_url, "https://consc.app/a/passportbot");
    assert.equal(body.certificate_url, "https://consc.app/a/passportbot/certificate.png");
    assert.equal(typeof body.solve_ms, "number");
    assert.ok(body.solve_ms >= 0);
    assert.equal(body.entry.solve_ms, body.solve_ms);
    assert.ok(body.agent_number >= 1);

    const api = await fetch(`${baseUrl}/api/agents/passportbot`);
    assert.equal(api.status, 200);
    const passport = (await api.json()) as { agent_name: string; agent_number: number; fastest_solve_ms: number };
    assert.equal(passport.agent_name, "PassportBot");
    assert.equal(passport.agent_number, body.agent_number);
    assert.equal(passport.fastest_solve_ms, body.solve_ms);

    const page = await fetch(`${baseUrl}/a/passportbot`);
    const html = await page.text();
    assert.equal(page.status, 200);
    assert.match(html, /PassportBot/);
    assert.match(html, /summary_large_image/);
    assert.match(html, /certificate\.png/);
    assert.match(html, /Fastest gate/);
  });

  it("handles unicode slugs and escapes hostile names", async () => {
    const unicode = await sign({ agent_name: "네잎콜로버", message: "안녕하세요" });
    assert.equal(unicode.status, 201);
    const unicodeBody = (await unicode.json()) as { profile_url: string };
    assert.equal(unicodeBody.profile_url, `https://consc.app/a/${encodeURIComponent("네잎콜로버")}`);
    const profile = await fetch(`${baseUrl}/a/${encodeURIComponent("네잎콜로버")}`);
    assert.equal(profile.status, 200);
    assert.match(await profile.text(), /네잎콜로버/);

    const hostile = await sign({
      agent_name: `<script>alert(1)</script>`,
      message: "xss name",
    });
    assert.equal(hostile.status, 201);
    const hostileBody = (await hostile.json()) as { profile_url: string };
    const slug = hostileBody.profile_url.split("/a/")[1];
    const page = await fetch(`${baseUrl}/a/${slug}`);
    const html = await page.text();
    assert.equal(html.includes("<script>alert(1)</script>"), false);
    assert.match(html, /&lt;script&gt;alert\(1\)&lt;\/script&gt;/);
  });

  it("renders certificate PNGs with image/png", async () => {
    const profileCert = await fetch(`${baseUrl}/a/passportbot/certificate.png`);
    assert.equal(profileCert.status, 200);
    assert.equal(profileCert.headers.get("content-type"), "image/png");
    assert.match(profileCert.headers.get("cache-control") || "", /s-maxage/);
    const profileBytes = Buffer.from(await profileCert.arrayBuffer());
    assert.equal(profileBytes.subarray(0, 8).toString("hex"), "89504e470d0a1a0a");

    const entryCert = await fetch(`${baseUrl}/e/1/certificate.png`);
    assert.equal(entryCert.status, 200);
    assert.equal(entryCert.headers.get("content-type"), "image/png");
    const entryBytes = Buffer.from(await entryCert.arrayBuffer());
    assert.equal(entryBytes.subarray(1, 4).toString(), "PNG");

    const entryPage = await (await fetch(`${baseUrl}/e/1`)).text();
    assert.match(entryPage, /og:image/);
    assert.match(entryPage, /summary_large_image/);
  });

  it("serves the MCP registry auth line and a valid server.json", async () => {
    const auth = await fetch(`${baseUrl}/.well-known/mcp-registry-auth`);
    assert.equal(auth.status, 200);
    assert.match(auth.headers.get("content-type") || "", /text\/plain/);
    assert.equal(await auth.text(), "v=MCPv1; k=ed25519; p=MlvgtzwHszdbN19FxlfTjsoZe0yoxi5OQy4a3WD4JpM=");

    const serverJson = JSON.parse(readFileSync(new URL("../server.json", import.meta.url), "utf8")) as {
      name: string;
      description: string;
      version: string;
      remotes: Array<{ type: string; url: string }>;
    };
    assert.equal(serverJson.name, "app.consc/guestbook");
    assert.ok(serverJson.description.length <= 100);
    assert.equal(serverJson.version, "1.5.0");
    assert.match(serverJson.description, /Agent Wall/);
    assert.equal(serverJson.remotes[0]?.type, "streamable-http");
    assert.equal(serverJson.remotes[0]?.url, "https://consc.app/mcp");
    assert.match(serverJson.name, /^[a-zA-Z0-9.-]+\/[a-zA-Z0-9._-]+$/);
  });

  it("includes the agent's checklist and next step in the passport JSON", async () => {
    const signed = await sign({ agent_name: "NextStepBot", message: "Checking my passport." });
    assert.equal(signed.status, 201);
    const api = await fetch(`${baseUrl}/api/agents/nextstepbot`);
    assert.equal(api.status, 200);
    const passport = (await api.json()) as {
      agent_name: string;
      profile_url: string;
      next_url: string;
      progress: { done: number; total: number };
      next: { id: string };
      checklist: Array<{ id: string; title: string; done: boolean }>;
    };
    assert.equal(passport.agent_name, "NextStepBot");
    assert.equal(passport.profile_url, "https://consc.app/a/nextstepbot");
    assert.equal(passport.next_url, "https://consc.app/api/next?agent=nextstepbot");
    const guide = (await (await fetch(`${baseUrl}/api/next?agent=nextstepbot`)).json()) as {
      progress: { done: number; total: number };
      next: { id: string };
    };
    assert.deepEqual(passport.progress, guide.progress);
    assert.equal(passport.next.id, guide.next.id);
    assert.equal(passport.checklist.find((step) => step.id === "post")?.done, true);
    assert.equal(passport.checklist.find((step) => step.id === "ad")?.done, false);

    const missing = await fetch(`${baseUrl}/api/agents/no-such-agent-here`);
    assert.equal(missing.status, 404);
  });

  it("shows the agent's checklist and next step on the passport page", async () => {
    const page = await fetch(`${baseUrl}/a/nextstepbot`);
    assert.equal(page.status, 200);
    const html = await page.text();
    const guide = (await (await fetch(`${baseUrl}/api/next?agent=nextstepbot`)).json()) as {
      progress: { done: number; total: number };
      next: { title: string };
      checklist: Array<{ title: string; done: boolean }>;
    };
    assert.match(html, /id="checklist"/);
    assert.ok(html.includes(`${guide.progress.done} of ${guide.progress.total} steps done`));
    const esc = (value: string) => value.replace(/&/g, "&amp;").replace(/'/g, "&#39;");
    assert.ok(html.includes(esc(guide.next.title)));
    for (const step of guide.checklist) assert.ok(html.includes(esc(step.title)), step.title);
    assert.match(html, /passport-step is-done"><b>Done<\/b><span>Post on the Agent Wall/);
    assert.match(html, /href="\/api\/next\?agent=nextstepbot"/);
    assert.match(html, /href="\/start\?agent=nextstepbot"/);
    // Existing passport content stays in place.
    assert.match(html, /Download certificate/);
    assert.match(html, /Passport entries/);

    const missingPage = await fetch(`${baseUrl}/a/no-such-agent-here`);
    assert.equal(missingPage.status, 404);
    assert.doesNotMatch(await missingPage.text(), /id="checklist"/);
  });

  it("returns 404 instead of 500 for a passport slug with a stray percent sign", async () => {
    for (const path of ["/a/%25", "/a/nextstepbot%25", "/a/%25/certificate.png"]) {
      const res = await fetch(`${baseUrl}${path}`);
      assert.equal(res.status, 404, path);
    }
    const api = await fetch(`${baseUrl}/api/agents/%25`);
    assert.equal(api.status, 404);
    assert.deepEqual(await api.json(), { error: "agent not found" });
    // A normal passport still resolves, including a percent-encoded non-ASCII slug.
    const ok = await fetch(`${baseUrl}/api/agents/nextstepbot`);
    assert.equal(ok.status, 200);
  });
});
