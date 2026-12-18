-- A season's format (`seasons.format_settings`, `seasons.format_stage_weeks`) changes in the same
-- transaction as the draft it describes, and a settings edit is checked against the planned stages
-- under the season's row lock.
--
--   generate_season_schedule_draft()  takes the settings the draft was planned with and stores them
--                                     with it, the draft's week count as the one planned stage; null
--                                     clears both (a generated round robin has no stored format).
--   delete_season_schedule_draft()    clears both with the draft.
--   set_season_format_settings()      replaces the settings of a season whose stages are planned,
--                                     refusing settings that leave a later stage no week. The
--                                     planned stages are read after the lock that append_season_weeks()
--                                     also takes, so an append can't slip between check and write.

-- Each function exists in exactly one signature, so the three-argument generate is dropped.
drop function public.generate_season_schedule_draft(integer, jsonb, text);

create function public.generate_season_schedule_draft(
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

  if p_requirement is not null then
    update seasons set schedule_requirement = p_requirement where id = p_season_id;
  end if;

  update seasons
  set format_settings = p_format_settings,
      format_stage_weeks = case when p_format_settings is null then null else array[jsonb_array_length(p_weeks)] end
  where id = p_season_id;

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

  update seasons set format_settings = null, format_stage_weeks = null where id = p_season_id;
  perform clear_season_schedule_draft(p_season_id);

  return jsonb_build_object('status', 'ok');
end;
$function$;

create function public.set_season_format_settings(
  p_season_id integer,
  p_settings jsonb
)
returns jsonb
language plpgsql
set search_path = public
as $function$
declare
  planned integer[];
  planned_weeks integer;
begin
  select format_stage_weeks into planned from seasons where id = p_season_id for update;
  if not found then
    raise exception 'set_season_format_settings: no season %', p_season_id;
  end if;
  if planned is null then
    return jsonb_build_object('status', 'no-settings');
  end if;

  select sum(w) into planned_weeks from unnest(planned) as w;
  if (p_settings->>'stages')::integer <= cardinality(planned)
     or (p_settings->>'weeks')::integer - planned_weeks < (p_settings->>'stages')::integer - cardinality(planned) then
    return jsonb_build_object('status', 'stage-conflict', 'planned_stage_weeks', to_jsonb(planned));
  end if;

  update seasons set format_settings = p_settings where id = p_season_id;
  return jsonb_build_object('status', 'ok');
end;
$function$;
