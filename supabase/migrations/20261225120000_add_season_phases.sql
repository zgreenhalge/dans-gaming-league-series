-- A season is one row with up to two phases: `regular` (round-robin weeks) and `playoffs` (the
-- gauntlet). `season_phases` holds what differs between them; `seasons` holds what they share (name,
-- roster, map pool, buy-in). A week belongs to one phase of its season, and `gauntlet_pods` rows are
-- always the playoffs phase of their season.

-- Deferred triggers (`bump_data_version`) fire per statement here: a pending one blocks `alter table`.
set constraints all immediate;

create table public.season_phases (
  season_id integer not null references public.seasons(id) on delete cascade,
  phase text not null constraint season_phases_phase_check check (phase in ('regular', 'playoffs')),
  status public.season_status_type not null default 'UPCOMING',
  start_date date,
  target_win_rounds integer not null default 13,
  veto_format text not null default 'regular'
    constraint season_phases_veto_format_check check (veto_format in ('regular', 'gauntlet')),
  format_settings jsonb,
  format_stage_weeks integer[]
    constraint season_phases_format_stage_weeks_check
    check (format_stage_weeks is null or (cardinality(format_stage_weeks) >= 1 and 0 < all (format_stage_weeks))),
  primary key (season_id, phase)
);

alter table public.season_phases enable row level security;

create trigger bump_data_version
after insert or update or delete on public.season_phases
for each statement execute function public.bump_data_version();
create trigger bump_data_version_truncate
after truncate on public.season_phases
for each statement execute function public.bump_data_version();

-- ─── Move each gauntlet season row into its regular season's playoffs phase ─────────────────────

-- A gauntlet row and its regular season share the number in "Season N …".
create temporary table gauntlet_pairs on commit drop as
select g.id as gauntlet_id,
       (select min(r.id) from public.seasons r
         where not r.is_gauntlet
           and substring(r.name from '(?i)Season\s+(\d+)') = substring(g.name from '(?i)Season\s+(\d+)')) as season_id
from public.seasons g
where g.is_gauntlet;

do $$
begin
  if exists (select 1 from gauntlet_pairs where season_id is null) then
    raise exception 'season_phases: a gauntlet season has no regular season with its number';
  end if;
  if exists (select 1 from gauntlet_pairs group by season_id having count(*) > 1) then
    raise exception 'season_phases: a regular season has more than one gauntlet';
  end if;
  if exists (select 1 from public.season_players p join gauntlet_pairs g on g.gauntlet_id = p.season_id)
    or exists (select 1 from public.season_schedule_draft_weeks d join gauntlet_pairs g on g.gauntlet_id = d.season_id)
    or exists (select 1 from public.surveys s join gauntlet_pairs g on g.gauntlet_id = s.season_id)
    or exists (select 1 from public.superlative_polls s join gauntlet_pairs g on g.gauntlet_id = s.season_id)
    or exists (select 1 from public.superlatives s join gauntlet_pairs g on g.gauntlet_id = s.season_id)
  then
    raise exception 'season_phases: a gauntlet season holds rows that belong on a regular season';
  end if;
  -- A match's phase is its week's, and `is_playoff_game` says the same.
  if exists (
    select 1 from public.matches m
    join public.weeks w on w.id = m.week_id
    join public.seasons s on s.id = w.season_id
    where m.is_playoff_game is distinct from s.is_gauntlet
  ) then
    raise exception 'season_phases: a match''s is_playoff_game disagrees with its season';
  end if;
end;
$$;

insert into public.season_phases
  (season_id, phase, status, start_date, target_win_rounds, veto_format, format_settings, format_stage_weeks)
select id, 'regular', status, start_date, target_win_rounds, veto_format, format_settings, format_stage_weeks
from public.seasons
where not is_gauntlet;

insert into public.season_phases
  (season_id, phase, status, start_date, target_win_rounds, veto_format, format_settings)
select p.season_id, 'playoffs', g.status, g.start_date, g.target_win_rounds, g.veto_format, g.format_settings
from gauntlet_pairs p
join public.seasons g on g.id = p.gauntlet_id;

