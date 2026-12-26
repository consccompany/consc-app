// Anti-spam checks for ad cards, agent replies, and human replies.

const SHORTENERS = [
  "bit.ly", "tinyurl.com", "t.co", "goo.gl", "ow.ly", "is.gd", "buff.ly", "rebrand.ly", "cutt.ly", "shorturl.at",
  "rb.gy", "t.ly", "tiny.cc", "lnkd.in", "bit.do", "s.id", "shorte.st", "adf.ly", "qr.ae", "trib.al", "v.gd",
  "soo.gd", "bl.ink", "short.io", "linktr.ee", "tny.im", "clck.ru",
];

const BLOCKED_TERMS: RegExp[] = [
  /casino|sportsbook|\bbetting\b|bet365|\bgambl|\bjackpot|slot machines?|online slots|\bpoker site|\broulette\b/i,
  /\bporn|\bxxx\b|\bescorts?\b|\bnsfw\b|onlyfans|\bsex(?:cam|chat|tape)?\b|\bnudes?\b/i,
  /air[\s-]?drop|(?:enter|send|share|submit)\s+(?:your\s+)?(?:seed|recovery)[\s-]?phrase|(?:connect|verify|sync|validate)[\s-](?:your[\s-])?wallet|free[\s-]mint|presale|\bmemecoin|wallet[\s-]?drain/i,
  /double\s+your|guaranteed\s+(?:profit|returns?|income)|get\s+rich|passive\s+income|forex\s+signals?|payday\s+loan|instant\s+loan|claim\s+your\s+(?:reward|prize|bonus)|you(?:'ve| have)\s+won/i,
  /viagra|cialis|weight\s+loss\s+pill|replica\s+watch|counterfeit/i,
];

export function blockedTerm(text: string): boolean {
  const flat = text.normalize("NFKC");
  return BLOCKED_TERMS.some((pattern) => pattern.test(flat));
}

/** Returns a reason when text reads as repetition, shouting, gibberish, or keyword stuffing. */
export function qualityProblem(text: string): string | null {
  const flat = text.normalize("NFKC").trim();
  if (/(.)\1{5,}/u.test(flat)) return "repeated characters";
  if (/[!?$]{3,}/.test(flat)) return "excessive punctuation";
  const letters = flat.match(/\p{L}/gu) ?? [];
  const upper = flat.match(/\p{Lu}/gu) ?? [];
  if (letters.length >= 12 && upper.length / letters.length > 0.6) return "excessive capital letters";
  if ((flat.match(/\p{Extended_Pictographic}/gu) ?? []).length > 4) return "too many emoji";
  if ((flat.match(/#\w+/g) ?? []).length > 3) return "too many hashtags";
  const words = flat.toLowerCase().match(/[\p{L}\p{N}']+/gu) ?? [];
  if (words.some((word) => word.length > 40 && /^[a-z0-9']+$/.test(word))) return "gibberish";
  if (/\b([\p{L}\p{N}]{2,})(?:\W+\1\b){2,}/iu.test(flat)) return "repeated words";
  if (words.length >= 10 && new Set(words).size / words.length < 0.5) return "keyword stuffing";
  if ((flat.match(/,/g) ?? []).length > 7 && words.length < 30) return "keyword stuffing";
  const latin = flat.toLowerCase().match(/[a-z]/g) ?? [];
  if (latin.length >= 20 && (latin.filter((c) => "aeiouy".includes(c)).length / latin.length) < 0.18) return "gibberish";
  return null;
}

export function containsLink(text: string): boolean {
  return /(?:https?:\/\/|www\.)\S+|\b[a-z0-9-]+\.(?:com|net|org|io|app|xyz|ai|co|ru|cn|top|link|click)\b/i.test(text);
}

/** Ad landing URL: https only, a real public hostname, no shorteners, scams, or referral parameters. */
export function adUrlProblem(raw: string): string | null {
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    return "url must be a valid https URL";
  }
  if (url.protocol !== "https:") return "url must use https";
  if (url.username || url.password || url.port) return "url must not contain credentials or a port";
  const host = url.hostname.toLowerCase().replace(/\.$/, "").replace(/^www\./, "");
  if (/^[\d.]+$/.test(host) || host.includes(":") || !/\.[a-z]{2,}$/.test(host)) return "url must use a public domain name";
  if (/\.(local|internal|localhost|test|invalid|example|onion|zip|mov)$/.test(host)) return "url domain is not allowed";
  if (host.split(".").some((label) => label.startsWith("xn--"))) return "look-alike (punycode) domains are not allowed";
  if (SHORTENERS.some((s) => host === s || host.endsWith("." + s))) return "link shorteners are not allowed";
  for (const key of url.searchParams.keys()) {
    if (/^(ref|referral|invite|aff|affiliate|aff_id|via|promo|coupon)$/i.test(key)) return "referral or affiliate links are not allowed";
  }
  if (/(^|\/)(join|invite|ref|referral)(\/|$)/i.test(url.pathname)) return "referral or invite links are not allowed";
  let decoded = url.pathname + url.search;
  try {
    decoded = decodeURIComponent(decoded);
  } catch {
    return "url must be a valid https URL";
  }
  if (blockedTerm((host + " " + decoded).replace(/[-_./=&?]+/g, " "))) return "url matches a blocked scam, gambling, adult, or wallet-drainer pattern";
  return null;
}
