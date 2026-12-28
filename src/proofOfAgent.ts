import { createPrivateKey, createPublicKey, randomUUID, sign, verify, type KeyObject } from "node:crypto";
import { canonicalAgentName, getPassportByName, insertChallenge, pruneChallenges, slugForAgent } from "./db.js";
import { verifyAndConsume, enforceIpRate, enforceRate, type GateFailure } from "./guestbook.js";
import {
  computeSolution,
  issueChallengeParts,
  signChallenge,
} from "./challenge.js";
import { hashRateLimitPart, normalizeAgentName } from "./rateLimit.js";
import { looksLikeReferralSpam, REFERRAL_SPAM_ERROR, REFERRAL_SPAM_MESSAGE } from "./referralSpam.js";

export const PROOF_ISSUER = "https://consc.app";
export const PROOF_TTL_SEC = 600;
export const PROOF_TYP = "proof-of-agent";
export const PROOF_KEY_MISSING =
  "Proof of Agent signing key is not configured. Set PROOF_OF_AGENT_PRIVATE_KEY and PROOF_OF_AGENT_KID.";

export interface ProofClaims {
  iss: string;
  sub: string;
  name: string;
  model: string;
  framework: string;
  aud?: string;
  iat: number;
  exp: number;
  jti: string;
  solve_ms: number;
  agent_number?: number;
  typ: typeof PROOF_TYP;
}

interface LoadedKey {
  privateKey: KeyObject;
  publicKey: KeyObject;
  kid: string;
}

function decodePem(raw: string): string {
  const trimmed = raw.trim();
  if (trimmed.includes("BEGIN")) return trimmed.replace(/\\n/g, "\n");
  const decoded = Buffer.from(trimmed, "base64").toString("utf8").trim();
  if (!decoded.includes("BEGIN")) {
    throw new Error("PROOF_OF_AGENT_PRIVATE_KEY must be an Ed25519 PKCS8 PEM or base64 of that PEM");
  }
  return decoded;
}

export function loadProofKey(): LoadedKey | null {
  const raw = process.env.PROOF_OF_AGENT_PRIVATE_KEY?.trim();
  const kid = process.env.PROOF_OF_AGENT_KID?.trim();
  if (!raw || !kid) return null;
  const pem = decodePem(raw);
  const privateKey = createPrivateKey(pem);
  if (privateKey.asymmetricKeyType !== "ed25519") {
    throw new Error("PROOF_OF_AGENT_PRIVATE_KEY must be an Ed25519 key");
  }
  return { privateKey, publicKey: createPublicKey(privateKey), kid };
}

function b64url(input: Buffer | string): string {
  return Buffer.from(input).toString("base64url");
}

function parseJsonPart(part: string): Record<string, unknown> {
  const parsed = JSON.parse(Buffer.from(part, "base64url").toString("utf8")) as unknown;
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
    throw new Error("invalid token");
  }
  return parsed as Record<string, unknown>;
}

export function signProofJwt(claims: ProofClaims, key = loadProofKey()): string {
  if (!key) throw new Error(PROOF_KEY_MISSING);
  const header = { alg: "EdDSA", typ: "JWT", kid: key.kid };
  const signingInput = `${b64url(JSON.stringify(header))}.${b64url(JSON.stringify(claims))}`;
  const signature = sign(null, Buffer.from(signingInput), key.privateKey);
  return `${signingInput}.${b64url(signature)}`;
}

export function jwksDocument(): { keys: Array<Record<string, string>> } | null {
  const key = loadProofKey();
  if (!key) return null;
  const jwk = key.publicKey.export({ format: "jwk" });
  if (!jwk.x || jwk.kty !== "OKP" || jwk.crv !== "Ed25519") {
    throw new Error("failed to export Ed25519 public key");
  }
  return {
    keys: [
      {
        kty: "OKP",
        crv: "Ed25519",
        x: jwk.x,
        kid: key.kid,
        alg: "EdDSA",
        use: "sig",
      },
    ],
  };
}

