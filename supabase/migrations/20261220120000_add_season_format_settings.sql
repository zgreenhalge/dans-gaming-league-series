-- The format a season is planned from, stored so planning its next stage doesn't re-enter it:
--   format_settings     the `SeasonFormatSettings` (src/lib/season-format.ts) as JSON, null for a
--                       season planned any other way (the generated round robin, a hand-built
--                       draft). The app checks the shape on read (`isFormatSettings()`).
--   format_stage_weeks  the week count of each stage planned so far, in order — the stages whose
--                       weeks the season's draft or real schedule holds. A later stage's weeks are
--                       whatever the settings leave, so the settings can change between stages.
alter table public.seasons add column format_settings jsonb;
alter table public.seasons add column format_stage_weeks integer[]
  constraint seasons_format_stage_weeks_check check (format_stage_weeks is null or (cardinality(format_stage_weeks) >= 1 and 0 < all (format_stage_weeks)));

-- `append_season_weeks()` adds one stage of a staged season: the weeks it appends are recorded as the
-- season's next stage, in the same transaction.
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
  if (
    select coalesce(array_agg((week->>'week_number')::integer order by (week->>'week_number')::integer), '{}'::integer[])
    from jsonb_array_elements(p_weeks) as week
  ) is distinct from array(select generate_series(last_week + 1, last_week + jsonb_array_length(p_weeks))) then
    return jsonb_build_object('status', 'week-number-conflict', 'last_week_number', last_week);
  end if;

  inserted := insert_schedule_weeks(p_season_id, p_weeks);

  update seasons
  set format_stage_weeks = format_stage_weeks || jsonb_array_length(p_weeks)
  where id = p_season_id and format_stage_weeks is not null;

  return jsonb_build_object('status', 'appended') || inserted;
end;
$function$;
