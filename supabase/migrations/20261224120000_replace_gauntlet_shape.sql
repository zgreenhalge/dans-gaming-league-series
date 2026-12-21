-- A gauntlet season's playoffs phase (`seasons.format_settings`) and its unseeded bracket shape
-- (`gauntlet_pods` / `gauntlet_pod_slots`) are written together.
--
--   replace_gauntlet_shape(season, phase, pods)
--     Under the gauntlet season's row lock, refuses a bracket that is already seeded (a slot holds a
--     player, or a pod has a week or a match) and otherwise deletes the season's pods and slots,
--     stores `phase` as its `format_settings` (and the phase's `settings.veto`, when it has one, as
--     its `veto_format`, so every match reads the pick/ban format the phase names), and inserts
--     `pods`. Each pod is
--     `{ key, round_number, pod_index, advance_rule, is_final, slots: [{ slot_index, source_kind,
--     source_seed, source_key }] }`, where a `pod` slot's `source_key` names the feeding pod's `key`.
--     Every slot is written unseeded (`player_id` null); a `pod` slot whose `source_key` names no pod
--     raises, so a malformed shape writes nothing.
--     A null `pods` keeps the season's pods and slots and stores only `phase` — a hand-built bracket
--     whose pick/ban format or pod pairing changes.
--     Returns 'replaced', 'seeded' (nothing written) or 'not-gauntlet' (no gauntlet season with
--     that id; nothing written).

create function public.replace_gauntlet_shape(p_season_id integer, p_phase jsonb, p_pods jsonb)
returns text
language plpgsql
set search_path = public
as $function$
declare
  pod jsonb;
  slot jsonb;
  key_map jsonb := '{}'::jsonb;
  new_id integer;
begin
  perform 1 from seasons where id = p_season_id and is_gauntlet for update;
  if not found then
    return 'not-gauntlet';
  end if;

  if exists (
       select 1 from gauntlet_pods
       where season_id = p_season_id and (match1_id is not null or week_id is not null)
     )
     or exists (
       select 1 from gauntlet_pod_slots s
       join gauntlet_pods p on p.id = s.pod_id
       where p.season_id = p_season_id and s.player_id is not null
     )
  then
    return 'seeded';
  end if;

  if p_pods is null then
    update seasons
    set format_settings = p_phase, veto_format = coalesce(p_phase #>> '{settings,veto}', veto_format)
    where id = p_season_id;
    return 'replaced';
  end if;

  delete from gauntlet_pod_slots
  where pod_id in (select id from gauntlet_pods where season_id = p_season_id);
  delete from gauntlet_pods where season_id = p_season_id;

  update seasons
  set format_settings = p_phase, veto_format = coalesce(p_phase #>> '{settings,veto}', veto_format)
  where id = p_season_id;

  for pod in select * from jsonb_array_elements(p_pods)
  loop
    insert into gauntlet_pods (season_id, round_number, pod_index, advance_rule, is_final)
    values (
      p_season_id,
      (pod->>'round_number')::integer,
      (pod->>'pod_index')::integer,
      pod->>'advance_rule',
      (pod->>'is_final')::boolean
    )
    returning id into new_id;
    key_map := key_map || jsonb_build_object(pod->>'key', new_id);
  end loop;

  for pod in select * from jsonb_array_elements(p_pods)
  loop
    for slot in select * from jsonb_array_elements(pod->'slots')
    loop
      if slot->>'source_kind' = 'pod' and key_map->>(slot->>'source_key') is null then
        raise exception 'replace_gauntlet_shape: slot % of pod % names unknown source pod %',
          slot->>'slot_index', pod->>'key', slot->>'source_key';
      end if;
      insert into gauntlet_pod_slots (pod_id, slot_index, source_kind, source_seed, source_pod_id, player_id)
      values (
        (key_map->>(pod->>'key'))::integer,
        (slot->>'slot_index')::integer,
        slot->>'source_kind',
        (slot->>'source_seed')::integer,
        (key_map->>(slot->>'source_key'))::integer,
        null
      );
    end loop;
  end loop;

  return 'replaced';
end;
$function$;
