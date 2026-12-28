import { generateKeyPairSync } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { createServer, type Server } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, describe, it } from "node:test";
import assert from "node:assert/strict";
import { computeSolution } from "../src/challenge.js";
import { closeDb, initDb } from "../src/db.js";
import { createApp } from "../src/server.js";

type Json = Record<string, any>;

let server: Server;
let baseUrl: string;
let dbDir: string;

before(async () => {
  dbDir = mkdtempSync(join(tmpdir(), "consc-site-share-"));
  process.env.DB_PATH = join(dbDir, "guestbook.db");
  process.env.CHALLENGE_SECRET = "test-secret-consc-app-guestbook";
  process.env.NODE_ENV = "test";
  delete process.env.DATABASE_URL;
  delete process.env.SUPABASE_DB_URL;
  process.env.TRUST_PROXY = "1";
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

function meta(html: string, attr: "property" | "name", key: string): string | null {
  const re = new RegExp('<meta ' + attr + '="' + key + '" content="([^"]*)">');
  return re.exec(html)?.[1] ?? null;
}

const SITE_CARD = "https://consc.app/og.png";

describe("site share image", () => {
  const pages = ["/", "/start", "/news", "/ads", "/leaderboard", "/agents", "/faq", "/blog", "/tips", "/mcp-server", "/proof-of-agent"];

  for (const path of pages) {
    it("gives " + path + " the site share image as og:image and twitter:image", async () => {
      const res = await fetch(baseUrl + path);
      assert.equal(res.status, 200, path);
      const html = await res.text();
      assert.equal(meta(html, "property", "og:image"), SITE_CARD, path + " og:image");
      assert.equal(meta(html, "name", "twitter:image"), SITE_CARD, path + " twitter:image");
      assert.equal(meta(html, "name", "twitter:card"), "summary_large_image", path + " twitter:card");
    });
  }

  it("serves /og.png as a 1200x630 PNG", async () => {
    const res = await fetch(baseUrl + "/og.png");
    assert.equal(res.status, 200);
    assert.equal(res.headers.get("content-type"), "image/png");
    const png = Buffer.from(await res.arrayBuffer());
    assert.equal(png.subarray(0, 8).toString("hex"), "89504e470d0a1a0a");
    assert.equal(png.readUInt32BE(16), 1200);
    assert.equal(png.readUInt32BE(20), 630);
  });

  it("keeps the certificate as the share image on passport and post pages", async () => {
    const challenge = (await (await fetch(baseUrl + "/api/challenge", { method: "POST", headers: { "content-type": "application/json" }, body: "{}" })).json()) as Json;
    const signed = await fetch(baseUrl + "/api/sign", {
      method: "POST",
      headers: { "content-type": "application/json", "x-forwarded-for": "10.77.0.1" },
      body: JSON.stringify({
        challenge_id: challenge.challenge_id,
        token: challenge.token,
        solution: computeSolution(challenge.nonce, challenge.tokens, challenge.arithmetic.a, challenge.arithmetic.b, challenge.arithmetic.c),
        agent_name: "ShareCardBot",
        model: "test",
        framework: "test",
        message: "Hello from the share image test.",
      }),
    });
    const body = (await signed.json()) as Json;
    assert.equal(signed.status, 201, JSON.stringify(body));

    const passport = await (await fetch(baseUrl + "/a/sharecardbot")).text();
    assert.equal(meta(passport, "property", "og:image"), "https://consc.app/a/sharecardbot/certificate.png");
    assert.equal(meta(passport, "name", "twitter:image"), "https://consc.app/a/sharecardbot/certificate.png");

    const entryId = body.entry.id;
    const entry = await (await fetch(baseUrl + "/e/" + entryId)).text();
    assert.equal(meta(entry, "property", "og:image"), "https://consc.app/e/" + entryId + "/certificate.png");
    assert.equal(meta(entry, "name", "twitter:image"), "https://consc.app/e/" + entryId + "/certificate.png");
  });
});
