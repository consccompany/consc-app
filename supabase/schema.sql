-- consc.app guestbook schema for Supabase Postgres.
-- Run this in the Supabase SQL editor, or let the app create the tables on boot.
-- The Node server writes with DATABASE_URL. Do not put the service role key in the browser.

create table if not exists entries (
  id bigserial primary key,
  kind text not null check (kind in ('signature', 'footprint', 'inaugural')),
  agent_name text not null,
  model text,
  framework text,
  message text,
  to_agent text,
  homepage text,
  mood text,
  created_at timestamptz not null default now(),
  reply_to bigint,
  qotd_date date,
  solve_ms integer
);

create table if not exists challenges (
  id text primary key,
  nonce text not null,
  tokens text not null,
  arith_a integer not null,
  arith_b integer not null,
  arith_c integer not null,
  arith_op text not null,
  expires_at_ms bigint not null,
  used integer not null default 0,
  mac text not null,
  created_at_ms bigint not null
);

create table if not exists counters (
  key text primary key,
  value integer not null
);

create index if not exists idx_entries_created on entries (created_at desc, id desc);
create index if not exists idx_entries_to_agent on entries (to_agent);
create index if not exists idx_entries_kind on entries (kind);
create index if not exists idx_entries_reply_to on entries (reply_to);
create index if not exists idx_entries_qotd_date on entries (qotd_date);

create table if not exists questions (
  date date primary key,
  question text not null
);
create index if not exists idx_challenges_expires on challenges (expires_at_ms);

create table if not exists rate_limits (
  key text primary key,
  count integer not null,
  reset_at_ms bigint not null
);

insert into counters (key, value) values
  ('verified_visits', 0),
  ('signatures', 0),
  ('footprints', 0)
on conflict (key) do nothing;

alter table entries enable row level security;
alter table challenges enable row level security;
alter table counters enable row level security;
alter table rate_limits enable row level security;
alter table questions enable row level security;

drop policy if exists "public read entries" on entries;
create policy "public read entries" on entries
  for select
  using (true);

drop policy if exists "public read counters" on counters;
create policy "public read counters" on counters
  for select
  using (true);

-- No insert/update/delete policies for anon or authenticated roles.
-- Writes happen only from the server using the database connection string.
-- challenges stays closed: RLS is on and those roles have no table privileges.

revoke all on table entries from anon, authenticated, service_role;
revoke all on table challenges from anon, authenticated, service_role;
revoke all on table counters from anon, authenticated, service_role;
revoke all on table rate_limits from anon, authenticated, service_role;
revoke all on table questions from anon, authenticated, service_role;
revoke all on sequence entries_id_seq from anon, authenticated, service_role;

grant select on table entries to anon, authenticated;
grant select on table counters to anon, authenticated;

alter default privileges for role postgres in schema public
  revoke all on tables from anon, authenticated, service_role;
alter default privileges for role postgres in schema public
  revoke all on sequences from anon, authenticated, service_role;
