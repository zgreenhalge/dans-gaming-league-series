-- A roster change voids the season's schedule, in the same transaction as the change: a player added
-- afterwards has no matches in it, and a removed player can't play any game of the season.

-- Puts a player on a season's roster or takes them off, and voids everything scheduled for the old
-- roster: the draft, both phases' weeks (with their matches and everything recorded on them) and the
-- gauntlet bracket. A call that leaves the roster as it is voids nothing.
--
-- `p_self_service` is a player editing their own place, allowed only while signups are open.
-- `p_void_played` lets a change to a live season delete its played matches too; without it a season
-- with a game played keeps its roster.
create function public.change_season_roster(
  p_season_id integer,
  p_player_id integer,
  p_on_roster boolean,
  p_self_service boolean default false,
  p_void_played boolean default false
)
returns jsonb
language plpgsql
set search_path = public
as $function$
declare
  v_regular season_status_type;
  v_playoffs season_status_type;
  v_played integer := 0;
begin
  -- The season row is the lock every season-wide write takes.
  perform 1 from seasons where id = p_season_id for update;
  select status into v_regular from season_phases where season_id = p_season_id and phase = 'regular';
  if v_regular is null then
    return jsonb_build_object('status', 'not-found');
  end if;
  if p_self_service and v_regular <> 'UPCOMING' then
    return jsonb_build_object('status', 'closed');
  end if;
  select status into v_playoffs from season_phases where season_id = p_season_id and phase = 'playoffs';
  if v_regular = 'ARCHIVED' and coalesce(v_playoffs, 'ARCHIVED') = 'ARCHIVED' then
    return jsonb_build_object('status', 'complete');
  end if;
  if p_on_roster = exists (
    select 1 from season_players where season_id = p_season_id and player_id = p_player_id
  ) then
    return jsonb_build_object('status', 'unchanged');
  end if;

  if v_regular not in ('UPCOMING', 'LOCKED') then
    if not p_void_played then
      return jsonb_build_object('status', 'live');
    end if;
    select count(*) into v_played
    from matches m join weeks w on w.id = m.week_id
    where w.season_id = p_season_id and m.final_score is not null;
    -- Signups stay closed; the roster trigger takes the write from here.
    update season_phases set status = 'LOCKED' where season_id = p_season_id and phase = 'regular';
  end if;

  -- An error about a deleted match can never clear itself.
  update ops_errors set dismissed_at = now()
  where entity_type = 'match'
    and dismissed_at is null
    and entity_id in (select m.id from matches m join weeks w on w.id = m.week_id where w.season_id = p_season_id);

  -- Pods point at weeks and matches without a cascade, so they go first.
  delete from gauntlet_pod_slots where pod_id in (select id from gauntlet_pods where season_id = p_season_id);
  delete from gauntlet_pods where season_id = p_season_id;
  delete from weeks where season_id = p_season_id;
  -- The bracket is sized for the roster; confirming a schedule builds it again.
  delete from season_phases where season_id = p_season_id and phase = 'playoffs';
  perform clear_season_schedule_draft(p_season_id);
  update season_phases set format_settings = null, format_stage_weeks = null
  where season_id = p_season_id and phase = 'regular';

  if p_on_roster then
    insert into season_players (season_id, player_id) values (p_season_id, p_player_id);
  else
    delete from season_players where season_id = p_season_id and player_id = p_player_id;
  end if;

  return jsonb_build_object('status', 'changed', 'played_voided', v_played);
end;
$function$;

revoke all on function public.change_season_roster(integer, integer, boolean, boolean, boolean) from public, anon, authenticated;
