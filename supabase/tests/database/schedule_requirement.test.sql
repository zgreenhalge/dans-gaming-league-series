-- seasons.schedule_requirement and the generate/save_season_schedule_draft() functions that write it
-- (supabase/migrations/20261214120000_add_schedule_requirement.sql). Run with `npx supabase test db`
-- against the local stack (docs/e2e.md). Everything happens inside one transaction that rolls back,
-- so the stack's data is untouched.
begin;
select plan(17);

-- Fixtures: players 1-4 come from supabase/seed.sql.
--   9101 UPCOMING, nothing set       (default, generate and save cases)
--   9102 UPCOMING with a real week   (a materialized season: the requirement must not change)
insert into seasons (id, name, status, is_gauntlet) values
  (9101, 'pgtap requirement', 'UPCOMING', false),
  (9102, 'pgtap requirement materialized', 'UPCOMING', false);
insert into weeks (season_id, week_number) values (9102, 1);

select is((select schedule_requirement from seasons where id = 9101), 'round-robin', 'a new season requires round-robin coverage');
select throws_ok(
  $$update seasons set schedule_requirement = 'sometimes' where id = 9101$$,
  '23514', null, 'an unknown requirement is refused by the check constraint');

select hasnt_function('generate_season_schedule_draft', array['integer', 'jsonb'], 'generate has no two-argument overload');
select hasnt_function('save_season_schedule_draft', array['integer', 'jsonb'], 'save has no two-argument overload');

-- generate: a requirement is stored with the draft; omitting it leaves the stored one alone.
select is(
  (select generate_season_schedule_draft(
    9101,
    '[{"week_number":1,"bye_player_id":null,"matches":[{"match_number":1,"shirts_player1_id":1,"shirts_player2_id":2,"skins_player1_id":3,"skins_player2_id":4}]}]'::jsonb,
    'every-pair-meets'
  ) ->> 'status'),
  'ok', 'generate with a requirement succeeds');
select is((select schedule_requirement from seasons where id = 9101), 'every-pair-meets', 'generate stores the requirement');
select is((select count(*)::int from season_schedule_draft_matches where draft_week_id in (select id from season_schedule_draft_weeks where season_id = 9101)), 1, 'generate still writes the draft');

select generate_season_schedule_draft(
  9101,
  '[{"week_number":1,"bye_player_id":null,"matches":[{"match_number":1,"shirts_player1_id":1,"shirts_player2_id":2,"skins_player1_id":3,"skins_player2_id":4}]}]'::jsonb
);
select is((select schedule_requirement from seasons where id = 9101), 'every-pair-meets', 'generate without a requirement leaves the stored one');

-- save: same contract.
select save_season_schedule_draft(
  9101,
  '[{"week_number":1,"bye_player_id":null,"matches":[{"match_number":1,"shirts_player1_id":1,"shirts_player2_id":3,"skins_player1_id":2,"skins_player2_id":4}]}]'::jsonb,
  'none'
);
select is((select schedule_requirement from seasons where id = 9101), 'none', 'save stores the requirement');
select is(
  (select shirts_player2_id from season_schedule_draft_matches where draft_week_id in (select id from season_schedule_draft_weeks where season_id = 9101)),
  3, 'save still rewrites the draft');

select save_season_schedule_draft(
  9101,
  '[{"week_number":1,"bye_player_id":null,"matches":[{"match_number":1,"shirts_player1_id":1,"shirts_player2_id":3,"skins_player1_id":2,"skins_player2_id":4}]}]'::jsonb
);
select is((select schedule_requirement from seasons where id = 9101), 'none', 'save without a requirement leaves the stored one');

-- An unknown requirement is refused by both functions and leaves the draft as it was.
select throws_ok(
  $$select generate_season_schedule_draft(9101, '[]'::jsonb, 'bogus')$$,
  '23514', null, 'generate refuses an unknown requirement');
select throws_ok(
  $$select save_season_schedule_draft(9101, '[]'::jsonb, 'bogus')$$,
  '23514', null, 'save refuses an unknown requirement');
select is(
  (select count(*)::int from season_schedule_draft_matches where draft_week_id in (select id from season_schedule_draft_weeks where season_id = 9101)),
  1, 'a refused generate leaves the existing draft in place');

-- A materialized season refuses both, and its requirement stays.
select is(
  (select generate_season_schedule_draft(9102, '[]'::jsonb, 'none') ->> 'status'),
  'already-materialized', 'generate refuses a materialized season');
select is(
  (select save_season_schedule_draft(9102, '[]'::jsonb, 'none') ->> 'status'),
  'already-materialized', 'save refuses a materialized season');
select is((select schedule_requirement from seasons where id = 9102), 'round-robin', 'a refused call leaves the requirement unchanged');

select * from finish();
rollback;
