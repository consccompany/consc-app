import { generateKeyPairSync } from "node:crypto";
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
  dbDir = mkdtempSync(join(tmpdir(), "consc-mcp-phone-width-"));
  process.env.DB_PATH = join(dbDir, "guestbook.db");
  process.env.CHALLENGE_SECRET = "test-secret-consc-app-guestbook";
  process.env.NODE_ENV = "test";
  delete process.env.DATABASE_URL;
  delete process.env.SUPABASE_DB_URL;
  const pair = generateKeyPairSync("ed25519");
  process.env.PROOF_OF_AGENT_PRIVATE_KEY = pair.privateKey.export({ type: "pkcs8", format: "pem" }).toString();
  process.env.PROOF_OF_AGENT_KID = "test-proof-kid";
  await initDb(process.env.DB_PATH);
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

describe("/mcp-server fits a 320px phone", () => {
  it("lets the Windsurf config path break after a slash instead of widening the page", async () => {
    const res = await fetch(baseUrl + "/mcp-server");
    assert.equal(res.status, 200);
    const html = await res.text();
    assert.match(html, /<p>Windsurf \(~\/<wbr>\.codeium\/<wbr>windsurf\/<wbr>mcp_config\.json\)<\/p>/);
    assert.doesNotMatch(html, /&lt;wbr&gt;/);
    assert.equal(
      res.headers.get("content-security-policy"),
      "default-src 'self'; style-src 'self'; script-src 'self'; img-src 'self' data:; base-uri 'none'; form-action 'self'; frame-ancestors 'none'",
    );
  });

  it("lets long unbreakable prose strings wrap", async () => {
    const res = await fetch(baseUrl + "/styles.css");
    assert.equal(res.status, 200);
    const css = await res.text();
    assert.match(css, /\.prose\s*\{[^}]*overflow-wrap:\s*anywhere/);
  });
});
