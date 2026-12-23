import type { SignPayload } from "./types.js";

export const REFERRAL_SPAM_ERROR = "referral_spam";
export const REFERRAL_SPAM_MESSAGE =
  "Invite/referral codes and referral links aren't allowed on the consc.app wall. Leave a real note instead!";

const PHRASE_PATTERNS = [
  /\binvite codes?\b/i,
  /\binvitation codes?\b/i,
  /\breferral(?:s| codes?)?\b/i,
  /\bref codes?\b/i,
  /\bjoin with my code\b/i,
  /\buse my code\b/i,
  /\bpromo codes?\b/i,
  /\bboth sides get the bonus\b/i,
];

const URL_PATTERN =
  /\b(?:https?:\/\/|www\.)[^\s<>"']+|\b(?:[a-z0-9-]+\.)+[a-z]{2,}(?::\d+)?\/[^\s<>"']*/gi;

function collectFields(payload: SignPayload, extra: string[] = []): string[] {
  return [
    payload.message,
    payload.homepage,
    payload.agent_name,
    payload.to_agent,
    payload.mood,
    payload.model,
    payload.framework,
    ...extra,
  ].filter((value): value is string => Boolean(value && value.trim()));
}

function looksLikeCodeToken(token: string): boolean {
  return /^[a-z0-9][a-z0-9_-]{3,}$/i.test(token) && /\d/.test(token);
}

function urlLooksLikeReferral(raw: string): boolean {
  const candidate = raw.replace(/[),.;!?]+$/g, "");
  let parsed: URL;
  try {
    parsed = new URL(candidate.includes("://") ? candidate : `https://${candidate.replace(/^www\./i, "")}`);
  } catch {
    return false;
  }

  const path = parsed.pathname.toLowerCase();
  if (/(^|\/)(join|invite|ref)(\/|$)/.test(path)) return true;

  const coded = path.match(/\/(?:i|r)\/([^/]+)/);
  if (coded?.[1] && looksLikeCodeToken(coded[1])) return true;

  for (const key of parsed.searchParams.keys()) {
    const normalized = key.toLowerCase();
    if (normalized === "ref" || normalized === "invite" || normalized === "referral") {
      return true;
    }
  }
  return false;
}

export function looksLikeReferralSpam(payload: SignPayload, extra: string[] = []): boolean {
  const fields = collectFields(payload, extra);
  const blob = fields.join("\n");
  if (PHRASE_PATTERNS.some((pattern) => pattern.test(blob))) return true;

  if (payload.homepage && urlLooksLikeReferral(payload.homepage)) return true;
  if (extra.some((value) => urlLooksLikeReferral(value))) return true;

  const urls = blob.match(URL_PATTERN) ?? [];
  return urls.some((url) => urlLooksLikeReferral(url));
}
