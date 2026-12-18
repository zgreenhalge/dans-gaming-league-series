-- A match can belong to a division: matches of one week that share a `division` number are played
-- inside the same division of the season, and a match with none belongs to no division. The draft
-- functions read a match's optional `division` the way they read its optional `pod_number`.
-- `set search_path = public` keeps the pin from 20261009150100_pin_function_search_path.sql.

alter table public.matches
  add column division integer constraint matches_division_check check (division is null or division > 0);
alter table public.season_schedule_draft_matches
  add column division integer constraint season_schedule_draft_matches_division_check check (division is null or division > 0);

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
          division = (match->>'division')::integer,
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
        week_id, match_number, pod_number, division, is_playoff_game, final_score, skins_pick,
        shirts_ban, shirts_ban2, skins_ban1, skins_ban2, shirts_pick, skins_starting_side
      )
      values (
        new_week_id, (match->>'match_number')::integer, (match->>'pod_number')::integer, (match->>'division')::integer, false, null, null,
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
