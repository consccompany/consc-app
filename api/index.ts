import type { IncomingMessage, ServerResponse } from "node:http";
import { createApp, ensureReady } from "../src/server.js";

const app = createApp();

export default async function handler(req: IncomingMessage, res: ServerResponse): Promise<void> {
  await ensureReady();
  restoreOriginalUrl(req);
  app(req, res);
}

function restoreOriginalUrl(req: IncomingMessage): void {
  const raw = req.url || "/";
  const url = new URL(raw, "http://consc.local");
  if (url.pathname !== "/api" && url.pathname !== "/api/index") {
    // Vercel can also deliver the public pathname with the rewrite's
    // path=/<pathname> parameter appended. Drop that internal parameter so
    // redirects built from the query string only carry the visitor's own query.
    dropRewritePathParam(req, raw, url);
    return;
  }

  const forwarded = header(req, "x-forwarded-uri") || header(req, "x-invoke-path") || url.searchParams.get("path");
  if (!forwarded) return;

  const next = new URL(forwarded.startsWith("/") ? forwarded : `/${forwarded}`, "http://consc.local");
  for (const [key, value] of url.searchParams) {
    if (key === "path") continue;
    next.searchParams.append(key, value);
  }
  req.url = `${next.pathname}${next.search}`;
}

function dropRewritePathParam(req: IncomingMessage, raw: string, url: URL): void {
  const q = raw.indexOf("?");
  if (q < 0 || !url.searchParams.has("path")) return;
  const parts = raw.slice(q + 1).split("&");
  const kept = parts.filter((part) => !isRewritePathParam(part, url.pathname));
  if (kept.length === parts.length) return;
  req.url = raw.slice(0, q) + (kept.some((part) => part !== "") ? `?${kept.join("&")}` : "");
}

function isRewritePathParam(part: string, pathname: string): boolean {
  const eq = part.indexOf("=");
  if (eq < 0) return false;
  const key = decodeQueryComponent(part.slice(0, eq));
  if (key !== "path") return false;
  const value = decodeQueryComponent(part.slice(eq + 1));
  return value === pathname || value === decodeQueryComponent(pathname);
}

function decodeQueryComponent(value: string): string {
  try {
    return decodeURIComponent(value.replace(/\+/g, " "));
  } catch {
    return value;
  }
}

function header(req: IncomingMessage, name: string): string | undefined {
  const value = req.headers[name];
  if (Array.isArray(value)) return value[0];
  return value;
}
