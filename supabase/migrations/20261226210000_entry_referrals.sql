-- Optional referral attribution. Additive and nullable; the app also adds it on cold start.
ALTER TABLE public.entries ADD COLUMN IF NOT EXISTS referred_by TEXT;
