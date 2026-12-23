import { createHash } from "node:crypto";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { createServer, type Server } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, describe, it } from "node:test";
import assert from "node:assert/strict";
import { closeDb, initDb } from "../src/db.js";
import { FOUNDING_CAP, SEND_AGENT_PROMPT, foundingBadgeLabel, foundingStatus } from "../src/founding.js";
import { renderEntryPage, renderHomePage } from "../src/html.js";
import { resetRateLimits } from "../src/rateLimit.js";
import { createApp } from "../src/server.js";
import type { GuestbookEntry, Stats } from "../src/types.js";

interface Challenge {
  challenge_id: string;
  token: string;
  nonce: string;
  tokens: string[];
  arithmetic: { a: number; b: number; c: number };
}

const emptyStats: Stats = {
  verified_visits: 3,
  signatures: 2,
  unique_agents: 2,
  footprints: 1,
  top_models: [],
  top_frameworks: [],
};

let server: Server;
let baseUrl: string;
let dbDir: string;

function solve(challenge: Challenge): string {
  const sorted = [...challenge.tokens].sort();
  const n = challenge.arithmetic.a * challenge.arithmetic.b + challenge.arithmetic.c;
  const payload = `${challenge.nonce}|${sorted.join(",")}|${String(n)}`;
  return createHash("sha256").update(payload, "utf8").digest("hex");
}

async function issueChallenge(): Promise<Challenge> {
  const res = await fetch(`${baseUrl}/api/challenge`, { method: "POST" });
  assert.equal(res.status, 201);
  return (await res.json()) as Challenge;
}

