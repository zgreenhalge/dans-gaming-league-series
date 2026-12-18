-- matches/season_schedule_draft_matches.division, as written by generate/save/confirm_season_schedule_draft()
-- (supabase/migrations/20261217120000_add_match_division.sql). Run with `npx supabase test db`
-- against the local stack (docs/e2e.md). Everything happens inside one transaction that rolls back,
-- so the stack's data is untouched.
begin;
select plan(8);

-- Fixtures: players 1-7 come from supabase/seed.sql; 9301 is an UPCOMING season.
insert into seasons (id, name, status, is_gauntlet) values (9301, 'pgtap divisions', 'UPCOMING', false);

select has_column('matches', 'division', 'matches has a division column');
select has_column('season_schedule_draft_matches', 'division', 'draft matches have a division column');

select generate_season_schedule_draft(
  9301,
  '[{"week_number":1,"bye_player_ids":[],"matches":[
      {"match_number":1,"division":1,"shirts_player1_id":1,"shirts_player2_id":2,"skins_player1_id":3,"skins_player2_id":4},
      {"match_number":2,"division":2,"shirts_player1_id":5,"shirts_player2_id":6,"skins_player1_id":7,"skins_player2_id":1},
      {"match_number":3,"shirts_player1_id":1,"shirts_player2_id":2,"skins_player1_id":3,"skins_player2_id":4}]}]'::jsonb
);
select is(
  (select array_agg(division order by match_number) from season_schedule_draft_matches
    where draft_week_id in (select id from season_schedule_draft_weeks where season_id = 9301)),
  array[1, 2, null]::integer[], 'generate stores each match''s division, and none for a match without one');
select throws_ok(
  $$select generate_season_schedule_draft(9301, '[{"week_number":1,"bye_player_ids":[],"matches":[{"match_number":1,"division":0,"shirts_player1_id":1,"shirts_player2_id":2,"skins_player1_id":3,"skins_player2_id":4}]}]'::jsonb)$$,
  '23514', null, 'a division below 1 is refused');

-- Regenerate (the refused call rolled back inside its own statement), then save rewrites divisions.
select generate_season_schedule_draft(
  9301,
  '[{"week_number":1,"bye_player_ids":[],"matches":[{"match_number":1,"division":1,"shirts_player1_id":1,"shirts_player2_id":2,"skins_player1_id":3,"skins_player2_id":4}]}]'::jsonb
);
select save_season_schedule_draft(
  9301,
  '[{"week_number":1,"bye_player_ids":[],"matches":[{"match_number":1,"division":2,"shirts_player1_id":1,"shirts_player2_id":2,"skins_player1_id":3,"skins_player2_id":4}]}]'::jsonb
);
select is(
  (select division from season_schedule_draft_matches where draft_week_id in (select id from season_schedule_draft_weeks where season_id = 9301)),
  2, 'save rewrites the division');
select save_season_schedule_draft(
  9301,
  '[{"week_number":1,"bye_player_ids":[],"matches":[{"match_number":1,"shirts_player1_id":1,"shirts_player2_id":2,"skins_player1_id":3,"skins_player2_id":4}]}]'::jsonb
);
select is(
  (select division from season_schedule_draft_matches where draft_week_id in (select id from season_schedule_draft_weeks where season_id = 9301)),
  null, 'saving a match with no division clears it');

select is(
  (select confirm_season_schedule_draft(
    9301,
    '[{"week_number":1,"bye_player_ids":[],"matches":[
        {"match_number":1,"division":1,"shirts_player1_id":1,"shirts_player2_id":2,"skins_player1_id":3,"skins_player2_id":4},
        {"match_number":2,"shirts_player1_id":5,"shirts_player2_id":6,"skins_player1_id":7,"skins_player2_id":1}]}]'::jsonb
  ) ->> 'status'),
  'confirmed', 'confirm succeeds');
select is(
  (select array_agg(division order by match_number) from matches where week_id = (select id from weeks where season_id = 9301)),
  array[1, null]::integer[], 'confirm writes the divisions to matches');

select * from finish();
rollback;
