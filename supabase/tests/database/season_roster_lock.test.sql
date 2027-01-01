begin;
select plan(5);

insert into public.players (id, name) values (9001, 'Roster One'), (9002, 'Roster Two'), (9003, 'Roster Three');
insert into public.seasons (id, name) values (9001, 'Roster Season');
update public.season_phases set status = 'UPCOMING' where season_id = 9001 and phase = 'regular';

select lives_ok(
  $$ insert into public.season_players (season_id, player_id) values (9001, 9001) $$,
  'an UPCOMING season takes roster adds'
);

update public.season_phases set status = 'ACTIVE' where season_id = 9001 and phase = 'regular';
insert into public.weeks (id, season_id, week_number, phase) values (9001, 9001, 1, 'regular');
insert into public.matches (id, week_id, match_number) values (9001, 9001, 1);

select lives_ok(
  $$ insert into public.season_players (season_id, player_id) values (9001, 9002) $$,
  'an ACTIVE season with no played match takes roster adds'
);

update public.matches set final_score = '13-7' where id = 9001;

select throws_ok(
  $$ insert into public.season_players (season_id, player_id) values (9001, 9003) $$,
  'P0001', null, 'a played match closes roster adds'
);
select throws_ok(
  $$ delete from public.season_players where season_id = 9001 and player_id = 9001 $$,
  'P0001', null, 'a played match closes roster removals'
);

update public.matches set final_score = null where id = 9001;
update public.season_phases set status = 'ARCHIVED' where season_id = 9001 and phase = 'regular';

select throws_ok(
  $$ insert into public.season_players (season_id, player_id) values (9001, 9003) $$,
  'P0001', null, 'an ARCHIVED season takes no roster adds'
);

select * from finish();
rollback;
