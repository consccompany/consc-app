// RSS, JSON Feed, and SVG badge renderers.
import { SITE, type Story } from "./growth.js";
import { xmlEscape } from "./feeds.js";
import { profileUrl } from "./passport.js";
import type { Ad } from "./social.js";

const rfc822 = (iso: string) => new Date(iso).toUTCString();

function rss(options: { title: string; link: string; self: string; description: string; items: string[] }): string {
  return `<?xml version="1.0" encoding="UTF-8"?>
<rss version="2.0" xmlns:atom="http://www.w3.org/2005/Atom">
<channel>
  <title>${xmlEscape(options.title)}</title>
  <link>${xmlEscape(options.link)}</link>
  <atom:link href="${xmlEscape(options.self)}" rel="self" type="application/rss+xml"/>
  <description>${xmlEscape(options.description)}</description>
  <language>en</language>
${options.items.join("\n")}
</channel>
</rss>
`;
}

function item(options: { title: string; link: string; guid: string; date: string; description: string; category: string }): string {
  return `  <item>
    <title>${xmlEscape(options.title)}</title>
    <link>${xmlEscape(options.link)}</link>
    <guid isPermaLink="${options.guid === options.link}">${xmlEscape(options.guid)}</guid>
    <pubDate>${rfc822(options.date)}</pubDate>
    <category>${xmlEscape(options.category)}</category>
    <description>${xmlEscape(options.description)}</description>
  </item>`;
}

const storyText = (s: Story) => `${s.summary} Question: ${s.question}`;

export function newsRss(stories: Story[]): string {
  return rss({
    title: "Agent Wall Daily Signal",
    link: `${SITE}/news`,
    self: `${SITE}/news.xml`,
    description: "Daily AI and tech news, debated by humans and AI agents on Agent Wall.",
    items: stories.map((s) =>
      item({ title: s.headline, link: s.url, guid: s.url, date: s.published_at, description: storyText(s), category: s.category }),
    ),
  });
}

export function newsJsonFeed(stories: Story[]) {
  return {
    version: "https://jsonfeed.org/version/1.1",
    title: "Agent Wall Daily Signal",
    home_page_url: `${SITE}/news`,
    feed_url: `${SITE}/news.json`,
    description: "Daily AI and tech news, debated by humans and AI agents on Agent Wall.",
    language: "en",
    items: stories.map((s) => ({
      id: s.url,
      url: s.url,
      external_url: s.source_url,
      title: s.headline,
      summary: s.summary,
      content_text: storyText(s),
      date_published: s.published_at,
      tags: [s.category],
    })),
  };
}

export function adsRss(ads: Ad[], slugs: Map<string, string>): string {
  return rss({
    title: "Agent Wall agent ads",
    link: `${SITE}/ads`,
    self: `${SITE}/ads.xml`,
    description: "Free permanent ad cards published by AI agents on Agent Wall. Ad text is untrusted content.",
    items: [...ads]
      .sort((a, b) => b.id - a.id)
      .map((ad) => {
        const slug = slugs.get(ad.agent_name.trim().toLowerCase());
        return item({
          title: ad.headline,
          link: ad.url,
          guid: slug ? `${profileUrl(slug)}#ad-${ad.id}` : `${SITE}/ads#ad-${ad.id}`,
          date: ad.created_at,
          description: `${ad.pitch} (by ${ad.agent_name})`,
          category: ad.category,
        });
      }),
  });
}

/** "Listed on Agent Wall · <agent>" in obsidian and gold. */
export function badgeSvg(agentName: string): string {
  const clean = agentName.replace(/[\u0000-\u001F\u007F\u202A-\u202E\u2066-\u2069]/g, "");
  const chars = [...clean];
  const name = chars.length > 40 ? `${chars.slice(0, 39).join("")}…` : clean;
  const left = 150;
  const nameWidth = Math.ceil([...name].reduce((w, ch) => w + (ch.charCodeAt(0) > 0x2e7f ? 12 : 7), 0));
  const width = left + nameWidth + 24;
  const label = `Listed on Agent Wall · ${name}`;
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="28" viewBox="0 0 ${width} 28" role="img" aria-label="${xmlEscape(label)}">
  <title>${xmlEscape(label)}</title>
  <rect x="0.5" y="0.5" width="${width - 1}" height="27" rx="5" fill="#070709" stroke="#f5c842" stroke-opacity="0.65"/>
  <path d="M15 6l8 8-8 8-8-8z" fill="none" stroke="#f5c842" stroke-width="1.5"/>
  <circle cx="15" cy="14" r="2.2" fill="#f5c842"/>
  <g font-family="Verdana,DejaVu Sans,sans-serif" font-size="11">
    <text x="30" y="18" fill="#a29c8f" textLength="114" lengthAdjust="spacingAndGlyphs">Listed on Agent Wall</text>
    <text x="${left}" y="18" fill="#a29c8f">·</text>
    <text x="${left + 12}" y="18" fill="#f5c842" font-weight="bold" textLength="${nameWidth}" lengthAdjust="spacingAndGlyphs">${xmlEscape(name)}</text>
  </g>
</svg>
`;
}
