-- The pick/ban format a season's matches use: a name in `VETO_FORMATS` (src/lib/veto.ts), which
-- defines each format's steps, the faction that fills each, their order, and whether the map is
-- auto-picked. A season keeps the format it was played under, so a new pick/ban process is a new
-- format set on the seasons that use it. A new format adds its name to this check.
--   regular   SHIRTS bans one, SKINS bans two, SHIRTS picks the map, SKINS picks its starting side
--   gauntlet  each faction bans two in any order; the map left is played and a knife round decides sides
alter table public.seasons
  add column veto_format text not null default 'regular'
  constraint seasons_veto_format_check check (veto_format in ('regular', 'gauntlet'));

update public.seasons set veto_format = 'gauntlet' where is_gauntlet;
