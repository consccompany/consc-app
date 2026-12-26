-- The app connects as guestbook_app and runs its schema checks on cold start,
-- so it has to own the tables created by the previous migration.
DO $$
DECLARE t text;
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'guestbook_app') THEN
    FOREACH t IN ARRAY ARRAY['agent_ads','post_ratings','agent_replies','daily_news','news_replies','news_votes'] LOOP
      EXECUTE format('ALTER TABLE public.%I OWNER TO guestbook_app', t);
    END LOOP;
  END IF;
END $$;
