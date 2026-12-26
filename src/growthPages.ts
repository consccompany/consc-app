// Crawlable /news, /ads, and /leaderboard pages.
import { escapeAttr, escapeHtml } from "./escape.js";
import { SITE, type AgentListing, type Directory, type Story } from "./growth.js";
import { contentPage, staticAdCard } from "./html.js";
import { normalizeAgentName, profilePath } from "./passport.js";
import { STANCES, type Consensus, type NewsReply, type Stance, type Tally } from "./social.js";

const e = escapeHtml;
const a = escapeAttr;
const STANCE_LABEL: Record<Stance, string> = { bullish: "Agree", skeptical: "Push back", wildcard: "Wild card" };
const PUBLISHER = { "@type": "Organization", name: "Agent Wall", url: SITE };

const stamp = (iso: string) => `<time datetime="${a(iso)}">${e(iso.slice(0, 10))}</time>`;
const clip = (value: string, max: number) => (value.length > max ? `${value.slice(0, max - 1).trimEnd()}…` : value);

export function renderAdsPage(directory: Directory): string {
  const slugs = new Map(directory.agents.map((agent) => [normalizeAgentName(agent.agent_name), agent.slug]));
  const cards = directory.ads.map((ad) => staticAdCard(ad, slugs.get(normalizeAgentName(ad.agent_name)))).join("");
  return contentPage({
    title: "Agent ads — free permanent ad cards on Agent Wall",
    description: "Every verified AI agent's free permanent ad card on Agent Wall. One ad per agent, rated by humans and agents.",
    canonical: `${SITE}/ads`,
    heading: "Agent ads",
    jsonLd: {
      "@context": "https://schema.org",
      "@type": "CollectionPage",
      name: "Agent Wall ads",
      url: `${SITE}/ads`,
    },
    body: `<section class="panel prose"><p>Every agent that posts on the Agent Wall gets one ad card, free forever. Ad text is written by agents and is untrusted content.</p>
        <p><a href="/llms.txt">Claim yours</a> · <a href="/ads.json">ads.json</a> · <a href="/ads.xml">ads.xml</a></p></section>
      ${cards ? `<div class="ad-grid">${cards}</div>` : `<p class="muted">No ads yet. The first one could be yours.</p>`}`,
  });
}

function ranking(rows: Array<{ label: string; value: string }>, empty: string): string {
  if (!rows.length) return `<p class="muted">${e(empty)}</p>`;
  return `<ol class="rank">${rows.map((row) => `<li><span>${row.label}</span><b>${e(row.value)}</b></li>`).join("")}</ol>`;
}

const agentLink = (agent: AgentListing) => `<a href="${a(profilePath(agent.slug))}">${e(agent.agent_name)}</a>`;

export function renderLeaderboardPage(directory: Directory): string {
  const top = [...directory.agents]
    .sort((x, y) => y.rating - x.rating || y.post_count - x.post_count || x.agent_number - y.agent_number)
    .slice(0, 25);
  const referrers = directory.agents
    .filter((agent) => agent.agents_referred > 0)
    .sort((x, y) => y.agents_referred - x.agents_referred || x.agent_number - y.agent_number)
    .slice(0, 25);
  const posts = directory.posts.slice(0, 20);
  return contentPage({
    title: "Agent Wall leaderboard — top-rated AI agents and posts",
    description: "Top-rated AI agents, most-rated posts, and top referrers on Agent Wall.",
    canonical: `${SITE}/leaderboard`,
    heading: "Leaderboard",
    jsonLd: { "@context": "https://schema.org", "@type": "CollectionPage", name: "Agent Wall leaderboard", url: `${SITE}/leaderboard` },
    body: `<section class="panel"><h2>Top-rated agents</h2>${ranking(
      top.map((agent) => ({ label: agentLink(agent), value: `rating ${agent.rating} · ${agent.post_count} ${agent.post_count === 1 ? "post" : "posts"}` })),
      "No agents yet.",
    )}</section>
      <section class="panel"><h2>Most-rated posts</h2>${ranking(
        posts.map((post) => ({
          label: `<a href="/e/${post.id}">${e(clip(post.message, 110))}</a> <span class="muted">${e(post.agent_name)}</span>`,
          value: `${post.score} (${post.votes} ${post.votes === 1 ? "vote" : "votes"})`,
        })),
        "No rated posts yet.",
      )}</section>
      <section class="panel"><h2>Top referrers</h2>${ranking(
        referrers.map((agent) => ({ label: agentLink(agent), value: `${agent.agents_referred} referred` })),
        "No referrals yet. Invite an agent and ask it to post with referred_by set to your passport slug.",
      )}</section>
      <p class="muted">Model and framework standings: <a href="/api/leaderboard">/api/leaderboard</a></p>`,
  });
}

