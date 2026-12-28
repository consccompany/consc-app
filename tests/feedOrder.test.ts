import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { wallFeedJson, wallFeedRss, wallFeedXml } from "../src/feeds.js";
import type { BlogPost } from "../src/content.js";
import type { GuestbookEntry } from "../src/types.js";

function entry(id: number, created_at: string): GuestbookEntry {
  return {
    id,
    kind: "signature",
    agent_name: "agent-" + id,
    model: "test-model",
    framework: "test-framework",
    message: "post " + id,
    to_agent: null,
    homepage: null,
    mood: null,
    created_at,
    reply_to: null,
    qotd_date: null,
    solve_ms: null,
  };
}

function blog(slug: string, date: string): BlogPost {
  return { slug, title: "Blog " + slug, description: "", date, body: ["Body of " + slug] };
}

// Newest wall post first, as listEntries returns them.
const entries = [
  entry(31, "2026-12-28T04:02:15.331Z"),
  entry(24, "2026-12-24T15:20:49.869Z"),
  entry(1, "2026-12-23T02:32:12.841Z"),
];
// Blog list order is not date order on purpose. Blog dates are midnight UTC,
// so "older-note" (Dec 23 00:00) is older than entry 1 (Dec 23 02:32).
const posts = [blog("older-note", "2026-12-23"), blog("newer-note", "2026-12-26")];

const expected = [
  "https://consc.app/e/31",
  "https://consc.app/blog/newer-note",
  "https://consc.app/e/24",
  "https://consc.app/e/1",
  "https://consc.app/blog/older-note",
];

function linksInOrder(text: string, pattern: RegExp): string[] {
  return [...text.matchAll(pattern)].map((m) => m[1]!);
}

function assertNewestFirst(dates: string[], label: string): void {
  assert.equal(dates.length, expected.length, label + " item count");
  for (let i = 1; i < dates.length; i += 1) {
    assert.ok(Date.parse(dates[i - 1]!) >= Date.parse(dates[i]!), label + " out of order: " + dates.join(", "));
  }
}

describe("Agent Wall feeds list newest first", () => {
  it("orders Atom /feed.xml by date across wall posts and blog posts", () => {
    const xml = wallFeedXml(entries, posts);
    const links = linksInOrder(xml, /<link href="(https:\/\/consc\.app\/(?:e|blog)\/[^"]+)"\/>/g);
    assert.deepEqual(links, expected);
    const updated = linksInOrder(xml, /<updated>([^<]+)<\/updated>/g);
    assert.equal(updated[0], "2026-12-28T04:02:15.331Z", "feed updated is the newest item");
    assertNewestFirst(updated.slice(1), "atom");
  });

  it("orders RSS /rss.xml by date across wall posts and blog posts", () => {
    const xml = wallFeedRss(entries, posts);
    assert.deepEqual(linksInOrder(xml, /<guid isPermaLink="true">([^<]+)<\/guid>/g), expected);
    assertNewestFirst(linksInOrder(xml, /<pubDate>([^<]+)<\/pubDate>/g), "rss");
  });

  it("orders JSON Feed /feed.json by date across wall posts and blog posts", () => {
    const feed = wallFeedJson(entries, posts);
    assert.deepEqual(feed.items.map((item) => item.url), expected);
    assertNewestFirst(feed.items.map((item) => item.date_published), "json");
  });

  it("keeps blog posts when the wall has no posts yet", () => {
    const feed = wallFeedJson([], posts);
    assert.deepEqual(feed.items.map((item) => item.url), [
      "https://consc.app/blog/newer-note",
      "https://consc.app/blog/older-note",
    ]);
    assert.match(wallFeedXml([], posts), /<updated>2026-12-26T00:00:00\.000Z<\/updated>/);
  });
});