alter table public.weeks add column phase text not null default 'regular';
alter table public.weeks drop constraint weeks_season_id_week_number_key;

update public.weeks w
set season_id = p.season_id, phase = 'playoffs'
from gauntlet_pairs p
where w.season_id = p.gauntlet_id;

alter table public.weeks
  add constraint weeks_season_id_phase_week_number_key unique (season_id, phase, week_number),
  add constraint weeks_season_phase_fkey foreign key (season_id, phase)
    references public.season_phases (season_id, phase) on delete cascade;

update public.gauntlet_pods g
set season_id = p.season_id
from gauntlet_pairs p
where g.season_id = p.gauntlet_id;

delete from public.ops_errors e
using gauntlet_pairs p
where e.entity_type = 'season' and e.entity_id = p.gauntlet_id;

delete from public.seasons s using gauntlet_pairs p where s.id = p.gauntlet_id;

alter table public.seasons
  drop column status,
  drop column is_gauntlet,
  drop column start_date,
  drop column target_win_rounds,
  drop column veto_format,
  drop column format_settings,
  drop column format_stage_weeks;

-- Every season has a regular phase from the moment it exists.
create function public.add_regular_phase()
returns trigger
language plpgsql
set search_path = public
as $$
begin
  insert into season_phases (season_id, phase) values (new.id, 'regular');
  return new;
end;
$$;

create trigger seasons_add_regular_phase
after insert on public.seasons
for each row execute function public.add_regular_phase();

-- ─── Functions that read the moved columns ──────────────────────────────────────────────────────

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
  if v_status is distinct from 'UPCOMING' then
    raise exception 'Roster can only be edited while the season is UPCOMING';
  end if;
  return coalesce(new, old);
end;
$function$;

create or replace function public.lock_and_check_season_materialized(p_season_id integer)
returns boolean
language plpgsql
set search_path = public
as $function$
begin
  perform 1 from seasons where id = p_season_id for update;
  return exists (select 1 from weeks where season_id = p_season_id and phase = 'regular');
end;
$function$;

create or replace function public.append_season_weeks(p_season_id integer, p_weeks jsonb)
returns jsonb
language plpgsql
set search_path = public
as $function$
declare
  last_week integer;
  inserted jsonb;
begin
  perform 1 from seasons where id = p_season_id for update;
  if not found then
    raise exception 'append_season_weeks: no season %', p_season_id;
  end if;

  select max(week_number) into last_week from weeks where season_id = p_season_id and phase = 'regular';
  if last_week is null then
    return jsonb_build_object('status', 'not-materialized');
  end if;
  if (
    select coalesce(array_agg((week->>'week_number')::integer order by (week->>'week_number')::integer), '{}'::integer[])
    from jsonb_array_elements(p_weeks) as week
  ) is distinct from array(select generate_series(last_week + 1, last_week + jsonb_array_length(p_weeks))) then
    return jsonb_build_object('status', 'week-number-conflict', 'last_week_number', last_week);
  end if;

  inserted := insert_schedule_weeks(p_season_id, p_weeks);

  update season_phases
  set format_stage_weeks = format_stage_weeks || jsonb_array_length(p_weeks)
  where season_id = p_season_id and phase = 'regular' and format_stage_weeks is not null;

  return jsonb_build_object('status', 'appended') || inserted;
end;
$function$;

create or replace function public.rollback_season_schedule_draft(p_season_id integer)
returns jsonb
language plpgsql
set search_path = public
as $function$
declare
  deletable_week_ids integer[];
  protected_week_numbers integer[];
  intact_weeks integer;
