-- schedule_one_shot_post() and schedule_match_reminder()
-- (supabase/migrations/20261118120000_match_reminder_on_one_shot_post.sql).
-- Run with `npx supabase test db` against the local stack (docs/e2e.md). Everything happens inside
-- one transaction that rolls back, so the stack's data, cron jobs and Vault are untouched.
begin;
select plan(19);

delete from vault.secrets where name = 'cron_secret';
delete from ops_errors where entity_type = 'match' and entity_id = 9001;
delete from net.http_request_queue;

-- Without the Vault secret: a future time queues nothing and reports false.
select is(public.schedule_one_shot_post('test_job', '/api/cron/x', '{"id":1}', now() + interval '2 hours'), false,
  'a missing Vault secret reports false');
select is((select count(*) from cron.job where jobname = 'test_job'), 0::bigint, 'and queues no job');

select vault.create_secret('test-secret', 'cron_secret');

-- A future time queues one job that POSTs the path and unschedules itself.
select is(public.schedule_one_shot_post('test_job', '/api/cron/x', '{"id":1}', now() + interval '2 hours'), true, 'a future time is queued');
select is((select count(*) from cron.job where jobname = 'test_job'), 1::bigint, 'one job is queued');
select ok((select command from cron.job where jobname = 'test_job') like '%/api/cron/x%'
  and (select command from cron.job where jobname = 'test_job') like '%cron.unschedule(''test_job'')%',
  'the job POSTs the path and unschedules itself');

-- A name queued again is replaced, and a due or null time cancels it without queueing.
select public.schedule_one_shot_post('test_job', '/api/cron/x', '{"id":1}', now() + interval '3 hours');
select is((select count(*) from cron.job where jobname = 'test_job'), 1::bigint, 'queuing a name again replaces its job');
select is(public.schedule_one_shot_post('test_job', '/api/cron/x', '{"id":1}', now() - interval '1 minute'), true, 'a due time succeeds');
select is((select count(*) from cron.job where jobname = 'test_job'), 0::bigint, 'and cancels the queued job');
select public.schedule_one_shot_post('test_job', '/api/cron/x', '{"id":1}', now() + interval '2 hours');
select is(public.schedule_one_shot_post('test_job', '/api/cron/x', '{"id":1}', null), true, 'a null time succeeds');
select is((select count(*) from cron.job where jobname = 'test_job'), 0::bigint, 'and cancels the queued job');

-- A match reminder: queued an hour before the match, marked unsent, cancelled by a null time.
insert into scrim_nights (id, starts_at) values (9001, now());
insert into matches (id, match_number, scrim_night_id, scrim_side_choice) values (9001, 1, 9001, 'random');
insert into match_discord_state (match_id, reminder_sent_at) values (9001, now());

select is(public.schedule_match_reminder(9001, now() + interval '3 hours'), true, 'a match reminder is queued');
select is((select count(*) from cron.job where jobname = 'match_reminder_9001'), 1::bigint, 'as one job');
select is((select reminder_sent_at is null from match_discord_state where match_id = 9001), true, 'and marked unsent');
select is(public.schedule_match_reminder(9001, null), true, 'a null time succeeds');
select is((select count(*) from cron.job where jobname = 'match_reminder_9001'), 0::bigint, 'and cancels the job');

-- A reminder time already due is POSTed at once and queues nothing.
select public.schedule_match_reminder(9001, now() + interval '30 minutes');
select is((select count(*) from cron.job where jobname = 'match_reminder_9001'), 0::bigint, 'a due reminder queues no job');
select is((select count(*) from net.http_request_queue where url like '%/api/cron/match-reminder'), 1::bigint, 'and is POSTed at once');

-- A missing Vault secret records the schedule error and reports false.
delete from vault.secrets where name = 'cron_secret';
select is(public.schedule_match_reminder(9001, now() + interval '3 hours'), false, 'a missing Vault secret reports false');
select is((select count(*) from ops_errors where entity_type = 'match' and entity_id = 9001 and operation = 'discord_schedule_reminder' and dismissed_at is null), 1::bigint, 'and records discord_schedule_reminder');

select * from finish();
rollback;
