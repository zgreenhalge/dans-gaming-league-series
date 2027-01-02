-- A new enum value can't be used in the transaction that adds it, so it has a migration to itself.
alter type public.season_status_type add value if not exists 'LOCKED' before 'ACTIVE';
