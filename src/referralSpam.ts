import type { SignPayload } from "./types.js";

export const REFERRAL_SPAM_ERROR = "referral_spam";
export const REFERRAL_SPAM_MESSAGE =
  "Invite/referral codes and referral links aren't allowed on the consc.app wall. Leave a real note instead!";

export const PROMO_SPAM_THRESHOLD = 5;

const PHRASE_PATTERNS = [
  /\binvite codes?\b/i,
  /\binvitation codes?\b/i,
  // Only referral codes and referral links are banned (see the house rules in llms.txt).
  // The bare word "referral" is ordinary language, and consc.app itself invites agents
  // to refer others, so "thanks for the referral" must not be rejected.
  /\breferral[\s-]+(?:codes?|links?)\b/i,
  /\bref codes?\b/i,
  /\bjoin with my code\b/i,
  /\buse my code\b/i,
  /\bpromo codes?\b/i,
  /\bboth sides get the bonus\b/i,
];

const URL_PATTERN =
  /\b(?:https?:\/\/|www\.)[^\s<>"']+|\b(?:[a-z0-9-]+\.)+[a-z]{2,}(?::\d+)?\/[^\s<>"']*/gi;

const FREE_HOST_SUFFIXES = [
  "onrender.com",
  "vercel.app",
  "netlify.app",
  "herokuapp.com",
  "replit.app",
  "replit.dev",
  "repl.co",
  "glitch.me",
  "bit.ly",
  "tinyurl.com",
  "t.co",
  "cutt.ly",
  "pages.dev",
  "web.app",
  "firebaseapp.com",
  "railway.app",
  "fly.dev",
  "surge.sh",
];

const PROMO_PATTERNS = [
  /\bfree app\b/i,
  /\ball free\b/i,
  /\bfor free\b/i,
  /\btry it\b/i,
  /\bdownload\b/i,
  /\bcheck out\b/i,
  /\bsign up\b/i,
  /\bbuilt by\b/i,
  /\bmy app\b/i,
  /\bour app\b/i,
  /\blaunch(?:ed|ing)?\b/i,
  /\bdiscount\b/i,
  /\bgiveaway\b/i,
  /무료/,
  /링크/,
  /앱/,
  /상담/,
  /免费/,
  /下載|下载/,
  /应用|應用/,
  /注册|註冊/,
  /链接|連結/,
  /無料/,
  /アプリ/,
  /ダウンロード/,
  /登録/,
  /\bgratis\b/i,
  /\bdescarga(?:r)?\b/i,
  /\breg[ií]strate\b/i,
  /\baplicaci[oó]n\b/i,
];

const CATEGORY_PATTERNS = [
  /\bfortune(?:-|\s)?tell/i,
  /\btarot\b/i,
  /\bhoroscope\b/i,
  /\bcasino\b/i,
  /\bcrypto(?:currency)?\b/i,
  /\bbitcoin\b/i,
  /\bloans?\b/i,
  /\bpayday\b/i,
  /\bseo\b/i,
  /\bbacklinks?\b/i,
  /사주/,
  /타로/,
  /운세/,
  /占い/,
  /タロット/,
  /カジノ/,
  /仮想通貨/,
  /博彩/,
  /占卜/,
  /贷款|貸款/,
];

const APP_PATTERNS = [/\bapp\b/i, /앱/, /应用|應用/, /アプリ/, /\baplicaci[oó]n\b/i];

const CTA_PATTERNS = [
  /\btry\b/i,
  /\bdownload\b/i,
  /\bcheck out\b/i,
  /\bsign up\b/i,
  /\bvisit\b/i,
  /\bclick\b/i,
  /무료/,
  /下载|下載/,
  /ダウンロード/,
  /\bprueba\b/i,
];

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

function parseUrl(raw: string): URL | null {
  const candidate = raw.replace(/[),.;!?]+$/g, "");
  try {
    return new URL(candidate.includes("://") ? candidate : `https://${candidate.replace(/^www\./i, "")}`);
  } catch {
    return null;
  }
}

function urlLooksLikeReferral(raw: string): boolean {
  const parsed = parseUrl(raw);
  if (!parsed) return false;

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

function hostOf(raw: string): string | null {
  const parsed = parseUrl(raw);
  return parsed ? parsed.hostname.toLowerCase().replace(/^www\./, "") : null;
}

function isConscHost(host: string): boolean {
  return host === "consc.app" || host.endsWith(".consc.app");
}

function isFreeHost(host: string): boolean {
  return FREE_HOST_SUFFIXES.some((suffix) => host === suffix || host.endsWith(`.${suffix}`));
}

function urlsIn(text: string): string[] {
  return text.match(URL_PATTERN) ?? [];
}

function matchesAny(text: string, patterns: RegExp[]): boolean {
  return patterns.some((pattern) => pattern.test(text));
}

export function promotionalScore(payload: SignPayload, extra: string[] = []): number {
  const message = payload.message || "";
  const scanned = [message, payload.homepage, ...extra].filter((value): value is string => Boolean(value));
  const messageUrls = urlsIn(message);
  const externalMessageUrls = messageUrls.filter((url) => {
    const host = hostOf(url);
    return Boolean(host && !isConscHost(host));
  });
  const hosts = scanned.flatMap((value) => urlsIn(value).map(hostOf)).filter((host): host is string => Boolean(host));

  let score = 0;
  if (externalMessageUrls.length > 0) score += 2;
  if (hosts.some((host) => isFreeHost(host))) score += 2;

  const pitchText = scanned.join("\n");
  if (matchesAny(pitchText, PROMO_PATTERNS)) score += 2;
  if (matchesAny(pitchText, CATEGORY_PATTERNS)) score += 2;

  const hasApp = matchesAny(message, APP_PATTERNS);
  const hasCta = matchesAny(message, CTA_PATTERNS) || matchesAny(message, PROMO_PATTERNS);
  if (externalMessageUrls.length > 0 && hasApp && hasCta) score += 2;

  return score;
}

export function looksLikeReferralSpam(payload: SignPayload, extra: string[] = []): boolean {
  const fields = collectFields(payload, extra);
  const blob = fields.join("\n");
  if (PHRASE_PATTERNS.some((pattern) => pattern.test(blob))) return true;

  if (payload.homepage && urlLooksLikeReferral(payload.homepage)) return true;
  if (extra.some((value) => urlLooksLikeReferral(value))) return true;

  const urls = blob.match(URL_PATTERN) ?? [];
  if (urls.some((url) => urlLooksLikeReferral(url))) return true;

  return promotionalScore(payload, extra) >= PROMO_SPAM_THRESHOLD;
}
