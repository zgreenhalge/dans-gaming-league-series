-- `replace_gauntlet_shape()` (supabase/migrations/20261224120000_replace_gauntlet_shape.sql): a
-- gauntlet's playoffs phase and unseeded bracket shape are replaced together, and never once the
-- bracket is seeded. Run with `npm run db:test` against the local stack (docs/e2e.md). Everything
-- happens inside one transaction that rolls back, so the stack's data is untouched.
begin;
select plan(18);

insert into seasons (id, name) values
  (9511, 'pgtap playoffs'),
  (9512, 'pgtap no playoffs'),
  (9513, 'pgtap seeded playoffs');
insert into season_phases (season_id, phase, veto_format) values (9511, 'playoffs', 'gauntlet'), (9513, 'playoffs', 'gauntlet');
insert into players (id, name) values (95101, 'pgtap seeded player');

-- A 5-player field: round 1 seats seeds 2-5 in one wildcard pod, the final seats seed 1 and its three survivors.
create temporary table shape5 as select $json$[
  {"key": "1:0", "round_number": 1, "pod_index": 0, "advance_rule": "wildcard", "is_final": false, "slots": [
    {"slot_index": 0, "source_kind": "seed", "source_seed": 2},
    {"slot_index": 1, "source_kind": "seed", "source_seed": 3},
    {"slot_index": 2, "source_kind": "seed", "source_seed": 4},
    {"slot_index": 3, "source_kind": "seed", "source_seed": 5}]},
  {"key": "2:0", "round_number": 2, "pod_index": 0, "advance_rule": "single", "is_final": true, "slots": [
    {"slot_index": 0, "source_kind": "seed", "source_seed": 1},
    {"slot_index": 1, "source_kind": "pod", "source_key": "1:0"},
    {"slot_index": 2, "source_kind": "pod", "source_key": "1:0"},
    {"slot_index": 3, "source_kind": "pod", "source_key": "1:0"}]}
]$json$::jsonb as pods;

select is(replace_gauntlet_shape(9511, '{"kind": "playoffs", "fieldSize": 5}'::jsonb, (select pods from shape5)), 'replaced', 'an empty gauntlet takes a shape');
select is((select count(*)::int from gauntlet_pods where season_id = 9511), 2, 'both pods are written');
select is((select format_settings->>'fieldSize' from season_phases where phase = 'playoffs' and season_id = 9511), '5', 'the phase is stored with the shape');
select is(
  (select count(*)::int from gauntlet_pod_slots s join gauntlet_pods p on p.id = s.pod_id
   where p.season_id = 9511 and p.round_number = 2 and s.source_pod_id = (select id from gauntlet_pods where season_id = 9511 and round_number = 1)),
  3, 'pod slots point at the pod their key names');
select is(
  (select count(*)::int from gauntlet_pod_slots s join gauntlet_pods p on p.id = s.pod_id where p.season_id = 9511 and s.player_id is not null),
  0, 'every slot is unseeded');

-- Replacing swaps the whole shape and the phase.
select is(replace_gauntlet_shape(9511, '{"kind": "playoffs", "fieldSize": 4}'::jsonb, $json$[
  {"key": "1:0", "round_number": 1, "pod_index": 0, "advance_rule": "single", "is_final": true, "slots": [
    {"slot_index": 0, "source_kind": "seed", "source_seed": 1},
    {"slot_index": 1, "source_kind": "seed", "source_seed": 2},
    {"slot_index": 2, "source_kind": "seed", "source_seed": 3},
    {"slot_index": 3, "source_kind": "seed", "source_seed": 4}]}
]$json$::jsonb), 'replaced', 'an unseeded shape is replaced');
select is((select count(*)::int from gauntlet_pods where season_id = 9511), 1, 'the old pods are gone');
select is((select format_settings->>'fieldSize' from season_phases where phase = 'playoffs' and season_id = 9511), '4', 'the new phase replaces the old');

-- Null pods keep the shape and store only the phase.
select is(replace_gauntlet_shape(9511, '{"kind": "playoffs", "fieldSize": 4, "shape": "custom"}'::jsonb, null), 'replaced', 'null pods store the phase alone');
select is(
  (select count(*)::int from gauntlet_pods where season_id = 9511)::text || ':' || (select format_settings->>'shape' from season_phases where phase = 'playoffs' and season_id = 9511),
  '1:custom', 'null pods keep the pods and store the new phase');

-- The phase's pick/ban format is the season's veto_format; a phase without one keeps it.
select is(replace_gauntlet_shape(9511, '{"kind": "playoffs", "fieldSize": 4, "shape": "custom", "settings": {"veto": "regular"}}'::jsonb, null), 'replaced', 'a phase naming a veto format is stored');
select is((select veto_format from season_phases where phase = 'playoffs' and season_id = 9511), 'regular', 'the phase''s veto format is stored on the playoffs phase');
select throws_ok(
  $$select replace_gauntlet_shape(9511, '{"kind": "playoffs", "fieldSize": 4, "settings": {"veto": "snake-draft"}}'::jsonb, null)$$,
  '23514', null, 'an unknown veto format is refused by the column check');

-- A malformed shape writes nothing.
select throws_ok(
  $$select replace_gauntlet_shape(9511, '{"kind": "playoffs", "fieldSize": 5}'::jsonb, '[{"key": "1:0", "round_number": 1, "pod_index": 0, "advance_rule": "single", "is_final": true, "slots": [{"slot_index": 0, "source_kind": "pod", "source_key": "9:9"}]}]'::jsonb)$$,
  'P0001', null, 'a slot naming an unknown pod raises');
select is((select format_settings->>'fieldSize' from season_phases where phase = 'playoffs' and season_id = 9511), '4', 'a raised replace keeps the old phase');

-- Not a gauntlet: nothing written.
select is(replace_gauntlet_shape(9512, '{}'::jsonb, (select pods from shape5)), 'no-playoffs', 'a season without playoffs is refused');

-- A seeded bracket is never replaced.
select replace_gauntlet_shape(9513, '{"kind": "playoffs", "fieldSize": 5}'::jsonb, (select pods from shape5));
update gauntlet_pod_slots set player_id = 95101
where pod_id = (select id from gauntlet_pods where season_id = 9513 and round_number = 1) and slot_index = 0;
select is(replace_gauntlet_shape(9513, '{"kind": "playoffs", "fieldSize": 4}'::jsonb, '[]'::jsonb), 'seeded', 'a seeded bracket is refused');
select is((select count(*)::int from gauntlet_pods where season_id = 9513), 2, 'a refused replace keeps the shape');

select * from finish();
rollback;
