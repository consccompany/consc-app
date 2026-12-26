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
