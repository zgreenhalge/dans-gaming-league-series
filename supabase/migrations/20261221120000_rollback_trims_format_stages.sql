-- `rollback_season_schedule_draft()` keeps a staged season's planned stages (`format_stage_weeks`) in
-- step with the weeks it leaves. A stage stays planned only while every one of its weeks survives,
-- counting from week 1 with no gap; the stages after the first gap are dropped, so the next stage can
-- be planned again from the weeks that remain. When not even the first stage survives whole, the
-- planned stages go back to the first stage alone: the draft the season was confirmed from, which a
-- rollback never touches, still holds it. `set search_path = public` keeps the pin from
-- 20261009150100_pin_function_search_path.sql.

create or replace function public.rollback_season_schedule_draft(
  p_season_id integer
)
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
    and not exists (
      select 1 from matches m
      where m.week_id = w.id
        and m.final_score is not null
    );

  select coalesce(array_agg(w.week_number order by w.week_number), '{}') into protected_week_numbers
  from weeks w
  where w.season_id = p_season_id and w.id != all(deletable_week_ids);

  delete from weeks where id = any(deletable_week_ids);

  -- The weeks left numbered 1, 2, … with no gap: week numbers are distinct, so once one skips ahead
  -- of its position, every later one does too.
  select coalesce(max(week_number), 0) into intact_weeks
  from (
    select week_number, row_number() over (order by week_number) as position
    from weeks
    where season_id = p_season_id
  ) remaining
  where week_number = position;

  update seasons s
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
  where s.id = p_season_id and s.format_stage_weeks is not null;

  return jsonb_build_object(
    'status', 'rolled-back',
    'weeks_deleted', coalesce(array_length(deletable_week_ids, 1), 0),
    'protected_week_numbers', to_jsonb(protected_week_numbers)
  );
end;
$function$;
