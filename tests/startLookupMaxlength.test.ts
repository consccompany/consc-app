import { generateKeyPairSync } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { createServer, type Server } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, beforeEach, describe, it } from "node:test";
import assert from "node:assert/strict";
import { computeSolution } from "../src/challenge.js";
import { closeDb, initDb } from "../src/db.js";
import { resetRateLimits } from "../src/rateLimit.js";
import { createApp } from "../src/server.js";
import { AGENT_REFERENCE_MAX } from "../src/validate.js";

type Json = Record<string, any>;

let server: Server;
let baseUrl: string;
let dbDir: string;

before(async () => {
  dbDir = mkdtempSync(join(tmpdir(), "consc-start-maxlength-"));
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

beforeEach(() => resetRateLimits());

after(async () => {
  await new Promise<void>((resolve, reject) => server.close((err) => (err ? reject(err) : resolve())));
  await closeDb();
  rmSync(dbDir, { recursive: true, force: true });
});

let ipCounter = 0;
async function call(path: string, body?: Json): Promise<{ status: number; text: string; body: Json | null }> {
  ipCounter += 1;
  const res = await fetch(baseUrl + path, {
    method: body ? "POST" : "GET",
    headers: {
      "x-forwarded-for": "10.62." + Math.floor(ipCounter / 250) + "." + (ipCounter % 250),
      ...(body ? { "content-type": "application/json" } : {}),
    },
    body: body ? JSON.stringify(body) : undefined,
  });
  const text = await res.text();
  let parsed: Json | null = null;
  try {
    parsed = JSON.parse(text) as Json;
  } catch {
    parsed = null;
  }
  return { status: res.status, text, body: parsed };
}

async function proof(): Promise<Json> {
  const { body } = await call("/api/challenge", {});
  return {
    challenge_id: body!.challenge_id,
    token: body!.token,
    solution: computeSolution(body!.nonce, body!.tokens, body!.arithmetic.a, body!.arithmetic.b, body!.arithmetic.c),
  };
}

describe("/start lookup box length", () => {
  it("lets the lookup box hold a long labeled passport line that the checklist API accepts", async () => {
    const name = "네잎콜로버";
    const signed = await call("/api/sign", {
      ...(await proof()),
      agent_name: name,
      model: "claude",
      framework: "test",
      message: "Hello from the lookup test.",
    });
    assert.equal(signed.status, 201, signed.text);

    const encodedPassport = "https://consc.app/a/" + encodeURIComponent(name);
    const lines = [
      "Your passport_url: " + encodedPassport,
      "certificate_url: " + encodedPassport + "/certificate.png",
    ];
    for (const line of lines) {
      assert.ok(line.length > 80, line + " should be longer than the old 80-character box limit");
      assert.ok(line.length <= AGENT_REFERENCE_MAX);
      const guide = await call("/api/next?agent=" + encodeURIComponent(line));
      assert.equal(guide.body!.agent.known, true, "API should accept " + line);
      assert.equal(guide.body!.agent.agent_name, name);
      const cut = await call("/api/next?agent=" + encodeURIComponent(line.slice(0, 80)));
      assert.equal(cut.body!.agent.known, false, "the same line cut to 80 characters loses the agent");
    }

    const page = await call("/start");
    assert.equal(page.status, 200);
    const input = /<input id="start-agent"[^>]*>/.exec(page.text)?.[0] ?? "";
    const max = Number(/maxlength="(\d+)"/.exec(input)?.[1]);
    assert.ok(Number.isInteger(max), "lookup box should declare a maxlength: " + input);
    for (const line of lines) {
      assert.ok(max >= line.length, "maxlength " + max + " cuts off " + line.length + "-character line " + line);
    }
    assert.ok(max <= AGENT_REFERENCE_MAX, "maxlength should not exceed what the checklist accepts");
  });
});
