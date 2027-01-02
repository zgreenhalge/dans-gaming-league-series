-- Phase states (supabase/migrations/20270103110000_season_phase_states.sql): matches move their
-- phase forward, and set_season_signups_lock() closes and reopens signups.
-- Run with `npx supabase test db` against the local stack (docs/e2e.md). Everything happens inside
-- one transaction that rolls back, so the stack's data is untouched.
begin;
select plan(13);

insert into public.seasons (id, name) values (9701, 'pgtap phase states');
insert into public.season_phases (season_id, phase, veto_format) values (9701, 'playoffs', 'gauntlet');

create function pg_temp.status_of(p_phase text) returns text language sql as
  $$ select status::text from public.season_phases where season_id = 9701 and phase = p_phase $$;

select is(public.set_season_signups_lock(9701, true)->>'status', 'ok', 'signups lock');
select is(pg_temp.status_of('regular'), 'LOCKED', 'a locked season is LOCKED');
select is(public.set_season_signups_lock(9701, false)->>'status', 'ok', 'signups reopen with no schedule');

insert into public.weeks (id, season_id, week_number, phase) values
  (9701, 9701, 1, 'regular'), (9702, 9701, 1, 'playoffs');
insert into public.matches (id, week_id, match_number) values (9701, 9701, 1);
select is(pg_temp.status_of('regular'), 'LOCKED', 'a scheduled match locks its phase');
select is(pg_temp.status_of('playoffs'), 'UPCOMING', 'and leaves the other phase alone');
select is(public.set_season_signups_lock(9701, false)->>'status', 'schedule-confirmed',
  'signups stay closed once the schedule is confirmed');

update public.matches set final_score = '13-7' where id = 9701;
select is(pg_temp.status_of('regular'), 'ACTIVE', 'a played match activates its phase');
select is(public.set_season_signups_lock(9701, true)->>'status', 'started', 'a played season takes no signup change');

insert into public.matches (id, week_id, match_number, is_playoff_game) values (9702, 9702, 1, true);
select is(pg_temp.status_of('playoffs'), 'LOCKED', 'a seeded gauntlet is LOCKED');
update public.matches set final_score = '13-7' where id = 9702;
select is(pg_temp.status_of('playoffs'), 'ACTIVE', 'a played gauntlet match activates the gauntlet');

update public.season_phases set status = 'ARCHIVED' where season_id = 9701 and phase = 'regular';
update public.matches set final_score = '13-9' where id = 9701;
select is(pg_temp.status_of('regular'), 'ARCHIVED', 'a corrected score leaves an ARCHIVED phase alone');

select is(public.set_season_signups_lock(9999, true)->>'status', 'not-found', 'a missing season is refused');

-- A deferred bump leaves the flag unset until commit; an immediate one holds the `data_version` row
-- lock from here on.
select isnt(coalesce(current_setting('app.data_version_bumped', true), ''), 'on',
  'no write above has bumped data_version before commit');

select * from finish();
rollback;
