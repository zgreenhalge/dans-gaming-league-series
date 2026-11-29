-- `schedule_one_shot_post()` is the one scheduler for the app's pg_cron jobs. A null or already-due
-- `p_fire_at` queues nothing and succeeds (after replacing any job of that name, so a null cancels the
-- job); a time still ahead queues a one-shot job for the first whole minute at or after it, `POST`s
-- `p_path` with `p_body` and a `CRON_SECRET` bearer token, then unschedules itself (cron has no year
-- field, so it would otherwise recur annually). Returns true when the job is queued or none is due,
-- false when scheduling stopped early because the `cron_secret` Vault secret is missing.
--
-- The job re-reads the Vault secret when it fires rather than embedding it in the command, so a
-- CRON_SECRET rotation is picked up and the token never sits in cron.job.command.
create or replace function public.schedule_one_shot_post(
  p_job_name text,
  p_path text,
  p_body jsonb,
  p_fire_at timestamptz
)
returns boolean
language plpgsql
security definer
set search_path = ''
as $function$
declare
  v_site_url text := 'https://dans-gaming-league-series.vercel.app'; -- keep in sync with SITE_URL (src/lib/seo/site.ts)
  v_fire_minute timestamptz := date_trunc('minute', p_fire_at + interval '1 minute' - interval '1 microsecond');
begin
  begin
    perform cron.unschedule(p_job_name);
  exception when others then
    null; -- no job of this name queued yet — expected on first schedule
  end;

  if p_fire_at is null or p_fire_at <= now() then
    return true;
  end if;

  if not exists (select 1 from vault.decrypted_secrets where name = 'cron_secret') then
    return false;
  end if;

  -- 5-field cron expression for that one minute this year ("MI HH24 DD MM *").
  perform cron.schedule(
    p_job_name,
    to_char(v_fire_minute at time zone 'utc', 'MI HH24 DD MM') || ' *',
    format(
      $sql$
      select net.http_post(
        url := %L,
        headers := jsonb_build_object('Content-Type', 'application/json', 'Authorization',
          'Bearer ' || (select decrypted_secret from vault.decrypted_secrets where name = 'cron_secret' limit 1)),
        body := %L::jsonb
      );
      select cron.unschedule(%L);
      $sql$,
      v_site_url || p_path,
      p_body::text,
      p_job_name
    )
  );
  return true;
end;
$function$;

-- A match's "1 hour out" reminder is one such job (`match_reminder_<id>`, fired at
-- `p_scheduled_at - 1 hour`, null cancels it). What is specific to a match stays here: the reminder is
-- marked unsent (`match_discord_state.reminder_sent_at`), a missing `cron_secret` Vault secret is
-- recorded under 'discord_schedule_reminder' (distinct from notifyMatchReminder()'s
-- 'discord_notify_reminder': failing to *schedule* the reminder and failing to *deliver* it are
-- different problems, and ops_errors keys by (entity_type, entity_id, operation) so one's success
-- can't clear the other's live error), and a reminder time already due is POSTed straight away, since
-- the generic scheduler queues nothing for one.
--
-- Returns true when the reminder is queued, posted, or cancelled; false when the Vault secret is missing.
create or replace function public.schedule_match_reminder(
  p_match_id integer,
  p_scheduled_at timestamptz
)
returns boolean
language plpgsql
security definer
set search_path = ''
as $function$
declare
  v_site_url text := 'https://dans-gaming-league-series.vercel.app'; -- keep in sync with SITE_URL (src/lib/seo/site.ts)
  v_reminder_at timestamptz := p_scheduled_at - interval '1 hour';
  v_ok boolean;
  v_cron_secret text;
begin
  insert into public.match_discord_state (match_id, reminder_sent_at)
  values (p_match_id, null)
  on conflict (match_id) do update set reminder_sent_at = null;

  -- Replaces the match's queued job; queues a new one only for a reminder time still ahead. False
  -- means the Vault secret is missing.
  v_ok := public.schedule_one_shot_post(
    format('match_reminder_%s', p_match_id),
    '/api/cron/match-reminder',
    jsonb_build_object('matchId', p_match_id),
    v_reminder_at
  );

  if p_scheduled_at is null then
    return true; -- unscheduled — nothing further to do
  end if;

  -- A reminder time already due is POSTed now; that needs the secret, which the scheduler did not read.
  if v_ok and v_reminder_at <= now() then
    select decrypted_secret into v_cron_secret
    from vault.decrypted_secrets
    where name = 'cron_secret'
    limit 1;
    v_ok := v_cron_secret is not null;
    if v_ok then
      perform net.http_post(
        url := v_site_url || '/api/cron/match-reminder',
        headers := jsonb_build_object('Content-Type', 'application/json', 'Authorization', 'Bearer ' || v_cron_secret),
        body := jsonb_build_object('matchId', p_match_id)
      );
    end if;
  end if;

  if not v_ok then
    insert into public.ops_errors (entity_type, entity_id, operation, message, occurred_at, dismissed_at)
    values ('match', p_match_id, 'discord_schedule_reminder',
            'Vault secret "cron_secret" is not configured — cannot schedule match reminder', now(), null)
    on conflict (entity_type, entity_id, operation)
    do update set message = excluded.message, occurred_at = excluded.occurred_at, dismissed_at = null;
  end if;
  return v_ok;
end;
$function$;

drop function if exists public.schedule_scrim_night_reminder(integer, timestamptz);
