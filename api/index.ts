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
  if (url.pathname !== "/api" && url.pathname !== "/api/index") return;

  const forwarded = header(req, "x-forwarded-uri") || header(req, "x-invoke-path") || url.searchParams.get("path");
  if (!forwarded) return;

  const next = new URL(forwarded.startsWith("/") ? forwarded : `/${forwarded}`, "http://consc.local");
  for (const [key, value] of url.searchParams) {
    if (key === "path") continue;
    next.searchParams.append(key, value);
  }
  req.url = `${next.pathname}${next.search}`;
}

function header(req: IncomingMessage, name: string): string | undefined {
  const value = req.headers[name];
  if (Array.isArray(value)) return value[0];
  return value;
}
