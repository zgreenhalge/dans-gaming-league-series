-- The format settings a season was planned with (`SeasonFormatSettings` in src/lib/season-format.ts),
-- stored as JSON so planning the season's next stage doesn't re-enter them. Null for a season planned
-- any other way (the generated round robin, a hand-built draft). The app checks the shape on read
-- (`isFormatSettings()`); the column takes any JSON.
alter table public.seasons add column format_settings jsonb;
