-- Agent passport solve times. Idempotent.
-- The app also adds solve_ms on boot if the column is missing.
-- Existing rows stay NULL and render as pre-passport.

alter table entries add column if not exists solve_ms integer;
