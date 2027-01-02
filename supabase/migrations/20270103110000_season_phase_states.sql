-- Both season phases move UPCOMING -> LOCKED -> ACTIVE -> ARCHIVED. LOCKED is closed to signups
-- (regular) or seeded (playoffs) with no game played; ACTIVE means a game has been played.

-- Deferred triggers (`bump_data_version`) fire per statement here: a pending one blocks `alter table`.
set constraints all immediate;

-- ─── Existing rows ─────────────────────────────────────────────────────────────

update public.season_phases p set status = 'LOCKED'
from public.seasons s
where s.id = p.season_id and p.phase = 'regular' and p.status = 'UPCOMING' and s.roster_locked;

update public.season_phases p set status = case
    when p.phase = 'regular' or exists (
      select 1 from public.weeks w join public.matches m on m.week_id = w.id
      where w.season_id = p.season_id and w.phase = p.phase
    ) then 'LOCKED'::public.season_status_type
    else 'UPCOMING'::public.season_status_type
  end
where p.status = 'ACTIVE'
  and not exists (
    select 1 from public.weeks w join public.matches m on m.week_id = w.id
    where w.season_id = p.season_id and w.phase = p.phase and m.final_score is not null
  );

-- A phase holding a match has started: ACTIVE once one is played, else LOCKED.
update public.season_phases p set status = case when exists (
      select 1 from public.weeks w join public.matches m on m.week_id = w.id
      where w.season_id = p.season_id and w.phase = p.phase and m.final_score is not null
    ) then 'ACTIVE'::public.season_status_type
    else 'LOCKED'::public.season_status_type
  end
where p.status in ('UPCOMING', 'LOCKED')
  and exists (
    select 1 from public.weeks w join public.matches m on m.week_id = w.id
    where w.season_id = p.season_id and w.phase = p.phase
  );

alter table public.seasons drop column roster_locked;

-- ─── Matches move their phase forward ──────────────────────────────────────────

-- A phase holding a match is at least LOCKED, and one holding a played match is ACTIVE. Never moves
-- a phase backwards, and never touches an ARCHIVED one.
create function public.advance_phase_on_match()
returns trigger
language plpgsql
set search_path = public
as $function$
begin
  update public.season_phases p
  set status = case when new.final_score is null then 'LOCKED' else 'ACTIVE' end::public.season_status_type
  from public.weeks w
  where w.id = new.week_id
    and p.season_id = w.season_id
    and p.phase = w.phase
    and (p.status = 'UPCOMING' or (p.status = 'LOCKED' and new.final_score is not null));
  return null;
end;
$function$;

create trigger matches_advance_phase
  after insert or update of final_score, week_id on public.matches
  for each row when (new.week_id is not null)
  execute function public.advance_phase_on_match();

-- The trigger above writes `season_phases` inside every match write, so that table's `data_version`
-- bump is deferred to commit like every other content table's: the `data_version` row lock is the
-- last one a transaction takes.
drop trigger bump_data_version on public.season_phases;
create constraint trigger bump_data_version after insert or update or delete on public.season_phases
deferrable initially deferred for each row execute function public.bump_data_version();

-- ─── Status checks ─────────────────────────────────────────────────────────────

-- A roster changes only before the season's first match is played.
create or replace function public.enforce_season_players_upcoming()
returns trigger
language plpgsql
set search_path = public
as $function$
declare
  v_status season_status_type;
  v_season_id integer;
begin
  v_season_id := coalesce(new.season_id, old.season_id);
  -- The season row is the lock every season-wide write takes.
  perform 1 from public.seasons where id = v_season_id for update;
  select status into v_status from public.season_phases where season_id = v_season_id and phase = 'regular';
  if v_status is null or v_status not in ('UPCOMING', 'LOCKED') then
    raise exception 'Roster can only be edited until the season''s first match is played';
  end if;
  return coalesce(new, old);
end;
$function$;

-- Closes or reopens signups. Refused once a game is played, and reopening is refused once the
-- schedule is confirmed.
create function public.set_season_signups_lock(p_season_id integer, p_locked boolean)
returns jsonb
language plpgsql
set search_path = ''
as $function$
declare
  v_status public.season_status_type;
begin
  perform 1 from public.seasons where id = p_season_id for update;
  if not found then
    return jsonb_build_object('status', 'not-found');
  end if;
  select status into v_status from public.season_phases where season_id = p_season_id and phase = 'regular';
  if v_status is null or v_status not in ('UPCOMING', 'LOCKED') then
    return jsonb_build_object('status', 'started');
  end if;
  if not p_locked and exists (select 1 from public.weeks where season_id = p_season_id) then
    return jsonb_build_object('status', 'schedule-confirmed');
  end if;

  update public.season_phases
  set status = case when p_locked then 'LOCKED' else 'UPCOMING' end::public.season_status_type
  where season_id = p_season_id and phase = 'regular';
  return jsonb_build_object('status', 'ok');
end;
$function$;

revoke all on function public.set_season_signups_lock(integer, boolean) from public, anon, authenticated;

create or replace function public.delete_upcoming_season(p_season_id integer)
returns void
language plpgsql
set search_path = public
as $function$
declare
  v_status season_status_type;
begin
  perform 1 from seasons where id = p_season_id for update;
  if not found then
    raise exception 'season-not-found' using errcode = 'P0001';
  end if;
  select status into v_status from season_phases where season_id = p_season_id and phase = 'regular';
  if v_status is null or v_status not in ('UPCOMING', 'LOCKED')
    or exists (select 1 from season_phases where season_id = p_season_id and phase = 'playoffs')
  then
    raise exception 'season-not-upcoming' using errcode = 'P0001';
  end if;
  if exists (select 1 from weeks where season_id = p_season_id) then
    raise exception 'season-has-schedule' using errcode = 'P0001';
  end if;

  perform clear_season_schedule_draft(p_season_id);
  delete from season_players where season_id = p_season_id;
  delete from seasons where id = p_season_id;
end;
$function$;

create or replace function public.set_season_buy_in(p_season_id integer, p_amount numeric)
returns jsonb
language plpgsql
set search_path = ''
as $function$
declare
  v_status public.season_status_type;
begin
  perform 1 from public.seasons where id = p_season_id for update;
  if not found then
    return jsonb_build_object('status', 'not-found');
  end if;
  select status into v_status from public.season_phases where season_id = p_season_id and phase = 'regular';
  if v_status is null or v_status not in ('UPCOMING', 'LOCKED') then
    return jsonb_build_object('status', 'not-upcoming');
  end if;
  if exists (select 1 from public.season_schedule_draft_weeks where season_id = p_season_id)
    or exists (select 1 from public.weeks where season_id = p_season_id) then
    return jsonb_build_object('status', 'schedule-generated');
  end if;

  update public.seasons set buy_in_amount = p_amount where id = p_season_id;
  return jsonb_build_object('status', 'ok');
end;
$function$;
