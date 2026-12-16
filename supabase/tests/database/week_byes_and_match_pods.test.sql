-- week_byes, season_schedule_draft_byes and matches/season_schedule_draft_matches.pod_number, as
-- written by generate/save/confirm_season_schedule_draft()
-- (supabase/migrations/20261215120000_add_week_byes_and_match_pods.sql). Run with
-- `npx supabase test db` against the local stack (docs/e2e.md). Everything happens inside one
-- transaction that rolls back, so the stack's data is untouched.
begin;
select plan(24);

-- Fixtures: players 1-7 come from supabase/seed.sql.
--   9201 UPCOMING season the functions run against
--   9202 UPCOMING season with a real week (refused: already-materialized)
insert into seasons (id, name, status, is_gauntlet) values
  (9201, 'pgtap byes', 'UPCOMING', false),
  (9202, 'pgtap byes materialized', 'UPCOMING', false);
insert into weeks (id, season_id, week_number) values (92002, 9202, 1);

select ok((select relrowsecurity from pg_class where oid = 'public.week_byes'::regclass), 'week_byes has row level security');
select ok((select relrowsecurity from pg_class where oid = 'public.season_schedule_draft_byes'::regclass), 'season_schedule_draft_byes has row level security');
select hasnt_column('weeks', 'bye_player_id', 'weeks no longer has a single bye column');
select hasnt_column('season_schedule_draft_weeks', 'bye_player_id', 'draft weeks no longer have a single bye column');

-- generate: week 1 has three byes and one pod of two matches; week 2 has no byes and a plain match.
select is(
  (select generate_season_schedule_draft(
    9201,
    '[
      {"week_number":1,"bye_player_ids":[5,6,7],"matches":[
        {"match_number":1,"pod_number":1,"shirts_player1_id":1,"shirts_player2_id":2,"skins_player1_id":3,"skins_player2_id":4},
        {"match_number":2,"pod_number":1,"shirts_player1_id":1,"shirts_player2_id":3,"skins_player1_id":2,"skins_player2_id":4}]},
      {"week_number":2,"bye_player_ids":[],"matches":[
        {"match_number":1,"shirts_player1_id":1,"shirts_player2_id":2,"skins_player1_id":3,"skins_player2_id":4}]}
    ]'::jsonb
  ) ->> 'status'),
  'ok', 'generate accepts several byes and pod numbers');
select is(
  (select array_agg(player_id order by player_id) from season_schedule_draft_byes
    where draft_week_id = (select id from season_schedule_draft_weeks where season_id = 9201 and week_number = 1)),
  array[5, 6, 7], 'generate stores every bye of a week');
select is(
  (select count(*)::int from season_schedule_draft_byes
    where draft_week_id = (select id from season_schedule_draft_weeks where season_id = 9201 and week_number = 2)),
  0, 'a week with no byes gets no bye rows');
select is(
  (select array_agg(pod_number order by match_number) from season_schedule_draft_matches
    where draft_week_id = (select id from season_schedule_draft_weeks where season_id = 9201 and week_number = 1)),
  array[1, 1], 'generate stores a pod number on each pod match');
select is(
  (select pod_number from season_schedule_draft_matches
    where draft_week_id = (select id from season_schedule_draft_weeks where season_id = 9201 and week_number = 2)),
  null, 'a plain match has no pod number');
select throws_ok(
  $$select generate_season_schedule_draft(9201, '[{"week_number":1,"bye_player_ids":[5,5],"matches":[]}]'::jsonb)$$,
  '23505', null, 'a player listed twice as a bye in one week is refused');
select throws_ok(
  $$select generate_season_schedule_draft(9201, '[{"week_number":1,"bye_player_ids":[],"matches":[{"match_number":1,"pod_number":0,"shirts_player1_id":1,"shirts_player2_id":2,"skins_player1_id":3,"skins_player2_id":4}]}]'::jsonb)$$,
  '23514', null, 'a pod number below 1 is refused');

