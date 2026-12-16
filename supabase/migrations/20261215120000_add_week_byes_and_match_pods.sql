-- A week can leave several players idle, so byes are rows rather than one column: `week_byes` for a
-- real week and `season_schedule_draft_byes` for its draft counterpart. A match can also belong to a
-- pod: two matches of the same week and the same four players share a `pod_number` (the shape a
-- gauntlet pod has), and a plain match has none.

create table public.week_byes (
  week_id integer not null references public.weeks(id) on delete cascade,
  player_id integer not null references public.players(id) on delete cascade,
  primary key (week_id, player_id)
);
create index week_byes_player_id_idx on public.week_byes using btree (player_id);

create table public.season_schedule_draft_byes (
  draft_week_id integer not null references public.season_schedule_draft_weeks(id) on delete cascade,
  player_id integer not null references public.players(id),
  primary key (draft_week_id, player_id)
);
create index season_schedule_draft_byes_player_id_idx on public.season_schedule_draft_byes using btree (player_id);

alter table public.week_byes enable row level security;
alter table public.season_schedule_draft_byes enable row level security;

create constraint trigger bump_data_version after insert or update or delete on public.week_byes
  deferrable initially deferred for each row execute function public.bump_data_version();
create constraint trigger bump_data_version after insert or update or delete on public.season_schedule_draft_byes
  deferrable initially deferred for each row execute function public.bump_data_version();

-- Carry every existing single bye over before the column goes.
insert into public.week_byes (week_id, player_id)
select id, bye_player_id from public.weeks where bye_player_id is not null;
insert into public.season_schedule_draft_byes (draft_week_id, player_id)
select id, bye_player_id from public.season_schedule_draft_weeks where bye_player_id is not null;

alter table public.weeks drop column bye_player_id;
alter table public.season_schedule_draft_weeks drop column bye_player_id;

alter table public.matches
  add column pod_number integer constraint matches_pod_number_check check (pod_number is null or pod_number > 0);
alter table public.season_schedule_draft_matches
  add column pod_number integer constraint season_schedule_draft_matches_pod_number_check check (pod_number is null or pod_number > 0);

-- The draft functions read byes from each week's `bye_player_ids` array and a match's optional
-- `pod_number`. `set search_path = public` keeps the pin from 20261009150100_pin_function_search_path.sql.
create or replace function public.generate_season_schedule_draft(
  p_season_id integer,
  p_weeks jsonb,
  p_requirement text default null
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

  if p_requirement is not null then
    update seasons set schedule_requirement = p_requirement where id = p_season_id;
  end if;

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
        draft_week_id, match_number, pod_number,
        shirts_player1_id, shirts_player2_id, skins_player1_id, skins_player2_id
      )
      values (
        new_week_id,
        (match->>'match_number')::integer,
        (match->>'pod_number')::integer,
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

create or replace function public.save_season_schedule_draft(
  p_season_id integer,
  p_weeks jsonb,
  p_requirement text default null
)
returns jsonb
language plpgsql
set search_path = public
as $function$
declare
  week jsonb;
  match jsonb;
  week_id integer;
begin
  if lock_and_check_season_materialized(p_season_id) then
    return jsonb_build_object('status', 'already-materialized');
  end if;

  if p_requirement is not null then
    update seasons set schedule_requirement = p_requirement where id = p_season_id;
  end if;

  for week in select * from jsonb_array_elements(p_weeks)
  loop
    select id into week_id
    from season_schedule_draft_weeks
    where season_id = p_season_id and week_number = (week->>'week_number')::integer;

    if week_id is null then
      raise exception 'save_season_schedule_draft: no draft week % exists for season %', week->>'week_number', p_season_id;
    end if;

    delete from season_schedule_draft_byes where draft_week_id = week_id;
    insert into season_schedule_draft_byes (draft_week_id, player_id)
    select week_id, bye::integer
    from jsonb_array_elements_text(coalesce(week->'bye_player_ids', '[]'::jsonb)) as bye;

    for match in select * from jsonb_array_elements(week->'matches')
    loop
      update season_schedule_draft_matches
      set pod_number = (match->>'pod_number')::integer,
          shirts_player1_id = (match->>'shirts_player1_id')::integer,
          shirts_player2_id = (match->>'shirts_player2_id')::integer,
          skins_player1_id = (match->>'skins_player1_id')::integer,
          skins_player2_id = (match->>'skins_player2_id')::integer
      where draft_week_id = week_id and match_number = (match->>'match_number')::integer;

      if not found then
        raise exception 'save_season_schedule_draft: no draft match % in week % exists for season %',
          match->>'match_number', week->>'week_number', p_season_id;
      end if;
    end loop;
  end loop;

  return jsonb_build_object('status', 'ok');
end;
$function$;

create or replace function public.confirm_season_schedule_draft(
  p_season_id integer,
  p_weeks jsonb
)
returns jsonb
language plpgsql
set search_path = public
as $function$
declare
  week jsonb;
  match jsonb;
  new_week_id integer;
  new_match_id integer;
  weeks_created integer := 0;
  matches_created integer := 0;
begin
  if lock_and_check_season_materialized(p_season_id) then
    return jsonb_build_object('status', 'already-materialized');
  end if;

  for week in select * from jsonb_array_elements(p_weeks)
  loop
    insert into weeks (season_id, week_number)
    values (p_season_id, (week->>'week_number')::integer)
    returning id into new_week_id;
    weeks_created := weeks_created + 1;

    insert into week_byes (week_id, player_id)
    select new_week_id, bye::integer
    from jsonb_array_elements_text(coalesce(week->'bye_player_ids', '[]'::jsonb)) as bye;

    for match in select * from jsonb_array_elements(week->'matches')
    loop
      insert into matches (
        week_id, match_number, pod_number, is_playoff_game, final_score, skins_pick,
        shirts_ban, shirts_ban2, skins_ban1, skins_ban2, shirts_pick, skins_starting_side
      )
      values (
        new_week_id, (match->>'match_number')::integer, (match->>'pod_number')::integer, false, null, null,
        null, null, null, null, null, null
      )
      returning id into new_match_id;
      matches_created := matches_created + 1;

      insert into player_match_stats (
        match_id, player_id, faction, kills, assists, deaths, damage, adr, rounds_played, rounds_won, is_win
      )
      values
        (new_match_id, (match->>'shirts_player1_id')::integer, 'SHIRTS', 0, 0, 0, 0, 0, 0, 0, false),
        (new_match_id, (match->>'shirts_player2_id')::integer, 'SHIRTS', 0, 0, 0, 0, 0, 0, 0, false),
        (new_match_id, (match->>'skins_player1_id')::integer, 'SKINS', 0, 0, 0, 0, 0, 0, 0, false),
        (new_match_id, (match->>'skins_player2_id')::integer, 'SKINS', 0, 0, 0, 0, 0, 0, 0, false);
    end loop;
  end loop;

  return jsonb_build_object('status', 'confirmed', 'weeks_created', weeks_created, 'matches_created', matches_created);
end;
$function$;
