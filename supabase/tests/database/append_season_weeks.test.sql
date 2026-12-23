-- append_season_weeks(), and confirm_season_schedule_draft() running through insert_schedule_weeks()
-- (supabase/migrations/20261219120000_add_append_season_weeks.sql, and the continuity rule in
-- 20261219130000_append_season_weeks_contiguous.sql). Run with `npx supabase test db`
-- against the local stack (docs/e2e.md). Everything happens inside one transaction that rolls back,
-- so the stack's data is untouched.
begin;
select plan(16);

-- Fixtures: players 1-7 come from supabase/seed.sql.
--   9401 UPCOMING season with a draft to confirm
--   9402 season with real weeks 1-2
--   9403 season with no real weeks
insert into seasons (id, name) values
  (9401, 'pgtap append confirm'),
  (9402, 'pgtap append'),
  (9403, 'pgtap append empty');
update season_phases set status = 'ACTIVE' where season_id = 9402 and phase = 'regular';
update season_phases set status = 'ACTIVE' where season_id = 9403 and phase = 'regular';
insert into weeks (id, season_id, week_number) values (94021, 9402, 1), (94022, 9402, 2);

-- confirm still materializes through the shared helper.
select is(
  (select confirm_season_schedule_draft(
    9401,
    '[{"week_number":1,"bye_player_ids":[5],"matches":[{"match_number":1,"division":1,"shirts_player1_id":1,"shirts_player2_id":2,"skins_player1_id":3,"skins_player2_id":4}]}]'::jsonb
  )),
  '{"status":"confirmed","weeks_created":1,"matches_created":1}'::jsonb, 'confirm reports what it created');
select is(
  (select array_agg(division) from matches where week_id = (select id from weeks where season_id = 9401)),
  array[1], 'confirm still writes the division');

-- append adds weeks after the last one, with byes, pods, divisions and placeholder stats.
select is(
  (select append_season_weeks(
    9402,
    '[{"week_number":3,"bye_player_ids":[5,6],"matches":[
        {"match_number":1,"pod_number":1,"division":2,"shirts_player1_id":1,"shirts_player2_id":2,"skins_player1_id":3,"skins_player2_id":4},
        {"match_number":2,"pod_number":1,"division":2,"shirts_player1_id":1,"shirts_player2_id":3,"skins_player1_id":2,"skins_player2_id":4}]},
      {"week_number":4,"bye_player_ids":[],"matches":[]}]'::jsonb
  )),
  '{"status":"appended","weeks_created":2,"matches_created":2}'::jsonb, 'append reports what it created');
select is(
  (select array_agg(week_number order by week_number) from weeks where season_id = 9402),
  array[1, 2, 3, 4], 'the new weeks follow the existing ones');
select is(
  (select array_agg(player_id order by player_id) from week_byes where week_id = (select id from weeks where season_id = 9402 and week_number = 3)),
  array[5, 6], 'append writes the week''s byes');
select is(
  (select array_agg(pod_number || ':' || division order by match_number) from matches where week_id = (select id from weeks where season_id = 9402 and week_number = 3)),
  array['1:2', '1:2'], 'append writes pod numbers and divisions');
select is(
  (select count(*)::int from player_match_stats where match_id in (select id from matches where week_id = (select id from weeks where season_id = 9402 and week_number = 3))),
  8, 'append seats four players per match');

-- A week number at or before the season's last is refused and writes nothing.
select is(
  (select append_season_weeks(9402, '[{"week_number":4,"bye_player_ids":[],"matches":[]}]'::jsonb)),
  '{"status":"week-number-conflict","last_week_number":4}'::jsonb, 'a week number that already exists is refused');
select is((select count(*)::int from weeks where season_id = 9402), 4, 'a refused append adds no weeks');

-- The new weeks must continue straight on from the last: no gap, no repeat.
select is(
  (select append_season_weeks(9402, '[{"week_number":6,"bye_player_ids":[],"matches":[]}]'::jsonb)),
  '{"status":"week-number-conflict","last_week_number":4}'::jsonb, 'a week number that leaves a gap is refused');
select is(
  (select append_season_weeks(9402, '[{"week_number":5,"bye_player_ids":[],"matches":[]},{"week_number":7,"bye_player_ids":[],"matches":[]}]'::jsonb) ->> 'status'),
  'week-number-conflict', 'a block with a gap inside it is refused');
select is(
  (select append_season_weeks(9402, '[{"week_number":5,"bye_player_ids":[],"matches":[]},{"week_number":5,"bye_player_ids":[],"matches":[]}]'::jsonb) ->> 'status'),
  'week-number-conflict', 'a repeated week number is refused');
select is(
  (select append_season_weeks(9402, '[{"week_number":6,"bye_player_ids":[],"matches":[]},{"week_number":5,"bye_player_ids":[],"matches":[]}]'::jsonb) ->> 'status'),
  'appended', 'a continuous block is accepted in any order');

-- A season with no real weeks is for confirm, not append.
select is(
  (select append_season_weeks(9403, '[{"week_number":1,"bye_player_ids":[],"matches":[]}]'::jsonb) ->> 'status'),
  'not-materialized', 'a season with no weeks is refused');
select throws_ok($$select append_season_weeks(999999, '[]'::jsonb)$$, 'P0001', null, 'an unknown season raises');

select ok(
  not has_function_privilege('anon', 'public.append_season_weeks(integer, jsonb)', 'execute')
    and not has_function_privilege('anon', 'public.insert_schedule_weeks(integer, jsonb)', 'execute'),
  'anon cannot run the append functions');

select * from finish();
rollback;
