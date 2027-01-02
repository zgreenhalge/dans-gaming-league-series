-- `players_name_lower_unique` already makes names unique, whatever their casing.
alter table public.players drop constraint players_name_key;

-- `player_id` leads both `player_rating_history_player_version_seq_idx` and the unique constraint.
drop index public.player_rating_history_player_idx;
