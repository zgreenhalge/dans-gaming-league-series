begin;
select plan(16);

insert into public.players (id, name) values (9001, 'Void One'), (9002, 'Void Two'), (9003, 'Void Three');
insert into public.seasons (id, name) values (9001, 'Void Season');
update public.season_phases set status = 'UPCOMING' where season_id = 9001 and phase = 'regular';
insert into public.season_players (season_id, player_id) values (9001, 9001), (9001, 9002);

-- A confirmed schedule, a draft and a gauntlet pod pointing at a playoffs week.
insert into public.season_phases (season_id, phase) values (9001, 'playoffs');
insert into public.weeks (id, season_id, week_number, phase) values (9001, 9001, 1, 'regular'), (9002, 9001, 1, 'playoffs');
insert into public.matches (id, week_id, match_number, is_playoff_game) values (9001, 9001, 1, false);
insert into public.season_schedule_draft_weeks (season_id, week_number) values (9001, 1);
insert into public.ops_errors (entity_type, entity_id, operation, message) values ('match', 9001, 'discord_thread_create', 'boom');
insert into public.gauntlet_pods (season_id, round_number, pod_index, advance_rule, is_final, week_id)
values (9001, 1, 1, 'single', true, 9002);

select is(
  public.change_season_roster(9001, 9003, true, true)->>'status',
  'closed',
  'a player cannot join once signups are closed'
);
select is(
  public.change_season_roster(9001, 9001, true)->>'status',
  'unchanged',
  'adding a player already on the roster changes nothing'
);
select is((select count(*)::int from public.matches where week_id = 9001), 1, 'an unchanged roster keeps the schedule');

update public.matches set final_score = '13-7' where id = 9001;

select is(public.change_season_roster(9001, 9001, false)->>'status', 'live', 'a live season keeps its roster');
select is(
  public.change_season_roster(9001, 9003, true)->>'status',
  'live',
  'a live season takes no add without voiding its played matches'
);
select is(
  public.change_season_roster(9001, 9001, false, false, true),
  '{"status": "changed", "played_voided": 1}'::jsonb,
  'a voiding removal takes a player off a live season'
);
select is(
  (select count(*)::int from public.weeks where season_id = 9001)
    + (select count(*)::int from public.matches where id = 9001)
    + (select count(*)::int from public.gauntlet_pods where season_id = 9001)
    + (select count(*)::int from public.season_schedule_draft_weeks where season_id = 9001),
  0,
  'the schedule, draft and bracket are gone'
);
select ok(
  (select bool_and(dismissed_at is not null) from public.ops_errors where entity_type = 'match' and entity_id = 9001),
  'errors about the deleted matches are dismissed'
);
select is(
  (select array_agg(phase || ':' || status) from public.season_phases where season_id = 9001),
  array['regular:LOCKED'],
  'the season is back to signups locked, with no playoffs phase'
);
select is(
  (select array_agg(player_id) from public.season_players where season_id = 9001),
  array[9002],
  'the player is off the roster'
);

insert into public.season_schedule_draft_weeks (season_id, week_number) values (9001, 1);
select is(public.change_season_roster(9001, 9003, true)->>'status', 'changed', 'an admin add goes through before the first game');
select is((select count(*)::int from public.season_schedule_draft_weeks where season_id = 9001), 0, 'an add voids the draft');

update public.season_phases set status = 'ACTIVE' where season_id = 9001 and phase = 'regular';
select is(
  public.change_season_roster(9001, 9001, true, false, true)->>'status',
  'changed',
  'a voiding add puts a player on a live season'
);

update public.season_phases set status = 'ARCHIVED' where season_id = 9001 and phase = 'regular';
select is(
  public.change_season_roster(9001, 9002, false, false, true)->>'status',
  'complete',
  'a finished season keeps its roster'
);

select is(
  public.change_season_roster(9001, 9002, true)->>'status',
  'complete',
  'a finished season refuses even a change that would do nothing'
);

select ok(
  not has_function_privilege('anon', 'public.change_season_roster(integer, integer, boolean, boolean, boolean)', 'execute'),
  'anon cannot change a roster'
);

select * from finish();
rollback;
