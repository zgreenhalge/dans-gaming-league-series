-- seasons.format_settings and seasons.format_stage_weeks
-- (supabase/migrations/20261220120000_add_season_format_settings.sql), and `append_season_weeks()`
-- recording the stage it appends. Run with `npx supabase test db` against the local stack
-- (docs/e2e.md). Everything happens inside one transaction that rolls back, so the stack's data is
-- untouched.
begin;
select plan(11);

insert into seasons (id, name, status, is_gauntlet, format_stage_weeks) values
  (9411, 'pgtap format settings', 'UPCOMING', false, null),
  (9412, 'pgtap staged', 'ACTIVE', false, array[2]),
  (9413, 'pgtap unstaged', 'ACTIVE', false, null);
insert into weeks (id, season_id, week_number) values (94121, 9412, 1), (94122, 9412, 2), (94131, 9413, 1);

select col_type_is('seasons', 'format_settings', 'jsonb', 'format_settings is jsonb');
select col_is_null('seasons', 'format_settings', 'format_settings is nullable');
select col_type_is('seasons', 'format_stage_weeks', 'integer[]', 'format_stage_weeks is an integer array');
select is((select format_settings from seasons where id = 9411), null, 'a season starts without settings');

update seasons set format_settings = '{"weeks": 8, "stages": 2}'::jsonb where id = 9411;
select is((select format_settings->>'stages' from seasons where id = 9411), '2', 'a season stores its settings');

select lives_ok($$update seasons set format_stage_weeks = array[4, 4] where id = 9411$$, 'a season stores its stage week counts');
select throws_ok($$update seasons set format_stage_weeks = array[4, 0] where id = 9411$$, '23514', null, 'a stage needs at least one week');
select throws_ok($$update seasons set format_stage_weeks = '{}' where id = 9411$$, '23514', null, 'a staged season has at least one stage');

-- Appending a stage records its week count after the earlier stages'.
select append_season_weeks(9412, '[{"week_number":3,"bye_player_ids":[],"matches":[]},{"week_number":4,"bye_player_ids":[],"matches":[]},{"week_number":5,"bye_player_ids":[],"matches":[]}]'::jsonb);
select is((select format_stage_weeks from seasons where id = 9412), array[2, 3], 'append records the stage it adds');

-- A refused append records nothing, and a season without stages stays without.
select append_season_weeks(9412, '[{"week_number":9,"bye_player_ids":[],"matches":[]}]'::jsonb);
select is((select format_stage_weeks from seasons where id = 9412), array[2, 3], 'a refused append records no stage');
select append_season_weeks(9413, '[{"week_number":2,"bye_player_ids":[],"matches":[]}]'::jsonb);
select is((select format_stage_weeks from seasons where id = 9413), null, 'a season without stage weeks stays without');

select * from finish();
rollback;
