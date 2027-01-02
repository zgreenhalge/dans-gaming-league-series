-- `season_phases` (supabase/migrations/20261225120000_add_season_phases.sql): every season has a
-- regular phase, a week belongs to one phase, and the regular season's schedule functions leave the
-- playoffs' weeks alone. Run with `npm run db:test` against the local stack (docs/e2e.md). Everything
-- happens inside one transaction that rolls back, so the stack's data is untouched.
begin;
select plan(20);

insert into seasons (id, name) values (9601, 'pgtap phases');

select ok((select relrowsecurity from pg_class where oid = 'public.season_phases'::regclass), 'season_phases has row level security');
select is(
  (select status::text || ':' || veto_format || ':' || target_win_rounds from season_phases where season_id = 9601 and phase = 'regular'),
  'UPCOMING:regular:13', 'a new season has an upcoming regular phase');
select throws_ok(
  $$update season_phases set veto_format = 'snake-draft' where season_id = 9601$$,
  '23514', null, 'an unknown veto format is refused by the check constraint');
select throws_ok(
  $$insert into season_phases (season_id, phase) values (9601, 'preseason')$$,
  '23514', null, 'an unknown phase is refused');
select throws_ok(
  $$insert into weeks (season_id, week_number, phase) values (9601, 1, 'playoffs')$$,
  '23503', null, 'a week needs its season to have the phase');

insert into season_phases (season_id, phase, status) values (9601, 'playoffs', 'ACTIVE');
select lives_ok(
  $$insert into weeks (id, season_id, week_number, phase) values (96011, 9601, 1, 'regular'), (96012, 9601, 1, 'playoffs'), (96013, 9601, 2, 'playoffs')$$,
  'both phases number their weeks from one');
select throws_ok(
  $$insert into weeks (season_id, week_number, phase) values (9601, 1, 'playoffs')$$,
  '23505', null, 'a phase has one week of each number');

select lives_ok(
  $$insert into matches (week_id, match_number, is_playoff_game) values (96011, 1, false), (96012, 1, true)$$,
  'a match flagged for its week''s phase is accepted');
select throws_ok(
  $$insert into matches (week_id, match_number, is_playoff_game) values (96012, 2, false)$$,
  '23514', null, 'a playoffs week refuses an unflagged match');
select throws_ok(
  $$update matches set is_playoff_game = true where week_id = 96011$$,
  '23514', null, 'a regular week''s match cannot be flagged as playoffs');
select throws_ok(
  $$update matches set is_playoff_game = null where week_id = 96011$$,
  '23514', null, 'a league match cannot lose its flag');
select throws_ok(
  $$update matches set week_id = 96013 where week_id = 96011$$,
  '23514', null, 'a match cannot move to the other phase keeping its flag');
select throws_ok(
  $$update weeks set phase = 'playoffs', week_number = 9 where id = 96011$$,
  '23514', null, 'a week with matches cannot change phase');
delete from matches where week_id in (96011, 96012);

select is(append_season_weeks(9601, '[{"week_number": 2, "matches": []}]'::jsonb)->>'status', 'appended', 'append numbers from the last regular week');
select is(rollback_season_schedule_draft(9601)->>'weeks_deleted', '2', 'rollback deletes the unplayed regular weeks');
select is((select count(*)::int from weeks where season_id = 9601 and phase = 'playoffs'), 2, 'rollback keeps the playoffs weeks');
select is(append_season_weeks(9601, '[{"week_number": 3, "matches": []}]'::jsonb)->>'status', 'not-materialized', 'playoffs weeks alone are no schedule');

select throws_ok($$select delete_upcoming_season(9601)$$, 'P0001', 'season-not-upcoming', 'a season with playoffs is not deletable');
delete from weeks where season_id = 9601;
delete from season_phases where season_id = 9601 and phase = 'playoffs';
select lives_ok($$select delete_upcoming_season(9601)$$, 'an upcoming season without a schedule is deleted');
select is((select count(*)::int from season_phases where season_id = 9601), 0, 'its phases go with it');

select * from finish();
rollback;
