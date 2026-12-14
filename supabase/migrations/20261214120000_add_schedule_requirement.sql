-- What a season's schedule draft must cover before it can be confirmed (`validateDraftCompleteness()`
-- in src/lib/season-schedule-validation.ts):
--   round-robin       every roster pair is teammates at least once and opponents at least once
--   every-pair-meets  every roster pair is teammates or opponents at least once
--   none              no pair coverage is required (integrity still is)
-- It is a property of the season's one draft, kept on the season row that every draft function
-- already locks, so generate/save write it in the same transaction as the draft itself.
alter table public.seasons
  add column schedule_requirement text not null default 'round-robin'
  constraint seasons_schedule_requirement_check check (schedule_requirement in ('round-robin', 'every-pair-meets', 'none'));

-- generate/save take the requirement as an optional trailing argument (null leaves it unchanged).
-- Adding an argument creates a new overload, so the two-argument versions are dropped first.
drop function public.generate_season_schedule_draft(integer, jsonb);
drop function public.save_season_schedule_draft(integer, jsonb);

create function public.generate_season_schedule_draft(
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
    insert into season_schedule_draft_weeks (season_id, week_number, bye_player_id)
    values (p_season_id, (week->>'week_number')::integer, (week->>'bye_player_id')::integer)
    returning id into new_week_id;

    for match in select * from jsonb_array_elements(week->'matches')
    loop
      insert into season_schedule_draft_matches (
        draft_week_id, match_number, shirts_player1_id, shirts_player2_id, skins_player1_id, skins_player2_id
      )
      values (
        new_week_id,
        (match->>'match_number')::integer,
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

create function public.save_season_schedule_draft(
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

    update season_schedule_draft_weeks
    set bye_player_id = (week->>'bye_player_id')::integer
    where id = week_id;

    for match in select * from jsonb_array_elements(week->'matches')
    loop
      update season_schedule_draft_matches
      set shirts_player1_id = (match->>'shirts_player1_id')::integer,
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
