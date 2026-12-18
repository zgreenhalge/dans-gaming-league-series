-- Real weeks can be added to a season that already has some: `append_season_weeks()` inserts new
-- weeks (numbered after the season's last) with their matches, byes and placeholder stats, the way
-- `confirm_season_schedule_draft()` materializes a draft. Both go through `insert_schedule_weeks()`,
-- which holds the one insert sequence. `set search_path = public` keeps the pin from
-- 20261009150100_pin_function_search_path.sql.

create or replace function public.insert_schedule_weeks(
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

  return jsonb_build_object('weeks_created', weeks_created, 'matches_created', matches_created);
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
  inserted jsonb;
begin
  if lock_and_check_season_materialized(p_season_id) then
    return jsonb_build_object('status', 'already-materialized');
  end if;

  inserted := insert_schedule_weeks(p_season_id, p_weeks);

  return jsonb_build_object('status', 'confirmed') || inserted;
end;
$function$;

create or replace function public.append_season_weeks(
  p_season_id integer,
  p_weeks jsonb
)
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

  select max(week_number) into last_week from weeks where season_id = p_season_id;
  if last_week is null then
    return jsonb_build_object('status', 'not-materialized');
  end if;
  if exists (
    select 1 from jsonb_array_elements(p_weeks) as week where (week->>'week_number')::integer <= last_week
  ) then
    return jsonb_build_object('status', 'week-number-conflict', 'last_week_number', last_week);
  end if;

  inserted := insert_schedule_weeks(p_season_id, p_weeks);

  return jsonb_build_object('status', 'appended') || inserted;
end;
$function$;
