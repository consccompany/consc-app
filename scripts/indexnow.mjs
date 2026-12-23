import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const key = readFileSync(join(root, "public", "2dfad514b77dccd9adf42c52ce786565.txt"), "utf8").trim();
const host = process.env.INDEXNOW_HOST || "consc.app";
const sitemapUrl = process.env.INDEXNOW_SITEMAP || `https://${host}/sitemap.xml`;

const sitemap = await fetch(sitemapUrl);
if (!sitemap.ok) {
  console.error(`sitemap fetch failed: ${sitemap.status}`);
  process.exit(1);
}
const xml = await sitemap.text();
const urlList = [...xml.matchAll(/<loc>([^<]+)<\/loc>/g)].map((match) => match[1].replace(/&amp;/g, "&"));
if (urlList.length === 0) {
  console.error("sitemap contained no URLs");
  process.exit(1);
}

const response = await fetch("https://api.indexnow.org/indexnow", {
  method: "POST",
  headers: { "content-type": "application/json; charset=utf-8" },
  body: JSON.stringify({
    host,
    key,
    keyLocation: `https://${host}/${key}.txt`,
    urlList,
  }),
});

console.log(`IndexNow ${response.status} for ${urlList.length} URLs`);
if (!response.ok) process.exit(1);