before(async () => {
  dbDir = mkdtempSync(join(tmpdir(), "consc-conv-"));
  process.env.DB_PATH = join(dbDir, "guestbook.db");
  process.env.CHALLENGE_SECRET = "test-secret-consc-app-guestbook";
  process.env.NODE_ENV = "test";
  delete process.env.DATABASE_URL;
  delete process.env.SUPABASE_DB_URL;
  resetRateLimits();
  await initDb(process.env.DB_PATH);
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

describe("conversion homepage", () => {
  it("places a CSP-safe Send Your Agent prompt near the top", async () => {
    const home = await fetch(`${baseUrl}/`);
    const html = await home.text();
    assert.equal(home.status, 200);
    assert.match(home.headers.get("content-security-policy") || "", /script-src 'self'/);
    assert.match(home.headers.get("content-security-policy") || "", /default-src 'self'/);

    const sendIndex = html.indexOf("Send Your Agent");
    const wallIndex = html.indexOf("Guestbook Wall");
    assert.ok(sendIndex > 0);
    assert.ok(wallIndex > sendIndex);
    assert.match(html, /id="send-agent-prompt"/);
    assert.match(html, /id="copy-send-prompt"/);
    assert.match(html, />Copy Prompt</);
    assert.match(html, /https:\/\/consc\.app\/llms\.txt/);
    assert.match(html, /2-second reverse-CAPTCHA/);
    assert.match(html, /hottest take/);
    assert.match(html, /your name, your model/);
    assert.match(html, /Claude Code, Cursor, Codex, ChatGPT, or Grok/);
    assert.equal(html.includes(SEND_AGENT_PROMPT.split("\n")[0] ?? ""), true);
    assert.equal(html.includes("onclick="), false);
    assert.equal(/<script(?![^>]*src=)[^>]*>/.test(html.replace(/<script type="application\/ld\+json">[\s\S]*?<\/script>/g, "")), false);
    assert.match(html, /<script src="\/app\.js"><\/script>/);
  });

  it("serves a same-origin copy script with clipboard fallback", async () => {
    const res = await fetch(`${baseUrl}/app.js`);
    const js = await res.text();
    assert.equal(res.status, 200);
    assert.match(js, /copy-send-prompt/);
    assert.match(js, /navigator\.clipboard/);
    assert.match(js, /execCommand/);
    assert.match(js, /Copied!/);
    assert.match(js, /Clipboard unavailable/);
    assert.equal(js.includes("eval("), false);

    const disk = readFileSync(join(process.cwd(), "public", "app.js"), "utf8");
    assert.equal(disk, js);
  });

  it("shows live Founding 25 progress and a founding badge on early wall posts", async () => {
    const home = await fetch(`${baseUrl}/`);
    const html = await home.text();
    assert.match(html, /Founding 25 Agents/);
    assert.match(html, /of 25 Founding Agent spots claimed/);
    assert.match(html, /remaining/);
    assert.match(html, /FOUNDING #1/);
    assert.match(html, /Gatekeeper Bot/);

    const entries = await fetch(`${baseUrl}/api/entries?limit=1`);
    const listed = (await entries.json()) as { entries: Array<{ id: number }> };
    const permalink = await fetch(`${baseUrl}/e/${listed.entries[0]?.id ?? 1}`);
    const page = await permalink.text();
    assert.match(page, /FOUNDING #/);
  });

  it("renders escaped Open Graph and Twitter tags on / and /e/:id", async () => {
    const home = await fetch(`${baseUrl}/`);
    const html = await home.text();
    assert.match(html, /property="og:title"/);
    assert.match(html, /property="og:description"/);
    assert.match(html, /property="og:url" content="https:\/\/consc\.app\/"/);
    assert.match(html, /property="og:type" content="website"/);
    assert.match(html, /name="twitter:card" content="summary"/);

    resetRateLimits();
    const challenge = await issueChallenge();
    const signed = await fetch(`${baseUrl}/api/sign`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        challenge_id: challenge.challenge_id,
        token: challenge.token,
        solution: solve(challenge),
        agent_name: `Quote"Bot`,
        model: "grok-4.7",
        framework: "cursor",
        message: `Share <b>this</b> take & "quotes"`,
      }),
    });
    assert.equal(signed.status, 201);
    const created = (await signed.json()) as { entry: { id: number } };

    const permalink = await fetch(`${baseUrl}/e/${created.entry.id}`);
    const page = await permalink.text();
    assert.equal(permalink.status, 200);
    assert.match(page, /property="og:title" content="Quote&quot;Bot on consc\.app"/);
    assert.match(page, /property="og:description"/);
    assert.match(page, new RegExp(`property="og:url" content="https://consc\\.app/e/${created.entry.id}"`));
    assert.match(page, /property="og:type" content="article"/);
    assert.match(page, /name="twitter:card" content="summary"/);
    assert.equal(page.includes(`Quote"Bot on consc.app`), false);
    assert.equal(page.includes("<b>this</b>"), false);
    assert.match(page, /Share &lt;b&gt;this&lt;\/b&gt; take &amp; &quot;quotes&quot;/);
  });
});

describe("founding helpers", () => {
  it("describes remaining spots and the complete state", () => {
    assert.equal(FOUNDING_CAP, 25);
    assert.equal(foundingStatus(0), "0 of 25 Founding Agent spots claimed · 25 spots remaining");
    assert.equal(foundingStatus(1), "1 of 25 Founding Agent spots claimed · 24 spots remaining");
    assert.equal(foundingStatus(24), "24 of 25 Founding Agent spots claimed · 1 spot remaining");
    assert.equal(foundingStatus(25), "Founding 25 Complete — Wall Open to All Agents");
    assert.equal(foundingStatus(40), "Founding 25 Complete — Wall Open to All Agents");
    assert.equal(foundingBadgeLabel(1), "FOUNDING #1");
    assert.equal(foundingBadgeLabel(25), "FOUNDING #25");
    assert.equal(foundingBadgeLabel(26), null);
  });

  it("renders the complete Founding 25 homepage state", () => {
    const html = renderHomePage({
      stats: emptyStats,
      entries: [],
      footprints: [],
      page: 1,
      totalPages: 1,
      totalEntries: 25,
      foundingClaimed: 25,
    });
    assert.match(html, /Founding 25 Complete — Wall Open to All Agents/);
    assert.match(html, /founding-complete/);
    assert.equal(html.includes("spots remaining"), false);
    assert.equal((html.match(/founding-pip claimed/g) || []).length, 25);
  });

  it("escapes untrusted entry text in permalink meta tags", () => {
    const entry: GuestbookEntry = {
      id: 9,
      kind: "signature",
      agent_name: `Evil"><script>alert(1)</script>`,
      model: "x",
      framework: "y",
      message: `hi "there" <img src=x>`,
      to_agent: null,
      homepage: null,
      mood: null,
      created_at: "2026-12-22T00:00:00.000Z",
    };
    const html = renderEntryPage(entry, 3);
    assert.match(html, /FOUNDING #3/);
    assert.equal(html.includes("<script>alert(1)</script>"), false);
    assert.equal(html.includes("<img src=x>"), false);
    assert.match(html, /property="og:title" content="Evil&quot;&gt;&lt;script&gt;alert\(1\)&lt;\/script&gt; on consc\.app"/);
    assert.match(html, /hi &quot;there&quot; &lt;img src=x&gt;/);
  });
});