begin
  if not lock_and_check_season_materialized(p_season_id) then
    return jsonb_build_object('status', 'not-materialized');
  end if;

  select coalesce(array_agg(w.id), '{}') into deletable_week_ids
  from weeks w
  where w.season_id = p_season_id
    and w.phase = 'regular'
    and not exists (
      select 1 from matches m
      where m.week_id = w.id
        and m.final_score is not null
    );

  select coalesce(array_agg(w.week_number order by w.week_number), '{}') into protected_week_numbers
  from weeks w
  where w.season_id = p_season_id and w.phase = 'regular' and w.id != all(deletable_week_ids);

  delete from weeks where id = any(deletable_week_ids);

  -- The weeks left numbered 1, 2, … with no gap: week numbers are distinct, so once one skips ahead
  -- of its position, every later one does too.
  select coalesce(max(week_number), 0) into intact_weeks
  from (
    select week_number, row_number() over (order by week_number) as position
    from weeks
    where season_id = p_season_id and phase = 'regular'
  ) remaining
  where week_number = position;

  update season_phases s
  set format_stage_weeks = coalesce(
    (
      select array_agg(weeks order by n)
      from (
        select weeks, n, sum(weeks) over (order by n) as through_week
        from unnest(s.format_stage_weeks) with ordinality as stage(weeks, n)
      ) staged
      where through_week <= intact_weeks
    ),
    s.format_stage_weeks[1:1]
  )
  where s.season_id = p_season_id and s.phase = 'regular' and s.format_stage_weeks is not null;

  return jsonb_build_object(
    'status', 'rolled-back',
    'weeks_deleted', coalesce(array_length(deletable_week_ids, 1), 0),
    'protected_week_numbers', to_jsonb(protected_week_numbers)
  );
end;
$function$;

create or replace function public.generate_season_schedule_draft(
  p_season_id integer,
  p_weeks jsonb,
  p_requirement text default null,
  p_format_settings jsonb default null
)
returns jsonb
language plpgsql
set search_path = public
as $function$
declare
  week jsonb;
  match jsonb;
  new_week_id integer;
begin
  if lock_and_check_season_materialized(p_season_id) then
    return jsonb_build_object('status', 'already-materialized');
  end if;

  update seasons
  set schedule_requirement = coalesce(p_requirement, schedule_requirement)
  where id = p_season_id;
  update season_phases
  set format_settings = p_format_settings,
      format_stage_weeks = case when p_format_settings is null then null else array[jsonb_array_length(p_weeks)] end
  where season_id = p_season_id and phase = 'regular';

  perform clear_season_schedule_draft(p_season_id);

  for week in select * from jsonb_array_elements(p_weeks)
  loop
    insert into season_schedule_draft_weeks (season_id, week_number)
    values (p_season_id, (week->>'week_number')::integer)
    returning id into new_week_id;

    insert into season_schedule_draft_byes (draft_week_id, player_id)
    select new_week_id, bye::integer
    from jsonb_array_elements_text(coalesce(week->'bye_player_ids', '[]'::jsonb)) as bye;

    for match in select * from jsonb_array_elements(week->'matches')
    loop
      insert into season_schedule_draft_matches (
        draft_week_id, match_number, pod_number, division,
        shirts_player1_id, shirts_player2_id, skins_player1_id, skins_player2_id
      )
      values (
        new_week_id,
        (match->>'match_number')::integer,
        (match->>'pod_number')::integer,
        (match->>'division')::integer,
        (match->>'shirts_player1_id')::integer,
        (match->>'shirts_player2_id')::integer,
        (match->>'skins_player1_id')::integer,
        (match->>'skins_player2_id')::integer
      );
    end loop;
  end loop;

  return jsonb_build_object('status', 'ok');
end;
$function$;

create or replace function public.delete_season_schedule_draft(p_season_id integer)
returns jsonb
language plpgsql
set search_path = public
as $function$
begin
  if lock_and_check_season_materialized(p_season_id) then
    return jsonb_build_object('status', 'already-materialized');
  end if;

  update season_phases set format_settings = null, format_stage_weeks = null
  where season_id = p_season_id and phase = 'regular';
  perform clear_season_schedule_draft(p_season_id);

  return jsonb_build_object('status', 'ok');
end;
$function$;

