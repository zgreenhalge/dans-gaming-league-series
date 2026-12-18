-- seasons.format_settings (supabase/migrations/20261220120000_add_season_format_settings.sql): a
-- nullable jsonb column that a season starts without. Run with `npx supabase test db` against the
-- local stack (docs/e2e.md). Everything happens inside one transaction that rolls back, so the
-- stack's data is untouched.
begin;
select plan(4);

insert into seasons (id, name, status, is_gauntlet) values (9401, 'pgtap format settings', 'UPCOMING', false);

select col_type_is('seasons', 'format_settings', 'jsonb', 'format_settings is jsonb');
select col_is_null('seasons', 'format_settings', 'format_settings is nullable');
select is((select format_settings from seasons where id = 9401), null, 'a season starts without settings');

update seasons set format_settings = '{"weeks": 8, "stages": 2}'::jsonb where id = 9401;
select is((select format_settings->>'stages' from seasons where id = 9401), '2', 'a season stores its settings');

select * from finish();
rollback;
