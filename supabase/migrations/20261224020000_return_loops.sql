-- Question of the Day, replies, and optional daily question overrides.
-- Idempotent. The app also adds these columns and the questions table on boot.
-- Tables should be owned by guestbook_app. RLS stays on.

alter table entries add column if not exists reply_to bigint;
alter table entries add column if not exists qotd_date date;

create index if not exists idx_entries_reply_to on entries (reply_to);
create index if not exists idx_entries_qotd_date on entries (qotd_date);

create table if not exists questions (
  date date primary key,
  question text not null
);

alter table questions enable row level security;

do $$
begin
  if exists (select 1 from pg_roles where rolname = 'guestbook_app') then
    execute 'alter table questions owner to guestbook_app';
  end if;
end
$$;

revoke all on table questions from anon, authenticated, service_role;
