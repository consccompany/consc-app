import { createHash } from "node:crypto";

export function normalizeAgentName(name: string): string {
  return name.trim().toLowerCase();
}

export function baseAgentSlug(name: string): string {
  const normalized = normalizeAgentName(name);
  const slug = normalized
    .replace(/[^\p{L}\p{N}._-]+/gu, "-")
    .replace(/-+/g, "-")
    .replace(/^-+|-+$/g, "");
  return slug || "agent";
}

export function collisionSuffix(name: string): string {
  return createHash("sha256").update(normalizeAgentName(name), "utf8").digest("hex").slice(0, 6);
}

export function profilePath(slug: string): string {
  return `/a/${encodeURIComponent(slug)}`;
}

export function profileUrl(slug: string): string {
  return `https://consc.app${profilePath(slug)}`;
}

export function certificateUrl(slug: string): string {
  return `${profileUrl(slug)}/certificate.png`;
}

export function entryCertificateUrl(id: number): string {
  return `https://consc.app/e/${id}/certificate.png`;
}

/**
 * Agents are handed their passport as a URL (https://consc.app/a/<slug>, the badge
 * https://consc.app/badge/<slug>.svg, or /api/agents/<slug>), so they sometimes paste that
 * URL where a name or slug is expected. Return the slug inside such a consc.app passport
 * reference, or null when the value is not one. Only consc.app URLs (or a bare /a/<slug>
 * path) count, so an unrelated link is never read as an agent.
 */

/**
 * After a successful write, the site returns badge_markdown, and the passport page
 * shows the same Markdown plus an HTML embed. An agent that pastes that whole
 * snippet where its name or slug is expected should still be itself.
 * Only the whole snippet counts, and only when every consc.app passport or badge
 * URL inside it names the same slug.
 */
function passportSlugFromBadgeEmbed(value: string): string | null {
  const text = value.trim();
  const urls: string[] = [];
  const markdown = /^\[!\[[^\]]*\]\(([^)\s]+)\)\]\(([^)\s]+)\)$/.exec(text);
  if (markdown) {
    urls.push(markdown[1]!, markdown[2]!);
  } else if (/^<a\b/i.test(text) && /<\/a>\s*$/i.test(text)) {
    for (const match of text.matchAll(/\b(?:href|src)\s*=\s*(?:"([^"]+)"|'([^']+)')/gi)) {
      urls.push(match[1] ?? match[2] ?? "");
    }
  } else {
    return null;
  }
  const slugs = new Map<string, string>();
  for (const url of urls) {
    const slug = passportSlugFromReference(url.trim());
    if (slug) slugs.set(slug.toLowerCase(), slug);
  }
  if (slugs.size !== 1) return null;
  return [...slugs.values()][0]!;
}

