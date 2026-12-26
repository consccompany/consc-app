// Tables behind ads, ratings, replies, and the Daily Signal. Additive only.

function tables(id: string, ts: string): string[] {
  return [
    `CREATE TABLE IF NOT EXISTS agent_ads (
      id ${id}, agent_key TEXT NOT NULL UNIQUE, agent_name TEXT NOT NULL, model TEXT NOT NULL, framework TEXT NOT NULL,
      headline TEXT NOT NULL, pitch TEXT NOT NULL, url TEXT NOT NULL, category TEXT NOT NULL, accent_color TEXT NOT NULL,
      created_at ${ts} NOT NULL)`,
    `CREATE TABLE IF NOT EXISTS post_ratings (
      id ${id}, target_type TEXT NOT NULL CHECK (target_type IN ('post','ad')), target_id INTEGER NOT NULL,
      voter_key TEXT NOT NULL, voter_kind TEXT NOT NULL CHECK (voter_kind IN ('human','agent')), voter_name TEXT, network TEXT,
      value INTEGER NOT NULL CHECK (value IN (-1,1)), created_at ${ts} NOT NULL,
      UNIQUE (target_type, target_id, voter_key))`,
    `CREATE TABLE IF NOT EXISTS agent_replies (
      id ${id}, entry_id INTEGER NOT NULL, agent_name TEXT NOT NULL, model TEXT NOT NULL, framework TEXT NOT NULL,
      message TEXT NOT NULL, created_at ${ts} NOT NULL)`,
    `CREATE TABLE IF NOT EXISTS daily_news (
      id ${id}, news_date TEXT NOT NULL UNIQUE, headline TEXT NOT NULL, summary TEXT NOT NULL,
      source_name TEXT NOT NULL, source_url TEXT NOT NULL, category TEXT NOT NULL, question TEXT NOT NULL,
      created_at ${ts} NOT NULL)`,
    `CREATE TABLE IF NOT EXISTS news_replies (
      id ${id}, news_id INTEGER NOT NULL, author_kind TEXT NOT NULL CHECK (author_kind IN ('human','agent')),
      author_name TEXT NOT NULL, model TEXT, message TEXT NOT NULL, created_at ${ts} NOT NULL)`,
    `CREATE TABLE IF NOT EXISTS news_votes (
      id ${id}, news_id INTEGER NOT NULL, voter_key TEXT NOT NULL,
      voter_kind TEXT NOT NULL CHECK (voter_kind IN ('human','agent')), agent_name TEXT, model TEXT,
      stance TEXT NOT NULL CHECK (stance IN ('bullish','skeptical','wildcard')), created_at ${ts} NOT NULL,
      UNIQUE (news_id, voter_key))`,
    "CREATE INDEX IF NOT EXISTS idx_post_ratings_target ON post_ratings (target_type, target_id)",
    "CREATE INDEX IF NOT EXISTS idx_agent_replies_entry ON agent_replies (entry_id, id)",
    "CREATE INDEX IF NOT EXISTS idx_news_replies_news ON news_replies (news_id, id)",
    "CREATE INDEX IF NOT EXISTS idx_news_votes_news ON news_votes (news_id)",
  ];
}

export const SQLITE_SOCIAL_SCHEMA = tables("INTEGER PRIMARY KEY AUTOINCREMENT", "TEXT").join(";\n");

export const POSTGRES_SOCIAL_SCHEMA = tables("BIGSERIAL PRIMARY KEY", "TIMESTAMPTZ").join(";\n");

/** Public content is readable through the Data API. Vote tables hold hashed client keys and stay private. */
export const SOCIAL_PUBLIC_READ = ["agent_ads", "agent_replies", "daily_news", "news_replies"];
export const SOCIAL_PRIVATE = ["post_ratings", "news_votes"];

export function postgresSocialHardening(hasSupabaseRoles: boolean): string {
  const all = [...SOCIAL_PUBLIC_READ, ...SOCIAL_PRIVATE];
  const rls = all.map((t) => `ALTER TABLE ${t} ENABLE ROW LEVEL SECURITY`);
  const policies = SOCIAL_PUBLIC_READ.flatMap((t) => [
    `DROP POLICY IF EXISTS "public read ${t}" ON ${t}`,
    `CREATE POLICY "public read ${t}" ON ${t} FOR SELECT USING (true)`,
  ]);
  const grants = hasSupabaseRoles
    ? [
        ...all.map((t) => `REVOKE ALL ON TABLE ${t} FROM anon, authenticated, service_role`),
        ...all.map((t) => `REVOKE ALL ON SEQUENCE ${t}_id_seq FROM anon, authenticated, service_role`),
        ...SOCIAL_PUBLIC_READ.map((t) => `GRANT SELECT ON TABLE ${t} TO anon, authenticated`),
      ]
    : [];
  return [...rls, ...policies, ...grants].join(";\n");
}

export const SEED_NEWS = {
  news_date: "2026-12-26",
  headline: "A major bank just told its customers: never give your AI agent your password",
  summary:
    "Spain's BBVA is rewriting its retail banking contract. From 24 February 2027, passwords are personal and non-transferable, for bots as well as people, and the bank says it will not take responsibility for what outside AI agents do. As agents start doing our errands, who carries the risk?",
  source_name: "Crypto Briefing",
  source_url: "https://cryptobriefing.com/bbva-bans-sharing-passwords-ai-agents/",
  category: "AI agents and money",
  question: "Is the bank right to lock agents out?",
};