create or replace function public.set_season_format_settings(p_season_id integer, p_settings jsonb, p_expected_planned integer[])
returns jsonb
language plpgsql
set search_path = public
as $function$
declare
  planned integer[];
begin
  perform 1 from seasons where id = p_season_id for update;
  if not found then
    raise exception 'set_season_format_settings: no season %', p_season_id;
  end if;
  select format_stage_weeks into planned from season_phases where season_id = p_season_id and phase = 'regular';
  if planned is null then
    raise exception 'set_season_format_settings: season % has no stored format', p_season_id;
  end if;
  if planned is distinct from p_expected_planned then
    return jsonb_build_object('status', 'stage-conflict', 'planned_stage_weeks', to_jsonb(planned));
  end if;

  update season_phases set format_settings = p_settings where season_id = p_season_id and phase = 'regular';
  return jsonb_build_object('status', 'saved');
end;
$function$;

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
  if v_status is distinct from 'UPCOMING'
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
  v_status text;
begin
  perform 1 from public.seasons where id = p_season_id for update;
  if not found then
    return jsonb_build_object('status', 'not-found');
  end if;
  select status into v_status from public.season_phases where season_id = p_season_id and phase = 'regular';
  if v_status is distinct from 'UPCOMING' then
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

-- Replaces a season's playoffs phase and its unseeded bracket shape together. A null `p_pods` keeps
-- the pods and writes the phase alone; a seeded bracket is never replaced.
create or replace function public.replace_gauntlet_shape(p_season_id integer, p_phase jsonb, p_pods jsonb)
returns text
language plpgsql
set search_path = public
as $function$
declare
  pod jsonb;
  slot jsonb;
  key_map jsonb := '{}'::jsonb;
  new_id integer;
begin
  perform 1 from seasons where id = p_season_id for update;
  if not exists (select 1 from season_phases where season_id = p_season_id and phase = 'playoffs') then
    return 'no-playoffs';
  end if;

  if exists (
       select 1 from gauntlet_pods
       where season_id = p_season_id and (match1_id is not null or week_id is not null)
     )
     or exists (
       select 1 from gauntlet_pod_slots s
       join gauntlet_pods p on p.id = s.pod_id
       where p.season_id = p_season_id and s.player_id is not null
     )
  then
    return 'seeded';
  end if;

  if p_pods is not null then
    delete from gauntlet_pod_slots
    where pod_id in (select id from gauntlet_pods where season_id = p_season_id);
    delete from gauntlet_pods where season_id = p_season_id;
  end if;

  update season_phases
  set format_settings = p_phase, veto_format = coalesce(p_phase #>> '{settings,veto}', veto_format)
  where season_id = p_season_id and phase = 'playoffs';

  if p_pods is null then
    return 'replaced';
  end if;

  for pod in select * from jsonb_array_elements(p_pods)
  loop
    insert into gauntlet_pods (season_id, round_number, pod_index, advance_rule, is_final)
    values (
      p_season_id,
      (pod->>'round_number')::integer,
      (pod->>'pod_index')::integer,
      pod->>'advance_rule',
      (pod->>'is_final')::boolean
    )
    returning id into new_id;
    key_map := key_map || jsonb_build_object(pod->>'key', new_id);
  end loop;

  for pod in select * from jsonb_array_elements(p_pods)
  loop
    for slot in select * from jsonb_array_elements(pod->'slots')
    loop
      if slot->>'source_kind' = 'pod' and key_map->>(slot->>'source_key') is null then
        raise exception 'replace_gauntlet_shape: slot % of pod % names unknown source pod %',
          slot->>'slot_index', pod->>'key', slot->>'source_key';
      end if;
      insert into gauntlet_pod_slots (pod_id, slot_index, source_kind, source_seed, source_pod_id, player_id)
      values (
        (key_map->>(pod->>'key'))::integer,
        (slot->>'slot_index')::integer,
        slot->>'source_kind',
        (slot->>'source_seed')::integer,
        (key_map->>(slot->>'source_key'))::integer,
        null
      );
    end loop;
  end loop;

  return 'replaced';
end;
$function$;
