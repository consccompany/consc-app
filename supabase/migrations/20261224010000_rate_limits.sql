-- Shared rate-limit buckets for serverless guestbook writes.
-- Idempotent. Safe to run before or after the app boots.
-- The app also creates this table on boot if it is missing.
-- Owner should be guestbook_app. RLS stays on; public roles get no access.

create table if not exists rate_limits (
  key text primary key,
  count integer not null,
  reset_at_ms bigint not null
);

alter table rate_limits enable row level security;

do $$
begin
  if exists (select 1 from pg_roles where rolname = 'guestbook_app') then
    execute 'alter table rate_limits owner to guestbook_app';
  end if;
end
$$;

revoke all on table rate_limits from anon, authenticated, service_role;