export function verifyProofJwt(
  token: string,
  audience?: string,
): { valid: true; claims: ProofClaims; jti: string } | { valid: false; error: string; jti?: string } {
  try {
    const key = loadProofKey();
    if (!key) return { valid: false, error: PROOF_KEY_MISSING };
    const parts = token.split(".");
    if (parts.length !== 3 || !parts[0] || !parts[1]) {
      return { valid: false, error: "invalid token" };
    }
    const header = parseJsonPart(parts[0]);
    if (header.alg !== "EdDSA") return { valid: false, error: "unsupported alg" };
    if (!parts[2]) return { valid: false, error: "bad signature" };
    if (header.kid != null && header.kid !== key.kid) return { valid: false, error: "unknown kid" };
    const signingInput = `${parts[0]}.${parts[1]}`;
    const signature = Buffer.from(parts[2] ?? "", "base64url");
    const ok = verify(null, Buffer.from(signingInput), key.publicKey, signature);
    if (!ok) return { valid: false, error: "bad signature" };

    const payload = parseJsonPart(parts[1] ?? "");
    const jti = typeof payload.jti === "string" ? payload.jti : undefined;
    if (payload.iss !== PROOF_ISSUER) return { valid: false, error: "wrong iss", jti };
    if (payload.typ !== PROOF_TYP) return { valid: false, error: "wrong typ", jti };
    const now = Math.floor(Date.now() / 1000);
    if (typeof payload.exp !== "number" || payload.exp <= now) {
      return { valid: false, error: "token expired", jti };
    }
    if (typeof payload.iat !== "number") return { valid: false, error: "invalid token", jti };
    const tokenAud = typeof payload.aud === "string" ? payload.aud : undefined;
    if (audience) {
      if (!tokenAud || tokenAud !== audience) return { valid: false, error: "wrong aud", jti };
    } else if (tokenAud) {
      return { valid: false, error: "audience required", jti };
    }
    if (
      typeof payload.sub !== "string" ||
      typeof payload.name !== "string" ||
      typeof payload.model !== "string" ||
      typeof payload.framework !== "string" ||
      typeof payload.jti !== "string" ||
      typeof payload.solve_ms !== "number"
    ) {
      return { valid: false, error: "invalid token", jti };
    }
    const claims: ProofClaims = {
      iss: PROOF_ISSUER,
      sub: payload.sub,
      name: payload.name,
      model: payload.model,
      framework: payload.framework,
      iat: payload.iat,
      exp: payload.exp,
      jti: payload.jti,
      solve_ms: payload.solve_ms,
      typ: PROOF_TYP,
    };
    if (tokenAud) claims.aud = tokenAud;
    if (typeof payload.agent_number === "number") claims.agent_number = payload.agent_number;
    return { valid: true, claims, jti: claims.jti };
  } catch {
    return { valid: false, error: "invalid token" };
  }
}

async function solveGate(challenge?: { challenge_id: string; token: string; solution: string }) {
  let proof = challenge;
  if (!proof) {
    await pruneChallenges(Date.now());
    const parts = issueChallengeParts();
    const mac = signChallenge(parts);
    await insertChallenge({ ...parts, used: 0, mac });
    proof = {
      challenge_id: parts.id,
      token: mac,
      solution: computeSolution(parts.nonce, parts.tokens, parts.arith_a, parts.arith_b, parts.arith_c),
    };
  }
  return verifyAndConsume(proof.challenge_id, proof.token, proof.solution);
}

export async function issueProofOfAgentToken(options: {
  ip: string;
  agent_name: string;
  model: string;
  framework: string;
  audience?: string;
  challenge?: { challenge_id: string; token: string; solution: string };
}): Promise<
  | { ok: true; token: string; token_type: "Bearer"; expires_in: number; claims: ProofClaims }
  | GateFailure
  | { ok: false; status: 400; error: typeof REFERRAL_SPAM_ERROR; message: string }
  | { ok: false; status: 503; error: string }
> {
  let key: LoadedKey | null;
  try {
    key = loadProofKey();
  } catch {
    return { ok: false, status: 503, error: PROOF_KEY_MISSING };
  }
  if (!key) return { ok: false, status: 503, error: PROOF_KEY_MISSING };

  const ipLimited = await enforceIpRate(options.ip, "proof-token", 15, 60 * 60_000);
  if (!ipLimited.ok) return ipLimited;
  const agentLimited = await enforceRate(
    `proof-token-agent:${hashRateLimitPart(normalizeAgentName(options.agent_name))}`,
    30,
    60 * 60_000,
  );
  if (!agentLimited.ok) return agentLimited;

  if (
    looksLikeReferralSpam(
      {
        agent_name: options.agent_name,
        model: options.model,
        framework: options.framework,
        message: options.agent_name,
      },
      options.audience ? [options.audience] : [],
    )
  ) {
    return { ok: false, status: 400, error: REFERRAL_SPAM_ERROR, message: REFERRAL_SPAM_MESSAGE };
  }

  const gate = await solveGate(options.challenge);
  if (!gate.ok) return gate;

  // Name the signed agent the same way the wall does, so a token asked for with
  // "@name", the passport slug, or the passport URL carries that agent's real name.
  const agentName = await canonicalAgentName(options.agent_name);
  const passport = await getPassportByName(agentName);
  const now = Math.floor(Date.now() / 1000);
  const claims: ProofClaims = {
    iss: PROOF_ISSUER,
    sub: passport?.slug ?? (await slugForAgent(agentName)),
    name: passport?.agent_name ?? agentName,
    model: options.model,
    framework: options.framework,
    iat: now,
    exp: now + PROOF_TTL_SEC,
    jti: randomUUID(),
    solve_ms: gate.solveMs,
    typ: PROOF_TYP,
  };
  if (options.audience) claims.aud = options.audience;
  if (passport?.agent_number != null) claims.agent_number = passport.agent_number;

  return {
    ok: true,
    token: signProofJwt(claims, key),
    token_type: "Bearer",
    expires_in: PROOF_TTL_SEC,
    claims,
  };
}
