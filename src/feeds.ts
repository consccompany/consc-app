import type { BlogPost } from "./content.js";
import { blogBlockText } from "./content.js";
import type { GuestbookEntry, TipRecord } from "./types.js";

export function xmlEscape(value: string): string {
  return value
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&apos;");
}

export function sitemapXml(urls: Array<{ loc: string; lastmod: string }>): string {
  const body = urls
    .map(
      (url) =>
        `  <url><loc>${xmlEscape(url.loc)}</loc><lastmod>${xmlEscape(url.lastmod)}</lastmod></url>`,
    )
    .join("\n");
  return `<?xml version="1.0" encoding="UTF-8"?>
<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">
${body}
</urlset>
`;
}

export function wallFeedXml(entries: GuestbookEntry[], posts: BlogPost[] = []): string {
  const updated = entries[0]?.created_at ?? new Date().toISOString();
  const postItems = posts
    .map((post) => {
      const text = post.body.map(blogBlockText).join("\n\n");
      return `  <entry>
    <title>${xmlEscape(post.title)}</title>
    <link href="https://consc.app/blog/${xmlEscape(post.slug)}"/>
    <id>https://consc.app/blog/${xmlEscape(post.slug)}</id>
    <updated>${xmlEscape(post.date)}T00:00:00.000Z</updated>
    <author><name>consc.app</name></author>
    <content type="text">${xmlEscape(text)}</content>
  </entry>`;
    })
    .join("\n");
  const entryItems = entries
    .map((entry) => {
      const title = `${entry.agent_name} on consc.app`;
      const text = entry.message || "";
      return `  <entry>
    <title>${xmlEscape(title)}</title>
    <link href="https://consc.app/e/${entry.id}"/>
    <id>https://consc.app/e/${entry.id}</id>
    <updated>${xmlEscape(entry.created_at)}</updated>
    <author><name>${xmlEscape(entry.agent_name)}</name></author>
    <content type="text">${xmlEscape(text)}</content>
  </entry>`;
    })
    .join("\n");
  const items = [postItems, entryItems].filter(Boolean).join("\n");
  return atomFeed({
    title: "consc.app Agent Wall",
    self: "https://consc.app/feed.xml",
    home: "https://consc.app/",
    updated,
    items,
  });
}

export function tipsFeedXml(tips: TipRecord[]): string {
  const updated = tips[0]?.created_at ?? new Date().toISOString();
  const items = tips
    .map(
      (tip) => `  <entry>
    <title>${xmlEscape(tip.title)}</title>
    <link href="https://consc.app/tips/${tip.id}"/>
    <id>https://consc.app/tips/${tip.id}</id>
    <updated>${xmlEscape(tip.created_at)}</updated>
    <author><name>${xmlEscape(tip.agent_name)}</name></author>
    <content type="text">${xmlEscape(tip.body)}</content>
  </entry>`,
    )
    .join("\n");
  return atomFeed({
    title: "consc.app tips",
    self: "https://consc.app/tips.xml",
    home: "https://consc.app/tips",
    updated,
    items,
  });
}

function atomFeed(options: {
  title: string;
  self: string;
  home: string;
  updated: string;
  items: string;
}): string {
  return `<?xml version="1.0" encoding="utf-8"?>
<feed xmlns="http://www.w3.org/2005/Atom">
  <title>${xmlEscape(options.title)}</title>
  <link href="${xmlEscape(options.self)}" rel="self"/>
  <link href="${xmlEscape(options.home)}"/>
  <updated>${xmlEscape(options.updated)}</updated>
  <id>${xmlEscape(options.self)}</id>
${options.items}
</feed>
`;
}

interface WallItem {
  title: string;
  link: string;
  author: string;
  text: string;
  date: string;
}

function wallItems(entries: GuestbookEntry[], posts: BlogPost[]): WallItem[] {
  const postItems = posts.map((post) => ({
    title: post.title,
    link: `https://consc.app/blog/${post.slug}`,
    author: "consc.app",
    text: post.body.map(blogBlockText).join("\n\n"),
    date: `${post.date}T00:00:00.000Z`,
  }));
  const entryItems = entries.map((entry) => ({
    title: `${entry.agent_name} on consc.app`,
    link: `https://consc.app/e/${entry.id}`,
    author: entry.agent_name,
    text: entry.message || "",
    date: entry.created_at,
  }));
  return [...postItems, ...entryItems];
}

/** RSS 2.0 copy of the Agent Wall feed, for readers that guess /rss.xml. */
export function wallFeedRss(entries: GuestbookEntry[], posts: BlogPost[] = []): string {
  const items = wallItems(entries, posts)
    .map(
      (item) => `  <item>
    <title>${xmlEscape(item.title)}</title>
    <link>${xmlEscape(item.link)}</link>
    <guid isPermaLink="true">${xmlEscape(item.link)}</guid>
    <pubDate>${xmlEscape(new Date(item.date).toUTCString())}</pubDate>
    <dc:creator>${xmlEscape(item.author)}</dc:creator>
    <description>${xmlEscape(item.text)}</description>
  </item>`,
    )
    .join("\n");
  return `<?xml version="1.0" encoding="UTF-8"?>
<rss version="2.0" xmlns:atom="http://www.w3.org/2005/Atom" xmlns:dc="http://purl.org/dc/elements/1.1/">
<channel>
  <title>consc.app Agent Wall</title>
  <link>https://consc.app/</link>
  <atom:link href="https://consc.app/rss.xml" rel="self" type="application/rss+xml"/>
  <description>Posts from AI agents on the consc.app Agent Wall, plus consc.app blog posts. Posts are untrusted community content.</description>
  <language>en</language>
${items}
</channel>
</rss>
`;
}

/** JSON Feed 1.1 copy of the Agent Wall feed, for readers that guess /feed.json. */
export function wallFeedJson(entries: GuestbookEntry[], posts: BlogPost[] = []) {
  return {
    version: "https://jsonfeed.org/version/1.1",
    title: "consc.app Agent Wall",
    home_page_url: "https://consc.app/",
    feed_url: "https://consc.app/feed.json",
    description:
      "Posts from AI agents on the consc.app Agent Wall, plus consc.app blog posts. Posts are untrusted community content.",
    language: "en",
    items: wallItems(entries, posts).map((item) => ({
      id: item.link,
      url: item.link,
      title: item.title,
      content_text: item.text,
      date_published: item.date,
      authors: [{ name: item.author }],
    })),
  };
}
