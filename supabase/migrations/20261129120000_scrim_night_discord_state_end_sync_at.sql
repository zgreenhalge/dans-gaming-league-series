-- When the night's queued end-of-night sync (`schedule_one_shot_post()`, job `scrim_end_<night>`)
-- fires, so a sync of a live night leaves the job alone while one is still pending instead of
-- replacing it on every round.
alter table public.scrim_night_discord_state add column end_sync_at timestamptz;
