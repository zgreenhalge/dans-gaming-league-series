-- `set_gauntlet_veto_format()` (supabase/migrations/20261231120000_set_gauntlet_veto_format.sql): a
-- gauntlet's pick/ban format changes, seeded or not, until a game is played. Run with
-- `npm run db:test` against the local stack (docs/e2e.md). Everything happens inside one transaction
-- that rolls back, so the stack's data is untouched.
begin;
select plan(14);

insert into seasons (id, name) values (9521, 'pgtap veto change'), (9522, 'pgtap veto no playoffs');
insert into season_phases (season_id, phase, veto_format, format_settings) values
  (9521, 'playoffs', 'gauntlet', '{"kind": "playoffs", "settings": {"veto": "gauntlet"}}');
insert into weeks (id, season_id, week_number, phase) values (95211, 9521, 1, 'regular'), (95212, 9521, 1, 'playoffs');
insert into matches (id, week_id, match_number, is_playoff_game, final_score, shirts_ban) values
  (952101, 95211, 1, false, '13-5', 'Palais'),
  (952102, 95212, 2, true, null, 'Palais');
update matches set shirts_ban2 = 'Vertigo', skins_ban1 = 'Inferno', skins_ban2 = 'Nuke',
  shirts_pick = 'Overpass', skins_pick = 'Overpass', skins_starting_side = 'CT'
where id = 952102;

select is(set_gauntlet_veto_format(9522, 'regular'), 'no-playoffs', 'a season without playoffs is refused');

insert into match_server_state (match_id, server_state) values (952102, 'live');
select is(set_gauntlet_veto_format(9521, 'regular'), 'server-busy', 'refused while a gauntlet server is up');

update match_server_state set server_state = 'done' where match_id = 952102;
insert into live_match_score (match_id, shirts_score, skins_score) values (952102, 13, 9);
select is(set_gauntlet_veto_format(9521, 'regular'), 'started', 'refused while a played result is on the way');
select is((select shirts_ban from matches where id = 952102), 'Palais', 'a refused change keeps the pick/ban');
update live_match_score set shirts_score = 5, skins_score = 3 where match_id = 952102;

select is(set_gauntlet_veto_format(9521, 'gauntlet'), 'replaced', 'an abandoned game''s live score does not block it');
select is((select shirts_ban from matches where id = 952102), 'Palais', 'naming the current format keeps the pick/ban');
select is((select veto_format from season_phases where season_id = 9521 and phase = 'playoffs'), 'gauntlet', 'and the format');

select is(set_gauntlet_veto_format(9521, 'regular'), 'replaced', 'a played regular season does not block it');
select is((select veto_format from season_phases where season_id = 9521 and phase = 'playoffs'), 'regular', 'the phase names the new format');
select is((select format_settings #>> '{settings,veto}' from season_phases where season_id = 9521 and phase = 'playoffs'), 'regular', 'so do its settings');
select is(
  (select num_nonnulls(shirts_ban, shirts_ban2, skins_ban1, skins_ban2, shirts_pick, skins_pick, skins_starting_side) from matches where id = 952102),
  0, 'every gauntlet pick/ban field is cleared');
select is((select shirts_ban from matches where id = 952101), 'Palais', 'regular-season pick/bans are kept');

select throws_ok($$select set_gauntlet_veto_format(9521, 'snake-draft')$$, '23514', null, 'an unknown format is refused');

update matches set final_score = '13-9' where id = 952102;
select is(set_gauntlet_veto_format(9521, 'gauntlet'), 'started', 'refused once a gauntlet match is played');

select * from finish();
rollback;
