-- rollback_season_schedule_draft() keeps a staged season's planned stages in step with the weeks it
-- leaves (supabase/migrations/20261221120000_rollback_trims_format_stages.sql). Run with
-- `npx supabase test db` against the local stack (docs/e2e.md). Everything happens inside one
-- transaction that rolls back, so the stack's data is untouched.
begin;
select plan(7);

-- Fixtures, every season planned as stages of 2 + 2 weeks (none for 9435). Week w of season s is id
-- s*10 + w; a week with a scored match is played and survives the rollback.
--   9431 weeks 1-2 played, 3-4 not          → stage 2 goes
--   9432 no week played                     → back to the first stage, which the draft holds
--   9433 weeks 1, 2 and 4 played, 3 not     → stage 2 has a gap, so it goes
--   9434 every week played                  → nothing changes
--   9435 weeks 1-2 played, 3-4 not, no stored format → stays without one
insert into seasons (id, name) values
  (9431, 'pgtap rollback stage 2'),
  (9432, 'pgtap rollback all'),
  (9433, 'pgtap rollback gap'),
  (9434, 'pgtap rollback none'),
  (9435, 'pgtap rollback unstaged');
update season_phases set status = 'ACTIVE', format_stage_weeks = array[2, 2] where season_id = 9431 and phase = 'regular';
update season_phases set status = 'ACTIVE', format_stage_weeks = array[2, 2] where season_id = 9432 and phase = 'regular';
update season_phases set status = 'ACTIVE', format_stage_weeks = array[2, 2] where season_id = 9433 and phase = 'regular';
update season_phases set status = 'ACTIVE', format_stage_weeks = array[2, 2] where season_id = 9434 and phase = 'regular';
update season_phases set status = 'ACTIVE' where season_id = 9435 and phase = 'regular';
insert into weeks (id, season_id, week_number)
select s * 10 + w, s, w from generate_series(9431, 9435) as s, generate_series(1, 4) as w;
insert into matches (id, week_id, match_number, final_score)
select week_id, week_id, 1, case when played then '13-9' end
from (values
  (94311, true), (94312, true), (94313, false), (94314, false),
  (94321, false), (94322, false), (94323, false), (94324, false),
  (94331, true), (94332, true), (94333, false), (94334, true),
  (94341, true), (94342, true), (94343, true), (94344, true),
  (94351, true), (94352, true), (94353, false), (94354, false)
) as m(week_id, played);

select is((select rollback_season_schedule_draft(9431) ->> 'weeks_deleted'), '2', 'the unplayed stage''s weeks are deleted');
select is((select format_stage_weeks from season_phases where phase = 'regular' and season_id = 9431), array[2], 'a stage whose weeks are gone is no longer planned');

select rollback_season_schedule_draft(9432);
select is((select format_stage_weeks from season_phases where phase = 'regular' and season_id = 9432), array[2], 'with no stage left whole, the first stage stays planned');

select rollback_season_schedule_draft(9433);
select is((select format_stage_weeks from season_phases where phase = 'regular' and season_id = 9433), array[2], 'a stage with a gap is no longer planned');

select rollback_season_schedule_draft(9434);
select is((select format_stage_weeks from season_phases where phase = 'regular' and season_id = 9434), array[2, 2], 'a rollback that deletes nothing keeps every stage');

select rollback_season_schedule_draft(9435);
select is((select format_stage_weeks from season_phases where phase = 'regular' and season_id = 9435), null, 'a season without a stored format stays without one');

select ok(
  not has_function_privilege('anon', 'public.rollback_season_schedule_draft(integer)', 'execute'),
  'anon cannot run the rollback');

select * from finish();
rollback;