-- Regenerating replaces the byes with the draft.
select generate_season_schedule_draft(
  9201,
  '[{"week_number":1,"bye_player_ids":[7],"matches":[{"match_number":1,"shirts_player1_id":1,"shirts_player2_id":2,"skins_player1_id":3,"skins_player2_id":4}]}]'::jsonb
);
select is(
  (select array_agg(player_id) from season_schedule_draft_byes
    where draft_week_id in (select id from season_schedule_draft_weeks where season_id = 9201)),
  array[7], 'regenerating leaves only the new draft''s byes');

-- save: replaces a week's byes and rewrites pod numbers.
select save_season_schedule_draft(
  9201,
  '[{"week_number":1,"bye_player_ids":[5,6],"matches":[{"match_number":1,"pod_number":2,"shirts_player1_id":1,"shirts_player2_id":2,"skins_player1_id":3,"skins_player2_id":4}]}]'::jsonb
);
select is(
  (select array_agg(player_id order by player_id) from season_schedule_draft_byes
    where draft_week_id in (select id from season_schedule_draft_weeks where season_id = 9201)),
  array[5, 6], 'save replaces the week''s byes');
select is(
  (select pod_number from season_schedule_draft_matches
    where draft_week_id in (select id from season_schedule_draft_weeks where season_id = 9201)),
  2, 'save rewrites the pod number');
select save_season_schedule_draft(
  9201,
  '[{"week_number":1,"bye_player_ids":[],"matches":[{"match_number":1,"shirts_player1_id":1,"shirts_player2_id":2,"skins_player1_id":3,"skins_player2_id":4}]}]'::jsonb
);
select is(
  (select count(*)::int from season_schedule_draft_byes
    where draft_week_id in (select id from season_schedule_draft_weeks where season_id = 9201)),
  0, 'saving a week with no byes clears them');
select is(
  (select pod_number from season_schedule_draft_matches
    where draft_week_id in (select id from season_schedule_draft_weeks where season_id = 9201)),
  null, 'saving a match with no pod number clears it');

-- confirm: byes and pod numbers carry into the real week and matches.
select is(
  (select confirm_season_schedule_draft(
    9201,
    '[{"week_number":1,"bye_player_ids":[5,6,7],"matches":[
        {"match_number":1,"pod_number":1,"shirts_player1_id":1,"shirts_player2_id":2,"skins_player1_id":3,"skins_player2_id":4},
        {"match_number":2,"pod_number":1,"shirts_player1_id":1,"shirts_player2_id":3,"skins_player1_id":2,"skins_player2_id":4}]}]'::jsonb
  ) ->> 'status'),
  'confirmed', 'confirm succeeds');
select is(
  (select array_agg(player_id order by player_id) from week_byes where week_id = (select id from weeks where season_id = 9201)),
  array[5, 6, 7], 'confirm writes every bye to week_byes');
select is(
  (select array_agg(pod_number order by match_number) from matches where week_id = (select id from weeks where season_id = 9201)),
  array[1, 1], 'confirm writes the pod numbers to matches');
select is(
  (select count(*)::int from player_match_stats where match_id in (select id from matches where week_id = (select id from weeks where season_id = 9201))),
  8, 'confirm still seats four players per match');

-- A materialized season refuses generate and save without touching its byes.
select is(
  (select generate_season_schedule_draft(9202, '[{"week_number":1,"bye_player_ids":[1],"matches":[]}]'::jsonb) ->> 'status'),
  'already-materialized', 'generate refuses a materialized season');
select is((select count(*)::int from season_schedule_draft_byes where draft_week_id in (select id from season_schedule_draft_weeks where season_id = 9202)), 0, 'a refused generate writes no byes');

-- Rolling the schedule back removes the real week's byes with the week.
select rollback_season_schedule_draft(9201);
select is((select count(*)::int from week_byes where week_id in (select id from weeks where season_id = 9201)), 0, 'rollback removes the week''s byes with it');
select is((select count(*)::int from week_byes), 0, 'no orphan bye rows remain');

select * from finish();
rollback;
