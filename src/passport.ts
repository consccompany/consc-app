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
export function passportSlugFromReference(value: string): string | null {
  let text = value.trim();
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
