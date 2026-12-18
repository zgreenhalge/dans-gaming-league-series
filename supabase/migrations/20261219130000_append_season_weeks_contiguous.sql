-- `append_season_weeks()` adds a block of weeks that continues straight on from the season's last:
-- week numbers last+1, last+2, … with no gap and no repeat, in any order within the payload. Any
-- other numbering returns `week-number-conflict`, and nothing is written.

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

  return jsonb_build_object('status', 'appended') || inserted;
end;
$function$;
