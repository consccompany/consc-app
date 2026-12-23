export const INDEXNOW_KEY = "2dfad514b77dccd9adf42c52ce786565";
export const INDEXNOW_HOST = "consc.app";
export const INDEXNOW_KEY_LOCATION = `https://${INDEXNOW_HOST}/${INDEXNOW_KEY}.txt`;
export const INDEXNOW_ENDPOINT = "https://api.indexnow.org/indexnow";

const MIN_INTERVAL_MS = 60_000;

let lastPingMs = 0;
let pending = new Set<string>();
let timer: ReturnType<typeof setTimeout> | null = null;

export function indexNowEnabled(): boolean {
  return process.env.NODE_ENV !== "test" && process.env.INDEXNOW_DISABLED !== "1";
}

export function pingIndexNow(url: string): void {
  if (!indexNowEnabled()) return;
  pending.add(url);
  const wait = Math.max(0, MIN_INTERVAL_MS - (Date.now() - lastPingMs));
  if (timer) return;
  timer = setTimeout(() => {
    timer = null;
    void flushIndexNow();
  }, wait);
  timer.unref?.();
}

async function flushIndexNow(): Promise<void> {
  const urlList = [...pending];
  pending = new Set();
  if (urlList.length === 0) return;
  lastPingMs = Date.now();
  try {
    await submitIndexNow(urlList);
  } catch {
    // Search pings must never block or fail a write.
  }
}

export async function submitIndexNow(urlList: string[]): Promise<Response> {
  return fetch(INDEXNOW_ENDPOINT, {
    method: "POST",
    headers: { "content-type": "application/json; charset=utf-8" },
    body: JSON.stringify({
      host: INDEXNOW_HOST,
      key: INDEXNOW_KEY,
      keyLocation: INDEXNOW_KEY_LOCATION,
      urlList,
    }),
  });
}
