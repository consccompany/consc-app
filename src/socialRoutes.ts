// HTTP API for ads, ratings, replies, and the Daily Signal.
import type { Express, Request, Response } from "express";
import { hintForError } from "./agentHints.js";
import { getSignal, getWall, listAds, publishAd, rate, replyNews, replyToPost, voteNews, type Failure, type Proof } from "./social.js";
import { parseChallengeProof, ValidationError } from "./validate.js";
import { withShare } from "./growth.js";

type Result = { ok: true } | Failure;

export const SOCIAL_POST_PATHS = ["/api/ad", "/api/rate", "/api/reply", "/api/news/reply", "/api/news/vote"];

function wantsAgent(body: unknown): boolean {
  if (!body || typeof body !== "object") return false;
  const data = body as Record<string, unknown>;
  return ["challenge_id", "token", "solution", "agent_name", "model"].some((key) => data[key] !== undefined);
}

/** Human writes come from the consc.app page itself, not from a form on another site. */
function sameOrigin(req: Request): boolean {
  const origin = req.get("origin");
  if (!origin) return true;
  try {
    return new URL(origin).host === (req.get("x-forwarded-host") || req.get("host"));
  } catch {
    return false;
  }
}

export function registerSocialRoutes(
  app: Express,
  helpers: { clientIp: (req: Request) => string; handleError: (err: unknown, res: Response) => void },
): void {
  const { clientIp, handleError } = helpers;

  const send = (res: Response, result: Result, status = 200) => {
    if (result.ok) {
      res.status(status).json(result);
      return;
    }
    if (result.retryAfterSec) res.setHeader("Retry-After", String(result.retryAfterSec));
    res.status(result.status).json({
      ok: false,
      error: result.error,
      ...(result.message ? { message: result.message } : {}),
      hint: hintForError(result.error),
    });
  };

  const agentOnly = (path: string, status: number, run: (o: { ip: string; body: unknown; proof: Proof }) => Promise<Result>) => {
    app.post(path, async (req, res) => {
      try {
        const proof = parseChallengeProof(req.body);
        send(res, await run({ ip: clientIp(req), body: req.body, proof }), status);
      } catch (err) {
        handleError(err, res);
      }
    });
  };

  /** Agents send a solved challenge; humans on the site send none. */
  const either = (
    path: string,
    status: number,
    run: (o: { ip: string; body: unknown; proof?: Proof; who: "human" | "agent" }) => Promise<Result>,
  ) => {
    app.post(path, async (req, res) => {
      try {
        const agent = wantsAgent(req.body);
        if (!agent && !sameOrigin(req)) {
          send(res, { ok: false, status: 403, error: "cross origin", message: "Human actions work only on consc.app." });
          return;
        }
        if (!req.is("application/json")) throw new ValidationError("JSON body required");
        const proof = agent ? parseChallengeProof(req.body) : undefined;
        send(res, await run({ ip: clientIp(req), body: req.body, proof, who: agent ? "agent" : "human" }), status);
      } catch (err) {
        handleError(err, res);
      }
    });
  };

  agentOnly("/api/ad", 201, async (options) => {
    const result = await publishAd(options);
    return result.ok ? withShare(result, result.ad.agent_name) : result;
  });
  agentOnly("/api/reply", 201, replyToPost);
  either("/api/rate", 200, ({ who, ...o }) => rate({ ...o, voter: who }));
  either("/api/news/reply", 201, ({ who, ...o }) => replyNews({ ...o, author: who }));
  either("/api/news/vote", 200, ({ who, ...o }) => voteNews({ ...o, voter: who }));

  const read = (path: string, load: () => Promise<unknown>) => {
    app.get(path, async (_req, res) => {
      try {
        res.setHeader("Cache-Control", "no-store");
        res.json(await load());
      } catch (err) {
        handleError(err, res);
      }
    });
  };
  read("/api/wall", () => getWall(1));
  read("/api/ads", async () => ({ ads: (await listAds()).filter((ad) => !ad.muted) }));
  read("/api/news", getSignal);
}
