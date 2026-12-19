-- seasons.veto_format (supabase/migrations/20261223120000_add_season_veto_format.sql). Run with
-- `npx supabase test db` against the local stack (docs/e2e.md). Everything happens inside one
-- transaction that rolls back, so the stack's data is untouched.
begin;
select plan(5);

insert into seasons (id, name, status, is_gauntlet) values (9301, 'pgtap veto format', 'UPCOMING', false);

select is((select veto_format from seasons where id = 9301), 'regular', 'a new season uses the regular veto format');
select lives_ok(
  $$update seasons set veto_format = 'gauntlet' where id = 9301$$,
  'a season can use any known format, whatever its kind');
select is((select veto_format from seasons where id = 9301), 'gauntlet', 'the format is stored');
select throws_ok(
  $$update seasons set veto_format = 'snake-draft' where id = 9301$$,
  '23514', null, 'an unknown format is refused by the check constraint');
select is(
  (select count(*)::int from seasons where is_gauntlet and veto_format <> 'gauntlet'),
  0, 'every gauntlet season already in the database uses the gauntlet format');

select * from finish();
rollback;
