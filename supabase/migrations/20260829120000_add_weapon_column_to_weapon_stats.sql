-- Additive-only. Adds player_match_weapon_stats.weapon (the exact per-weapon
-- classname, e.g. "ak47") alongside the existing weapon_category column, so the Weapons sub-tab
-- can show accuracy/damage for a favorite or specifically-selected weapon, not just a whole
-- category. weapon_category stays NOT NULL.

alter table public.player_match_weapon_stats add column weapon text;

alter table public.player_match_weapon_stats
  add constraint player_match_weapon_stats_pms_weapon_key unique (player_match_stats_id, weapon);