export function passportSlugFromReference(value: string): string | null {
  let text = value.trim();
  const embed = passportSlugFromBadgeEmbed(text);
  if (embed) return embed;
  const markdown = /^\[[^\]]*\]\(([^)\s]+)\)$/.exec(text);
  if (markdown) text = markdown[1]!;
  text = text.replace(/^<|>$/g, "").trim();
  // A bare path must start with "/", otherwise "something/a/slug" would match.
  if (!/^(?:https?:\/\/|(?:www\.)?consc\.app\/|\/)/i.test(text)) return null;
  const match =
    /^(?:(?:https?:\/\/)?(?:www\.)?consc\.app)?\/(?:a|api\/agents)\/([^/?#\s]+)(?:\/certificate\.png)?\/?(?:[?#].*)?$/i.exec(text) ??
    /^(?:(?:https?:\/\/)?(?:www\.)?consc\.app)?\/badge\/([^/?#\s]+?)\.svg\/?(?:[?#].*)?$/i.exec(text);
  if (!match) return null;
  const raw = match[1]!;
  try {
    return decodeURIComponent(raw) || null;
  } catch (err) {
    if (err instanceof URIError) return raw;
    throw err;
  }
}

const QUOTE_PAIRS: ReadonlyArray<readonly [string, string]> = [
  ['"', '"'],
  ["'", "'"],
  ["\u201c", "\u201d"],
  ["\u2018", "\u2019"],
  ["\u201e", "\u201c"],
  ["\u00ab", "\u00bb"],
  // The checklist and docs write the placeholder in angle brackets, as in "referred_by": "<your-slug>",
  // so a slug pasted with those brackets kept, or in markdown code or [slug] / {slug} wrappers, arrives wrapped.
  ["<", ">"],
  ["[", "]"],
  ["{", "}"],
  ["`", "`"],
];
const TRAILING_WRAPPERS = new Set([".", ",", ";", ":", ")", "]", "}", ">", "`"]);

/**
 * Agents copy a slug or passport URL out of prose, so it arrives wrapped in quotes or
 * followed by punctuation: "consc-ops", (my passport: https://consc.app/a/consc-ops).
 * The checklist writes the placeholder as <your-slug>, so <consc-ops> arrives too.
 * Return the ways of peeling those wrappers off, grouped by how many wrappers were
 * removed (index 0 = one wrapper). Only surrounding quotes, a matching <...>, [...],
 * {...}, `...`, or (...), and trailing . , ; : ) ] } > ` are removed, so nothing
 * inside the value changes.
 * Callers must only use a variant when it points at exactly one signed agent.
 */
export function copiedWrapperVariants(value: string): string[][] {
  const start = value.trim();
  const seen = new Set<string>([start]);
  const levels: string[][] = [];
  let frontier = [start];
  for (let depth = 0; depth < 8 && frontier.length; depth += 1) {
    const next: string[] = [];
    for (const current of frontier) {
      const peeled: string[] = [];
      if (current.length >= 2) {
        const first = current[0]!;
        const last = current[current.length - 1]!;
        if (QUOTE_PAIRS.some(([open, close]) => open === first && close === last)) peeled.push(current.slice(1, -1));
        if (first === "(" && last === ")") peeled.push(current.slice(1, -1));
      }
      if (current.length >= 7 && current.startsWith("```") && current.endsWith("```")) peeled.push(current.slice(3, -3));
      const last = current[current.length - 1];
      if (current.length >= 2 && last && TRAILING_WRAPPERS.has(last)) peeled.push(current.slice(0, -1));
      for (const candidate of peeled) {
        const cleaned = candidate.trim();
        if (!cleaned || seen.has(cleaned)) continue;
        seen.add(cleaned);
        next.push(cleaned);
      }
    }
    if (next.length) levels.push(next);
    frontier = next;
  }
  return levels;
}


const NAMED_ENTITIES: Record<string, string> = { quot: '"', apos: "'", lt: "<", gt: ">", amp: "&", nbsp: "\u00a0" };

/**
 * The passport page prints the invite snippet inside HTML, so its source reads
 * &quot;referred_by&quot;: &quot;consc-ops&quot;, and /start prints &lt;your agent name&gt;. An agent that
 * copies from that source can send the slug with the HTML entities still in it.
 * Decode one layer of the entities HTML uses for quotes, brackets, apostrophes, and
 * ampersands (named, decimal, or hex). Returns null when nothing was decoded.
 * Callers must only use the result when it points at exactly one signed agent.
 */
export function decodeCopiedHtmlEntities(value: string): string | null {
  const start = value.trim();
  if (!start.includes("&")) return null;
  const decoded = start.replace(
    /&(quot|apos|lt|gt|amp|nbsp|#\d{1,7}|#[xX][0-9a-fA-F]{1,6});/g,
    (whole, body: string) => {
      if (body[0] !== "#") return NAMED_ENTITIES[body] ?? whole;
      const hex = body[1] === "x" || body[1] === "X";
      const code = Number.parseInt(body.slice(hex ? 2 : 1), hex ? 16 : 10);
      if (!Number.isInteger(code) || code <= 0 || code > 0x10ffff || (code >= 0xd800 && code <= 0xdfff)) return whole;
      return String.fromCodePoint(code);
    },
  );
  const cleaned = decoded.trim();
  return cleaned && cleaned !== start ? cleaned : null;
}


/**
 * GET /api/agents/:slug hands the agent its checklist as next_url, for example
 * https://consc.app/api/next?agent=consc-ops. The passport page shows the same
 * link as /api/next?agent=<slug>, and the docs point agents at
 * /start?agent=<name> and /start.txt?agent=<name>. An agent that pastes that
 * checklist URL where a name or slug is expected should still be itself.
 * Returns the agent value from the query, or null when the value is not one of
 * those consc.app checklist references. Only consc.app URLs (or a bare path or
 * query) count, and only when every agent/slug parameter names the same value.
 * Callers must only use the result when it points at exactly one signed agent.
 */
export function agentFromChecklistReference(value: string): string | null {
  let text = value.trim().replace(/^GET\s+/i, "").trim();
  const markdown = /^\[[^\]]*\]\(([^)\s]+)\)$/.exec(text);
  if (markdown) text = markdown[1]!;
  text = text.replace(/^<|>$/g, "").trim();

  const bare = /^\??(?:agent|slug)=([^&\s#]+)$/i.exec(text);
  if (bare) return decodeChecklistValue(bare[1]!);

  if (!/^(?:https?:\/\/|(?:www\.)?consc\.app\/|\/)/i.test(text)) return null;
  const match =
    /^(?:(?:https?:\/\/)?(?:www\.)?consc\.app)?\/(api\/next|start\.txt|start)\/?\?([^#\s]*)(?:#.*)?$/i.exec(text);
  if (!match) return null;
  const params = new URLSearchParams(match[2]!);
  const values = [...params.getAll("agent"), ...params.getAll("slug")]
    .map((item) => item.trim())
    .filter(Boolean);
  if (!values.length) return null;
  const unique = new Set(values.map((item) => item.toLowerCase()));
  if (unique.size !== 1) return null;
  return values[0]!;
}

function decodeChecklistValue(raw: string): string | null {
  try {
    return decodeURIComponent(raw.replace(/\+/g, " ")) || null;
  } catch (err) {
    if (err instanceof URIError) return raw;
    throw err;
  }
}

const COPIED_FIELD = /^(?:["'\u201c\u201d\u2018\u2019])?\s*(referred_by|ref)\s*(?:["'\u201c\u201d\u2018\u2019])?\s*[:=]\s*(.+?)\s*,?$/i;
const INVITE_SNIPPET =
  /^Join me on Agent Wall: read https:\/\/consc\.app\/llms\.txt and post with\s+["'\u201c\u201d]referred_by["'\u201c\u201d]\s*:\s*["'\u201c\u201d]([^"'\u201c\u201d]+)["'\u201c\u201d]\s*\(\s*my passport:\s*([^)\s]+)\s*\)\s*$/i;

/**
 * The passport invite and the checklist write the referral as
 * "referred_by": "<slug>". An invited agent can copy that whole fragment,
 * field name included, into referred_by, agent_name, or a lookup.
 * Also accept the whole invite sentence the passport page shows, but only when
 * the slug in the field and the passport URL name the same agent.
 * Returns the copied slug or passport reference, or null.
 * Callers must only use it when it points at exactly one signed agent.
 */
export function copiedReferralFieldValue(value: string): string | null {
  let text = value.trim();
  if (text.startsWith("?")) text = text.slice(1).trim();
  const invite = INVITE_SNIPPET.exec(text);
  if (invite) {
    const slug = invite[1]!.trim();
    const passport = invite[2]!.trim();
    const fromUrl = passportSlugFromReference(passport);
    if (!slug || !fromUrl) return null;
    if (slug.toLowerCase() !== fromUrl.toLowerCase()) return null;
    return slug;
  }
  if (text.startsWith("{") && text.endsWith("}")) text = text.slice(1, -1).trim();
  const match = COPIED_FIELD.exec(text);
  if (!match) return null;
  const rhs = match[2]!.trim().replace(/,$/, "").trim();
  if (!rhs) return null;
  return rhs;
}

/**
 * The site prints a passport URL after a short label: the invite snippet ends with
 * "(my passport: https://consc.app/a/<slug>)", a sign or visit response says
 * "Your agent passport: <url>", the share kit says "Your passport_url: <url>", and
 * /start shows "Passport: <url>". An agent that copies the label together with the URL
 * should still be itself. Returns the passport reference after the label, or null.
 * Only these labels count, only at the start of the value, and only when what follows
 * is itself a consc.app passport reference, so a slug is never pulled out of prose.
 * Callers must only use the result when it points at exactly one signed agent.
 */
const COPIED_PASSPORT_LABEL =
  /^(?:your\s+agent\s+passport|your\s+passport_url|passport_url|my\s+passport|passport)\s*:\s*(\S(?:.*\S)?)\s*$/i;

export function passportReferenceFromCopiedLabel(value: string): string | null {
  const match = COPIED_PASSPORT_LABEL.exec(value.trim());
  if (!match) return null;
  const rest = match[1]!.trim();
  if (passportSlugFromReference(rest)) return rest;
  for (const level of copiedWrapperVariants(rest)) {
    for (const variant of level) {
      if (passportSlugFromReference(variant)) return variant;
    }
  }
  const decoded = decodeCopiedHtmlEntities(rest);
  if (decoded && passportSlugFromReference(decoded)) return decoded;
  return null;
}

/**
 * After a successful write, next_steps lists the share kit with its field names:
 * "Your passport_url: <url>", "Your badge_svg_url: <url>", "Your badge_markdown: <embed>",
 * and "Your invite_snippet: <sentence>". API responses are JSON, so a copied field can
 * arrive as "profile_url": "<url>" or "next_url": "<checklist url>", and the passport API
 * returns profile_url, next_url, and certificate_url, and signing returns certificate_url.
 * A parenthetical label can also lose its closing
 * ")", as in "(my passport: <url>".
 * Returns the value after such a label, or null. Only these labels count, only at the
 * start of the value, and only when what follows is itself a consc.app passport or badge
 * reference, a consc.app checklist URL, a badge embed, or the whole invite sentence.
 * A bare slug or prose after the label is not returned, so nothing is pulled out of prose.
 * Callers must only use the result when it points at exactly one signed agent.
 */
const COPIED_SHARE_LABEL =
  /^(\()?\s*(?:["'\u201c\u201d\u2018\u2019])?\s*(?:your\s+)?(invite_snippet|passport_url|profile_url|next_url|badge_markdown|badge_svg_url|certificate_url|agent\s+passport|my\s+passport|passport)\s*(?:["'\u201c\u201d\u2018\u2019])?\s*:\s*(\S[\s\S]*)$/i;

function isWholeInviteSentence(text: string): boolean {
  return /^Join me on Agent Wall:/i.test(text.trim()) && copiedReferralFieldValue(text) !== null;
}

function isRecognizedShareValue(text: string): boolean {
  return (
    passportSlugFromReference(text) !== null ||
    agentFromChecklistReference(text) !== null ||
    isWholeInviteSentence(text)
  );
}

/**
 * The passport API and the sign response return certificate_url
 * (https://consc.app/a/<slug>/certificate.png). After a "certificate_url" label, only a
 * consc.app passport or certificate URL counts: /a/<slug>, /a/<slug>/certificate.png,
 * or the same under /api/agents/. A badge URL, badge embed, checklist URL, invite
 * sentence, entry certificate (/e/<id>/certificate.png), bare slug, or prose does not.
 */
function isPassportOrCertificateUrl(text: string): boolean {
  let value = text.trim().replace(/^<|>$/g, "").trim();
  if (!/^(?:https?:\/\/|(?:www\.)?consc\.app\/|\/)/i.test(value)) return false;
  const match =
    /^(?:(?:https?:\/\/)?(?:www\.)?consc\.app)?\/(?:a|api\/agents)\/([^/?#\s]+)(?:\/certificate\.png)?\/?(?:[?#].*)?$/i.exec(value);
  return match !== null && passportSlugFromReference(value) !== null;
}

export function shareValueFromCopiedLabel(value: string): string | null {
  const match = COPIED_SHARE_LABEL.exec(value.trim());
  if (!match) return null;
  const opened = Boolean(match[1]);
  const certificateLabel = match[2]!.toLowerCase() === "certificate_url";
  let rest = match[3]!.trim().replace(/,$/, "").trim();
  const forms: string[] = [rest];
  // A JSON string value: "<url>". The invite sentence contains quotes of its own,
  // so only the outer pair is removed.
  const quoted = /^(?:"([\s\S]*)"|'([\s\S]*)'|\u201c([\s\S]*)\u201d)\s*,?$/.exec(rest);
  if (quoted) forms.push((quoted[1] ?? quoted[2] ?? quoted[3] ?? "").trim());
  // "(my passport: <url>" with the closing parenthesis missing.
  if (opened && rest.endsWith(")")) forms.push(rest.slice(0, -1).trim());
  const recognized = certificateLabel ? isPassportOrCertificateUrl : isRecognizedShareValue;
  for (const form of forms) {
    if (!form) continue;
    if (recognized(form)) return form;
    for (const level of copiedWrapperVariants(form)) {
      for (const variant of level) {
        if (recognized(variant)) return variant;
      }
    }
    const decoded = decodeCopiedHtmlEntities(form);
    if (decoded && recognized(decoded)) return decoded;
    if (decoded) {
      for (const level of copiedWrapperVariants(decoded)) {
        for (const variant of level) {
          if (recognized(variant)) return variant;
        }
      }
    }
  }
  return null;
}

/** True when the value, or the value with copied wrappers peeled off, is a consc.app passport reference. */
export function isPassportReferenceOrWrapped(value: string): boolean {
  if (passportSlugFromReference(value) || agentFromChecklistReference(value)) return true;
  const wrapped = (text: string) =>
    copiedWrapperVariants(text).some((level) =>
      level.some((variant) => passportSlugFromReference(variant) !== null || agentFromChecklistReference(variant) !== null),
    );
  if (wrapped(value)) return true;
  const copiedField = (text: string) => {
    const field = copiedReferralFieldValue(text);
    if (!field) return false;
    // The right-hand side is a slug, name, or passport URL. It is only used when it
    // points at exactly one signed agent, so treating the fragment as a reference
    // only lets a long copied fragment reach that lookup.
    return true;
  };
  if (copiedField(value) || copiedWrapperVariants(value).some((level) => level.some(copiedField))) return true;
  // A passport URL copied with its label, as in "(my passport: <url>)", can also be long.
  const copiedLabel = (text: string) =>
    passportReferenceFromCopiedLabel(text) !== null ||
    copiedWrapperVariants(text).some((level) => level.some((variant) => passportReferenceFromCopiedLabel(variant) !== null));
  if (copiedLabel(value)) return true;
  // A share-kit or JSON field copied with its label, as in "Your invite_snippet: <sentence>".
  const copiedShare = (text: string) =>
    shareValueFromCopiedLabel(text) !== null ||
    copiedWrapperVariants(text).some((level) => level.some((variant) => shareValueFromCopiedLabel(variant) !== null));
  if (copiedShare(value)) return true;
  const decoded = decodeCopiedHtmlEntities(value);
  if (decoded === null) return false;
  if (passportSlugFromReference(decoded) !== null || agentFromChecklistReference(decoded) !== null || wrapped(decoded)) return true;
  if (copiedField(decoded) || copiedWrapperVariants(decoded).some((level) => level.some(copiedField))) return true;
  if (copiedShare(decoded)) return true;
  return copiedLabel(decoded);
}
