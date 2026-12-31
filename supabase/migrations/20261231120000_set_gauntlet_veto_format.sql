-- Changes the pick/ban format of a gauntlet whose bracket may already be seeded.
--
--   set_gauntlet_veto_format(season, veto)
--     Under the season's row lock, sets the playoffs phase's `veto_format` (and `settings.veto` in
--     its `format_settings`, when it stores settings). A change of format clears every pick/ban field
--     on the gauntlet's matches, since a step filled under one format need not exist under another.
--     The bracket, its matches and their teams are untouched.
--     Returns 'replaced', or with nothing written: 'no-playoffs'; 'started' once a gauntlet match has
--     a score, or a live score in which a side has reached the phase's `target_win_rounds` (the game
--     is over and its result is on the way — a game abandoned short of that was not played);
--     'server-busy' while a gauntlet match's server is booting, live or tearing down.

create function public.set_gauntlet_veto_format(p_season_id integer, p_veto text)
returns text
language plpgsql
set search_path = public
as $function$
declare
  current_veto text;
  win_rounds integer;
  match_ids bigint[];
begin
  perform 1 from seasons where id = p_season_id for update;
  select veto_format, target_win_rounds into current_veto, win_rounds from season_phases where season_id = p_season_id and phase = 'playoffs';
  if not found then
    return 'no-playoffs';
  end if;

  -- Locked, so a score can't land between the checks and the writes.
  select coalesce(array_agg(id), '{}') into match_ids
  from (
    select m.id from matches m
    join weeks w on w.id = m.week_id
    where w.season_id = p_season_id and w.phase = 'playoffs'
    for update of m
  ) locked;

  if exists (select 1 from matches where id = any(match_ids) and final_score is not null) then
    return 'started';
  end if;

  if exists (
       select 1 from match_server_state
       where match_id = any(match_ids) and server_state in ('provisioning', 'live', 'tearing_down')
     )
  then
    return 'server-busy';
  end if;

  if exists (
       select 1 from live_match_score
       where match_id = any(match_ids) and greatest(shirts_score, skins_score) >= win_rounds
     )
  then
    return 'started';
  end if;

  update season_phases
  set veto_format = p_veto,
      format_settings = case
        when format_settings ? 'settings' then jsonb_set(format_settings, '{settings,veto}', to_jsonb(p_veto))
        else format_settings
      end
  where season_id = p_season_id and phase = 'playoffs';

  if current_veto is distinct from p_veto then
    update matches
    set shirts_ban = null, shirts_ban2 = null, skins_ban1 = null, skins_ban2 = null,
        shirts_pick = null, skins_pick = null, skins_starting_side = null
    where id = any(match_ids);
  end if;

  return 'replaced';
end;
$function$;
