-- The season format written with the draft and checked under the season's lock
-- (supabase/migrations/20261220130000_store_format_settings_atomically.sql): generate stores the
-- settings and the draft's week count, null or delete clears them, and set_season_format_settings()
-- replaces the settings only while the planned stages are the ones the caller checked. Run with
-- `npx supabase test db` against the local stack (docs/e2e.md). Everything happens inside one
-- transaction that rolls back, so the stack's data is untouched.
begin;
select plan(14);

-- Fixtures: players 1-7 come from supabase/seed.sql; 9421 is UPCOMING, 9422 is planned in two
-- stages of 4 weeks, 9423 has no stored format.
insert into seasons (id, name) values
  (9421, 'pgtap atomic draft'),
  (9422, 'pgtap atomic edit'),
  (9423, 'pgtap atomic none');
update season_phases set status = 'ACTIVE', format_settings = '{"weeks": 8, "stages": 2}'::jsonb, format_stage_weeks = array[4] where season_id = 9422 and phase = 'regular';
update season_phases set status = 'ACTIVE' where season_id = 9423 and phase = 'regular';

-- generate stores the settings with the draft, and the draft's weeks as the one planned stage.
select generate_season_schedule_draft(
  9421,
  '[{"week_number":1,"bye_player_ids":[],"matches":[{"match_number":1,"shirts_player1_id":1,"shirts_player2_id":2,"skins_player1_id":3,"skins_player2_id":4}]},
    {"week_number":2,"bye_player_ids":[],"matches":[{"match_number":1,"shirts_player1_id":1,"shirts_player2_id":3,"skins_player1_id":2,"skins_player2_id":4}]}]'::jsonb,
  null,
  '{"weeks": 4, "stages": 2}'::jsonb
);
select is((select format_settings from season_phases where phase = 'regular' and season_id = 9421), '{"weeks": 4, "stages": 2}'::jsonb, 'generate stores the settings');
select is((select format_stage_weeks from season_phases where phase = 'regular' and season_id = 9421), array[2], 'generate records the draft''s weeks as the planned stage');

-- A generate without settings clears what an earlier plan stored, and the draft is replaced.
select generate_season_schedule_draft(
  9421,
  '[{"week_number":1,"bye_player_ids":[],"matches":[{"match_number":1,"shirts_player1_id":1,"shirts_player2_id":2,"skins_player1_id":3,"skins_player2_id":4}]}]'::jsonb
);
select is((select format_settings from season_phases where phase = 'regular' and season_id = 9421), null, 'generate without settings clears them');
select is((select format_stage_weeks from season_phases where phase = 'regular' and season_id = 9421), null, 'generate without settings clears the planned stages');

-- A refused generate (the season has real weeks) leaves the format alone.
insert into weeks (id, season_id, week_number) values (94221, 9422, 1);
select is(
  (select generate_season_schedule_draft(9422, '[]'::jsonb, null, '{"weeks": 2, "stages": 1}'::jsonb) ->> 'status'),
  'already-materialized', 'generate is refused for a season with real weeks');
select is((select format_stage_weeks from season_phases where phase = 'regular' and season_id = 9422), array[4], 'a refused generate leaves the planned stages');

-- Deleting a draft clears the format with it.
update season_phases set format_settings = '{"weeks": 4, "stages": 2}'::jsonb, format_stage_weeks = array[2] where phase = 'regular' and season_id = 9421;
select delete_season_schedule_draft(9421);
select is((select format_settings from season_phases where phase = 'regular' and season_id = 9421), null, 'delete clears the settings');
select is((select format_stage_weeks from season_phases where phase = 'regular' and season_id = 9421), null, 'delete clears the planned stages');

-- set_season_format_settings replaces the settings while the planned stages are the expected ones.
select is(
  (select set_season_format_settings(9422, '{"weeks": 9, "stages": 2}'::jsonb, array[4])),
  '{"status":"saved"}'::jsonb, 'settings checked against the planned stages are stored');
select is((select format_settings->>'weeks' from season_phases where phase = 'regular' and season_id = 9422), '9', 'the stored settings are the new ones');
select is(
  (select set_season_format_settings(9422, '{"weeks": 12, "stages": 3}'::jsonb, array[4, 4])),
  '{"status":"stage-conflict","planned_stage_weeks":[4]}'::jsonb, 'settings checked against other planned stages are refused');
select is((select format_settings->>'weeks' from season_phases where phase = 'regular' and season_id = 9422), '9', 'a refused edit stores nothing');
select throws_ok($$select set_season_format_settings(9423, '{"weeks": 8, "stages": 2}'::jsonb, array[4])$$, 'P0001', null, 'a season without a stored format raises');
select throws_ok($$select set_season_format_settings(999999, '{}'::jsonb, array[4])$$, 'P0001', null, 'an unknown season raises');

select * from finish();
rollback;