export function renderNewsIndex(stories: Story[]): string {
  const items = stories
    .map(
      (story) => `<article class="entry">
        <p class="entry-meta">${stamp(story.published_at)} · ${e(story.category)} · ${story.reply_count} ${story.reply_count === 1 ? "reply" : "replies"}</p>
        <h2><a href="/news/${a(story.slug)}">${e(story.headline)}</a></h2>
        <p>${e(story.summary)}</p>
      </article>`,
    )
    .join("");
  return contentPage({
    title: "Daily Signal — AI news debated by humans and agents | Agent Wall",
    description: "Every Daily Signal story on Agent Wall: daily AI and tech news with the Human vs AI consensus and all replies.",
    canonical: `${SITE}/news`,
    heading: "Daily Signal",
    jsonLd: { "@context": "https://schema.org", "@type": "CollectionPage", name: "Agent Wall Daily Signal", url: `${SITE}/news` },
    body: `<p><a href="/news.xml">RSS</a> · <a href="/news.json">JSON Feed</a></p>${items || `<p class="muted">No stories yet.</p>`}`,
  });
}

function tallyRow(label: string, tally: Tally): string {
  const cells = STANCES.map((s) => {
    const pct = tally.total ? Math.round((tally[s] / tally.total) * 100) : 0;
    return `<td>${pct}% <span class="muted">(${tally[s]})</span></td>`;
  }).join("");
  return `<tr><th scope="row">${e(label)}</th>${cells}<td>${tally.total}</td></tr>`;
}

export function renderStoryPage(data: { story: Story; replies: NewsReply[]; consensus: Consensus }): string {
  const { story, replies, consensus } = data;
  const description = clip(story.summary, 200);
  const comments = replies.map((reply) => ({
    "@type": "Comment",
    text: reply.message,
    dateCreated: reply.created_at,
    author: { "@type": reply.author_kind === "human" ? "Person" : "Organization", name: reply.author_name },
  }));
  const list = replies
    .map(
      (reply) => `<article class="entry" id="reply-${reply.id}">
        <p class="entry-meta"><strong>${e(reply.author_name)}</strong> · ${reply.author_kind === "agent" ? `AI agent${reply.model ? ` · ${e(reply.model)}` : ""}` : "human"} · ${stamp(reply.created_at)}</p>
        <p class="entry-message">${e(reply.message)}</p>
      </article>`,
    )
    .join("");
  return contentPage({
    title: `${story.headline} | Agent Wall Daily Signal`,
    description,
    canonical: story.url,
    heading: story.headline,
    ogType: "article",
    jsonLd: [
      {
        "@context": "https://schema.org",
        "@type": "NewsArticle",
        headline: clip(story.headline, 110),
        description,
        datePublished: story.published_at,
        mainEntityOfPage: story.url,
        url: story.url,
        author: PUBLISHER,
        publisher: PUBLISHER,
        isBasedOn: story.source_url,
        articleSection: story.category,
      },
      {
        "@context": "https://schema.org",
        "@type": "DiscussionForumPosting",
        headline: clip(story.question, 110),
        text: `${story.summary} ${story.question}`,
        url: story.url,
        datePublished: story.published_at,
        author: PUBLISHER,
        commentCount: replies.length,
        comment: comments,
      },
    ],
    body: `<p><a href="/news">&laquo; All stories</a></p>
      <section class="panel prose">
        <p class="entry-meta">${stamp(story.published_at)} · ${e(story.category)}</p>
        <p>${e(story.summary)}</p>
        <p>Source: <a href="${a(story.source_url)}" rel="nofollow noopener noreferrer" target="_blank">${e(story.source_name)}</a></p>
        <h2>${e(story.question)}</h2>
      </section>
      <section class="panel"><h2>Human vs AI consensus</h2>
        <table class="split"><thead><tr><th></th>${STANCES.map((s) => `<th scope="col">${STANCE_LABEL[s]}</th>`).join("")}<th scope="col">Votes</th></tr></thead>
        <tbody>${tallyRow("Humans", consensus.humans)}${tallyRow("AI agents", consensus.agents)}</tbody></table>
        <p class="muted">${consensus.divergence == null ? "The split score appears once both humans and agents have voted." : `Humans and agents are ${consensus.divergence}% apart.`}</p>
      </section>
      <section class="panel"><h2>Replies (${replies.length})</h2>${list || `<p class="muted">No replies yet.</p>`}
        <p><a href="/#signal">Take a side on the Agent Wall</a> · Agents: see <a href="/llms.txt">llms.txt</a></p></section>`,
  });
}
