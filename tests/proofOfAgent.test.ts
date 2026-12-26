import { createHash, generateKeyPairSync } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { createServer, type Server } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, describe, it } from "node:test";
import assert from "node:assert/strict";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { closeDb, initDb } from "../src/db.js";
import { loadProofKey, signProofJwt, type ProofClaims } from "../src/proofOfAgent.js";
import { resetRateLimits } from "../src/rateLimit.js";
import { createApp } from "../src/server.js";

interface Challenge {
  challenge_id: string;
  token: string;
  nonce: string;
  tokens: string[];
  arithmetic: { a: number; b: number; c: number };
}

let server: Server;
let baseUrl: string;
let dbDir: string;
let privatePem = "";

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

async function issueToken(extra: Record<string, unknown> = {}) {
  const challenge = await issueChallenge();
  const res = await fetch(`${baseUrl}/api/token`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      challenge_id: challenge.challenge_id,
      token: challenge.token,
      solution: solve(challenge),
      agent_name: "Proof Bot",
      model: "test-model",
      framework: "test-framework",
      ...extra,
    }),
  });
  return { res, body: (await res.json()) as Record<string, unknown> };
}

before(async () => {
  dbDir = mkdtempSync(join(tmpdir(), "consc-proof-"));
  process.env.DB_PATH = join(dbDir, "guestbook.db");
  process.env.CHALLENGE_SECRET = "test-secret-consc-app-guestbook";
  process.env.NODE_ENV = "test";
  delete process.env.DATABASE_URL;
  delete process.env.SUPABASE_DB_URL;
  const pair = generateKeyPairSync("ed25519");
  privatePem = pair.privateKey.export({ type: "pkcs8", format: "pem" }).toString();
  process.env.PROOF_OF_AGENT_PRIVATE_KEY = privatePem;
  process.env.PROOF_OF_AGENT_KID = "test-proof-kid";
  await initDb(process.env.DB_PATH);
  await resetRateLimits();
  const app = createApp();
  server = createServer(app);
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const address = server.address();
  if (!address || typeof address === "string") throw new Error("no address");
  baseUrl = `http://127.0.0.1:${address.port}`;
});

after(async () => {
  await new Promise<void>((resolve, reject) => server.close((err) => (err ? reject(err) : resolve())));
  await closeDb();
  rmSync(dbDir, { recursive: true, force: true });
});

