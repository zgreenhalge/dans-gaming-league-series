-- `matches.skins_starting_side` holds the side SKINS started on for every kind of match, and is
-- `null` only while that side isn't known. A match whose sides a knife round decided has no side
-- before it is played; `writeMatchScore()` fills it from the scored match's `round_history`. This
-- fills it the same way for every scored match that still has none: the first round's winner and
-- the side it won on give SKINS' side (`skinsSideFromRoundHistory()`, src/lib/side-selection.ts).
-- A side already set is never changed.

update public.matches m
set skins_starting_side = case
  when first_round.winner = 'SKINS' then first_round.side
  when first_round.side = 'CT' then 'T'
  else 'CT'
end
from (
  select distinct on (mm.id)
    mm.id,
    r->>'winner' as winner,
    r->>'side' as side
  from public.matches mm
  cross join lateral jsonb_array_elements(mm.round_history) as r
  where mm.skins_starting_side is null
    and jsonb_typeof(mm.round_history) = 'array'
  order by mm.id, (r->>'n')::integer
) as first_round
where m.id = first_round.id
  and m.skins_starting_side is null
  and first_round.winner in ('SHIRTS', 'SKINS')
  and first_round.side in ('CT', 'T');