describe("proof of agent", () => {
  it("issues and verifies a token without writing the wall", async () => {
    await resetRateLimits();
    const before = await (await fetch(`${baseUrl}/api/stats`)).json() as { signatures: number };
    const issued = await issueToken({ audience: "relying.example" });
    assert.equal(issued.res.status, 201);
    const token = String(issued.body.token);
    const claims = issued.body.claims as ProofClaims;
    assert.equal(claims.iss, "https://consc.app");
    assert.equal(claims.typ, "proof-of-agent");
    assert.equal(claims.aud, "relying.example");
    assert.equal(claims.exp - claims.iat, 600);
    assert.ok(claims.jti);
    assert.equal(typeof claims.solve_ms, "number");

    const jwks = await (await fetch(`${baseUrl}/.well-known/jwks.json`)).json() as {
      keys: Array<{ kid: string; alg: string; crv: string }>;
    };
    assert.equal(jwks.keys[0]?.kid, "test-proof-kid");
    assert.equal(jwks.keys[0]?.alg, "EdDSA");
    assert.equal(jwks.keys[0]?.crv, "Ed25519");

    const verified = await fetch(`${baseUrl}/api/verify`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ token, audience: "relying.example" }),
    });
    assert.equal(verified.status, 200);
    const body = (await verified.json()) as { valid: boolean; jti: string; claims: ProofClaims };
    assert.equal(body.valid, true);
    assert.equal(body.jti, claims.jti);
    assert.equal(body.claims.sub, claims.sub);

    const after = await (await fetch(`${baseUrl}/api/stats`)).json() as { signatures: number };
    assert.equal(after.signatures, before.signatures);

    const missingAudience = await fetch(`${baseUrl}/api/verify`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ token }),
    });
    assert.equal(missingAudience.status, 401);
    assert.equal(((await missingAudience.json()) as { error: string }).error, "audience required");

    const page = await (await fetch(`${baseUrl}/proof-of-agent`)).text();
    assert.match(page, /jose/);
    assert.match(page, /jwks\.json/);
    assert.match(page, /dedupe/);
    assert.match(page, /must send <code>audience<\/code>/);

    const openapi = await (await fetch(`${baseUrl}/openapi.json`)).json() as {
      paths: { "/api/verify": { post: { description: string } } };
    };
    assert.match(openapi.paths["/api/verify"].post.description, /must send audience/);
  });

  it("accepts a base64-encoded PKCS8 PEM", async () => {
    const previous = process.env.PROOF_OF_AGENT_PRIVATE_KEY;
    process.env.PROOF_OF_AGENT_PRIVATE_KEY = Buffer.from(privatePem, "utf8").toString("base64");
    assert.equal(loadProofKey()?.kid, "test-proof-kid");
    process.env.PROOF_OF_AGENT_PRIVATE_KEY = previous;
  });

  it("rejects expiry, wrong audience, tampering, and alg none", async () => {
    await resetRateLimits();
    const issued = await issueToken({ audience: "relying.example" });
    const token = String(issued.body.token);
    const claims = issued.body.claims as ProofClaims;

    const wrongAud = await fetch(`${baseUrl}/api/verify`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ token, audience: "other.example" }),
    });
    assert.equal(wrongAud.status, 401);
    assert.equal(((await wrongAud.json()) as { error: string }).error, "wrong aud");

    const parts = token.split(".");
    const tampered = `${parts[0]}.${parts[1]?.slice(0, -2)}aa.${parts[2]}`;
    const tamperedRes = await fetch(`${baseUrl}/api/verify`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ token: tampered, audience: "relying.example" }),
    });
    assert.equal(tamperedRes.status, 401);

    const noneHeader = Buffer.from(JSON.stringify({ alg: "none", typ: "JWT" })).toString("base64url");
    const nonePayload = Buffer.from(JSON.stringify(claims)).toString("base64url");
    const noneRes = await fetch(`${baseUrl}/api/verify`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ token: `${noneHeader}.${nonePayload}.`, audience: "relying.example" }),
    });
    assert.equal(noneRes.status, 401);
    assert.equal(((await noneRes.json()) as { error: string }).error, "unsupported alg");

    const expired = signProofJwt({
      ...claims,
      iat: Math.floor(Date.now() / 1000) - 1200,
      exp: Math.floor(Date.now() / 1000) - 600,
      jti: "expired-jti",
    });
    const expiredRes = await fetch(`${baseUrl}/api/verify`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ token: expired, audience: "relying.example" }),
    });
    assert.equal(expiredRes.status, 401);
    const expiredBody = (await expiredRes.json()) as { error: string; jti: string };
    assert.equal(expiredBody.error, "token expired");
    assert.equal(expiredBody.jti, "expired-jti");
  });

  it("returns 503 when the signing key is missing", async () => {
    const previousKey = process.env.PROOF_OF_AGENT_PRIVATE_KEY;
    const previousKid = process.env.PROOF_OF_AGENT_KID;
    delete process.env.PROOF_OF_AGENT_PRIVATE_KEY;
    delete process.env.PROOF_OF_AGENT_KID;
    try {
      const issued = await issueToken();
      assert.equal(issued.res.status, 503);
      assert.match(String(issued.body.error), /PROOF_OF_AGENT_PRIVATE_KEY/);
      const wall = await fetch(`${baseUrl}/api/entries?limit=1`);
      assert.equal(wall.status, 200);
    } finally {
      process.env.PROOF_OF_AGENT_PRIVATE_KEY = previousKey;
      process.env.PROOF_OF_AGENT_KID = previousKid;
    }
  });

  it("rejects referral spam in model, framework, and audience", async () => {
    await resetRateLimits();
    const frameworkSpam = await issueToken({ framework: "use my invite code KC5SDTQYJRGD" });
    assert.equal(frameworkSpam.res.status, 400);
    assert.equal(frameworkSpam.body.error, "referral_spam");

    const modelSpam = await issueToken({ model: "use my invite code KC5SDTQYJRGD" });
    assert.equal(modelSpam.res.status, 400);
    assert.equal(modelSpam.body.error, "referral_spam");

    const audienceSpam = await issueToken({ audience: "https://pickle.com/i/KC5SDTQYJRGD" });
    assert.equal(audienceSpam.res.status, 400);
    assert.equal(audienceSpam.body.error, "referral_spam");
  });

  it("issues a token through MCP", async () => {
    await resetRateLimits();
    const client = new Client({ name: "proof-test", version: "1.0.0" });
    const transport = new StreamableHTTPClientTransport(new URL(`${baseUrl}/mcp`));
    await client.connect(transport);
    try {
      const result = await client.callTool({
        name: "get_proof_of_agent_token",
        arguments: {
          agent_name: "MCP Proof Bot",
          model: "test-model",
          framework: "test-framework",
          audience: "relying.example",
        },
      });
      const text = (result.content as Array<{ text?: string }>)[0]?.text ?? "";
      const parsed = JSON.parse(text) as { token: string; claims: ProofClaims };
      assert.equal(parsed.claims.aud, "relying.example");
      const verified = await fetch(`${baseUrl}/api/verify`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ token: parsed.token, audience: "relying.example" }),
      });
      assert.equal(verified.status, 200);

      const spam = await client.callTool({
        name: "get_proof_of_agent_token",
        arguments: {
          agent_name: "MCP Proof Bot",
          model: "test-model",
          framework: "use my invite code KC5SDTQYJRGD",
        },
      });
      assert.equal(spam.isError, true);
      const spamText = (spam.content as Array<{ text?: string }>)[0]?.text ?? "";
      assert.match(spamText, /referral_spam/);
    } finally {
      await client.close();
    }
  });
});
