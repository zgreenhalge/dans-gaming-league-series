# Match Replay & Events

The 2D match replay and core-events list (issue #121). Every uploaded CS2 demo is turned into a
**`replay.json`** payload that drives the match page's **Recap** tab (`MatchRecapTab.tsx`): a
**2D Replay** sub-tab rendered in-browser by **`<ReplayPlayer>`** on a canvas, with its core-events
list (kills, plants, defuses, round ends) docked alongside it as a synced panel, plus a map-level
**Heatmap** sub-tab (see below) built from the same artifacts. This is a sibling pipeline to
[`demo-ingestion.md`](./demo-ingestion.md): that path parses **stats** (which need human review before
they write scores); this path parses **positions/events** (which need no review, so it runs fully
async in GitHub Actions). Both pipelines parse demos through the same library — see
[`demo-parsing-reference.md`](./demo-parsing-reference.md) for external/community knowledge about it
and the CS2 demo format.

## Why GitHub Actions, not Vercel

Full-tick parsing (`parseTicks` over every wanted tick) and any future render/encode work are too
heavy for a Vercel function on the request path, and real in-engine footage (HLAE/GPU) can't run on
free/serverless infra. So all heavy compute runs in **GitHub Actions** and the result lands in R2 at a
deterministic key; Vercel only **dispatches** jobs and **reads** the finished payload.

### Three actors

- **App (Vercel)** — serves the Recap tab (2D Replay player + synced events panel, and the Heatmap
  sub-tab), and *dispatches* the GitHub jobs. No ffmpeg, no server canvas on the request path.
- **GitHub Actions** — all heavy compute (parse, render, radar extraction). See "Background jobs".
- **Client `<ReplayPlayer>`** — a canvas component that loads `replay.json` and plays it back
  interactively. The renderer.

## The `replay.json` contract

Locked as a typed schema in **`src/lib/replay/types.ts`** (`ReplayPayload`). Lock the shape there
before changing the extract code, the Action, or the player — they all contract against it. `REPLAY_SCHEMA_VERSION` is bumped on incompatible changes; the player refuses payloads it
doesn't understand.

Shape (see the types file for the authoritative, commented definition):

```
ReplayPayload {
  version, matchId, map, tickRate, frameRate,
  players: [{ id, name, faction, steamId }],
  rounds: [{
    round, startTick, endTick, freezeEndTick, isKnifeRound?,
    sideByFaction: { SHIRTS: 'CT'|'T', SKINS: 'CT'|'T' },
    frames:   [{ tick, players: [{ id, x, y, yaw, hp, alive, weapon }], bomb }],  // ~16 fps
    events:   [{ tick, type: 'kill'|'plant'|'defuse'|'round_end', … }],
    grenades: [{ type, throwerId, trajectory: [{tick,x,y,z}], detonateTick }],
    shots:    [{ tick, shooterId }],              // every weapon_fire → a tracer ray
    blinds:   [{ tick, playerId, duration }],     // player_blind → flash whiteout
    hurts:    [{ tick, playerId }],               // player_hurt → red damage blink
    bombCarrier: [{ tick, carrierId }],           // seed + pickups/drops (null = dropped)
  }]
}
```

`events[]` powers the synced events panel alongside the in-player timeline — one file, two views onto
the same data. Wingman has few players, so payloads are small (a few MB worst case, gzipped).

A dead player's `x`/`y`/`yaw` are frozen at their last known-alive tick rather than whatever the
engine reports once they're down (which drifts toward their next-round spawn) — `buildReplay()` does
this once per round while assembling `frames`, at the source, so `interpolatePlayers` (`playback.ts`)
draws a corpse that stays put with no special-casing of its own. `extractPlayerTrace`
(`aggregate.ts`) applies this same freeze itself too, as described in the Pathing tab section below.

### Extract code

**`src/lib/replay/extract.ts`** → `buildReplay()`. Runtime-agnostic: the **same** module runs in-app
and in the Action via `tsx`, so there is no logic drift. It reuses the stats path's primitives —
`parseEvent`, `parseTicks`, `parseGrenades`, the roster resolver, and `buildMatchContext` (round
structure + CT/T-by-faction + tick rate). `src/lib/replay/inputs.ts` (`getReplayInputs()`) resolves
the roster/sides/target-rounds/map from the DB and is shared by the dispatch path and the Action
script, mirroring the roster assembly in `POST /api/matches/[id]/demo/parse`.

**`buildReplaySegments()`**, in the same file, handles a match whose demo was recovered from multiple
recordings (a server restart mid-match — see `docs/demo-ingestion.md`'s "Multi-segment demos"). It's
a thin wrapper over `orchestrateSegments()` (`parsers/segmentOrchestrator.ts`), same as
`parseDemoFileSegments()`/`parseDemoSabremetricsSegments()`: parse each segment with `buildReplay()`
(threading `startingRealRound` through to `buildMatchContext` so a later segment's regulation/OT
side-swap lands on the right match-wide round), then `mergeReplayResults()` — a pure function,
unit-tested directly — concatenates each segment's `rounds` and sorts back into round-number order. A
`ReplayRound` is always fully contained in one segment (a restart only ever falls at a round
boundary), and nothing in the payload ever compares ticks *across* rounds, even within a single demo —
so a segment boundary between two rounds looks exactly like an ordinary round transition to the
client player, no special playback handling needed. `scripts/replay-extract.ts` reads the match's
demo manifest the same way the parse route does and calls `buildReplaySegments()` instead of
`buildReplay()` whenever it names more than one segment.

> **Round numbering gotcha:** `round_end` events carry `total_rounds_played` as the round that *just
> ended* (1-based). Every other in-round event — kills, plants, defuses, shots, blinds, hurts, bomb
> pickups/drops — is bucketed by **tick**, through one shared `roundForTick()` (`extract.ts`), into
> the round whose playback window (incl. the post-round span) covers it, rather than derived from
> `total_rounds_played + 1`: any of them can land in the post-round window *after* `round_end` has
> already bumped the counter, where the `+1` math would misfile it into the next round (whose tick
> precedes the live frames, so it'd never show — or, for a plant, read as happening before that round's
> own action has started). Every collector shares this one function rather than each re-deriving its
> own round-window scan, so a mid-round event can't attribute to a different round depending on which
> collector reads it.
>
> `roundForTick()` is the replay path's counterpart to the stats path's `roundOf()`
> (`parsers/_shared.ts`, see [`demo-ingestion.md`](./demo-ingestion.md)) — both exist to bucket a
> mid-round event by tick instead of the naive counter offset, but they gate on deliberately different
> windows and aren't merged into one primitive: `roundOf()` allows only the narrow gap up to the
> engine's own round-scoped netprop reset (`computeSettleTicks()`), the correction stats need to avoid
> double-counting a stat into the wrong round, while a replay round's window extends the full
> `POST_ROUND_SECONDS` past `round_end` that the player deliberately keeps on-screen — a window that
> wide would attribute stats to the wrong round far more often than the settle-tick correction it's
> meant to fix. Each function's window is sized for what it's actually used for, so they stay separate
> rather than sharing one implementation.

**Knife round (gauntlet/knife matches only):** regular-season matches pre-decide sides via the
map-ban/pick draft, so any knife round the server still plays is vestigial and stays excluded from the
replay, same as it's excluded from the score (see `docs/demo-ingestion.md#match-start-skipping-warmup-and-stray-knife-rounds`).
Gauntlet/knife matches have no pre-decided side — the knife round is what decides it, and
`matches.skins_starting_side` is stored only once the match is scored — so `buildReplay()` falls back to inferring
the starting side from the demo itself (`inferSkinsStartingSide()`, `parsers/sideInference.ts`), the
same fallback `parseDemoFile()`/`parseDemoSabremetrics()` already use for the score/sabremetrics path;
a stored value still wins when both exist, with a disagreement surfaced as a warning. Without this
fallback the side is unresolvable and `buildMatchContext()` returns zero rounds regardless of how much
of the demo actually parsed cleanly. It's also called with `includeKnifeRound: true` for these matches
(`inputs.isGauntlet`, resolved by `getReplayInputs()`) and the knife round is pulled back in as its own
leading `ReplayRound` with
`isKnifeRound: true`. It doesn't count toward the score: its `round_end` event carries
`winnerFaction: null` (only the raw `winnerSide` is known — which faction that side belongs to isn't
decided yet) and it isn't in `context.rounds`, the source `buildRoundSides()`/side-split/score math
reads from. Its `sideByFaction` is **borrowed from round 1** purely so player dots keep a consistent
team color through the knife round rather than a meaningless default — it is not the round's real
side. The client (`ReplayPlayer.tsx`, `MatchRecapTab.tsx`) labels it "Knife Round" instead of a round
number.

**Freeze-time trim + post-round:** each round opens with ~15s of freeze/buy time where everyone
stands in spawn — dead air for a replay. The extract begins each round's frames only
`PRE_LIVE_SECONDS` (≈1s) before `round_freeze_end`, skipping the rest. This both tightens playback and
shrinks the payload. `round_freeze_end`'s own tick is kept as `ReplayRound.freezeEndTick` — the round
clock's zero point (see "Client renderer" below) — separately from the trimmed `frames[]` window. If a
demo has no `round_freeze_end` events the full freeze time is kept (with a warning) and `freezeEndTick`
falls back to `startTick`, so the clock still runs, just from the top of freeze time instead of live. At
the other end, frames continue `POST_ROUND_SECONDS` (≈7s) **past** `round_end` to show the post-round,
capped at the next `round_start` so they never bleed into the following round's (trimmed) freeze.
`ReplayRound.endTick` stays the `round_end` tick — events reference it — while `frames`/`roundTickRange()`
cover the extended window; grenades are bucketed over the extended range too, so a smoke thrown at round
end still blooms into the post-round.

**Tracers & grenade effects:** `shots[]` (one per `weapon_fire`, just `tick` + `shooterId`) drives a
faint tracer ray for **every bullet**. The event carries no impact point *and* its position/yaw props
are unreliable, so `shotTracersAt()` casts the ray from the shooter's **interpolated frame position**
along their current yaw at render time (skipping a shooter who isn't in-frame/alive) — no dependence on
fragile event props. Kills keep their own brighter attacker→victim tracer. Grenade detonations linger
and are sized per type in `GRENADE_EFFECT` (`playback.ts`): smoke blooms wide for ~18s,
molotov/incendiary burn ~7s with the incendiary covering a larger area, HE's blast rings its real ~350
unit radius for ~0.6s, decoy lasts ~15s as a dot that *pulses* (it pops gunshots intermittently —
`activeGrenadesAt` gates its `fade` with a duty cycle), and flash is a brief point pop. `draw.ts` renders
the AoE in world units via `projector.scaleLength()`, drawing smoke as a **soft cloud** (`drawSmokeCloud`
— a dense core ringed by translucent puffs that slowly rotate with the tick, `SMOKE_SPIN_RATE`),
molotov/incendiary as **flickering fire** (`drawFire` — warm tongues whose size/alpha pulse with the
tick), and HE as an **expanding blast ring** (`drawHeBlast` — a small core plus a ring at the true AoE
radius, so the glyph doubles as an at-a-glance readout of who was caught in range) so none of them read
as the same flat disc. Flash/decoy get **distinct point glyphs** (radiating spokes — a blinding flare —
/ pulsing ring-dot). The planted bomb is a **C4 icon** (body + blinking light), not a dot;
when the round ends by `bomb` (the C4 detonates at the plant site on the `round_end` tick), `bombStateAt`
drops the icon and `bombExplosionAt` surfaces a brief **blast** (`drawExplosion` — expanding shock ring +
fireball) over the post-round window — both derived from the existing plant/round_end events, no schema
change. `detonateTick` is the tick the projectile reaches its **resting** position (not the last emitted
tick), so a smoke/fire blooms where and when it lands instead of late. In the kill feed, fire kills
(engine weapon `inferno`) are relabeled to the actual `molotov`/`incendiary` by matching the attacker's
most recent fire grenade (`killWeaponLabel`).

**Player status effects:** `blinds[]` (`player_blind`, with `blind_duration`) and `hurts[]`
(`player_hurt`) drive per-player overlays computed by `flashAt()` / `hurtAt()` and merged onto each
`ViewPlayer` in `viewStateAt` (alive players only). A flash whites the dot out fully and fades back to
team color over the blind duration; damage blinks it red over `HURT_BLINK_SECONDS` — fire ticks
re-trigger the blink for a steady burn. `draw.ts` paints these as fading alpha overlays on the dot
(red under, whiteout on top), so no CSS color parsing/blending is needed. The living player's dot also
encodes **remaining HP**: the team-colour fill rises from the bottom of the dot with `hp/100`
(`fillHpSegment`), leaving the missing chunk dimmed, so a hurt player reads as a partly-drained dot.

### Known limitations

- **Bomb is tracked without reading the C4 entity.** `frame.bomb` stays `null` (per-tick C4 entity
  position isn't exposed by the parser). Instead `round.bombCarrier` holds carrier change-points:
  a round-start **seed** (who holds `weapon_c4` in `inventory` at the first rendered tick — one cheap
  `parseTicks` over just the per-round start ticks, not every tick) plus `bomb_pickup`/`bomb_dropped`
  changes. `bombStateAt()` resolves it — carried bombs ride the carrier's interpolated position, a
  dropped bomb sits where the carrier was at the drop tick, and a `plant` event takes priority once
  the bomb is down. Dropped position is therefore the drop-spot approximation (the carrier's location),
  not the physics-settled entity — accurate in essentially every real case.
- **Parser field names are validated by a real run.** Position/weapon prop names (`X`, `Y`, `yaw`,
  `health`, `is_alive`, `active_weapon_name`), grenade fields, and `player_blind`'s `blind_duration`
  are read defensively (`pick()` tries several candidate keys). The first real Action run against an
  uploaded demo is the validation step — `buildReplay()` returns `notices` (surfaced as `::notice`)
  with the **captured counts** (`N shots, M blinds, K hurts, …`) and `warnings` (surfaced as
  `::warning`) including an explicit one per array that comes back empty, so a drifted field name
  (which makes a fail-soft collector silently return nothing) is visible without opening the demo.
  `shots` deliberately avoids event position/yaw props (it stores only `tick` + `shooterId`) precisely
  because those were unreliable, and filters `weapon_fire` to firearms only (`isBulletWeapon`) so
  grenade throws and knife swings don't draw tracers.

## Client renderer

The 2D Replay sub-tab is `<ReplayPlayer>` (`src/components/ReplayPlayer.tsx`), a canvas component
loaded lazily with `ssr: false` (its payload fetch + RAF loop are browser-only). It fetches the full
payload from **`GET /api/matches/[id]/replay/payload`** — which streams the gzipped `replay.json`
straight from R2 with `Content-Encoding: gzip` — only when the user opens the sub-tab, so the
multi-MB payload never bloats the server-rendered match page. The synced events panel next to it is
server-rendered up front from the much smaller, stripped `getReplayEventsView` projection instead.

The render is split into **three pure, runtime-agnostic modules** so the browser player and any
future headless renderer can share one code path with **no draw drift**:

| Module | Responsibility |
|---|---|
| `src/lib/replay/project.ts` | world (x,y) → canvas px. `autoFitProjector` (fit the payload's bounding box; default) and `calibratedProjector` (a map's radar triplet) behind one `Projector` interface. `projectorFor()` picks. |
| `src/lib/replay/playback.ts` | `viewStateAt(round, tick, tickRate)` — interpolates positions between downsampled frames (shortest-path yaw lerp), reconstructs planted-bomb state from plant/defuse events, and resolves active grenades / tracers / kill-feed by tick window. Also the round clock: `roundClockSeconds(round, tick, tickRate)` counts up elapsed seconds since `freezeEndTick` (the server's configured round-time limit isn't in the payload, so counting up is the value that's always correct regardless of server config) and `formatClock()` renders it `m:ss`; both build on the shared `ticksSince(tick, referenceTick)` primitive that also zeroes a Pathing ghost trace to its round's start (`aggregate.ts`), so the two "ticks since a reference point" computations can't drift apart. |
| `src/lib/replay/draw.ts` | `drawScene()` — paints one moment onto a structural `Ctx2D` (the Canvas2D subset used), taking colors from a passed `ReplayTheme` — the player reads CSS vars, so a future non-DOM renderer would just pass its own theme. No DOM, no React. |

`<ReplayPlayer>` is the thin shell: a DPR-aware canvas sized by `ResizeObserver`, a RAF clock that
advances `tick` (auto-advancing across rounds), and the controls (play/pause, rewind 10s, 0.5–4×
speed, round jump, scrubber, and a live round clock). The scrubber and the round clock are both
uncontrolled and synced imperatively each frame (`scrubRef`/`clockRef`) to avoid a per-frame React
re-render. It also accepts an optional `jump={{ round, n, tick? }}` prop: clicking a round header
jumps to that round's start, and clicking an event seeks to that event's exact tick within its round
(the `n` nonce lets a repeat click on the same target re-fire). The pure modules are unit-tested in
`src/lib/replay/replay.test.ts` (`npm test`).

The RAF tick-advance itself — advance `tickRef` by `tickRate * speed` ticks/sec, clamped to a max,
redraw every frame, fire a callback on reaching the max — is shared as `useReplayClock`
(`src/components/useReplayClock.ts`) so `<ReplayPlayer>` and the Pathing tab's `<PlayerRoundOverlay>`
(below) can't diverge on the advance math; only what happens at the max differs (advance to the next
round vs. stop the aggregate clock).

**Synced events panel:** the 2D Replay sub-tab docks a `SyncedEventsPanel` (`MatchRecapTab.tsx`)
beside the canvas on wide screens (below it on narrow ones) — the core-events list, grouped by round,
auto-scrolling the active round's header to the top of the panel as playback enters it (not per
event — moving between events already in view doesn't re-trigger a scroll) and highlighting the
event at the player's current tick, and seeking the player to a round or an exact event on click.
`MatchRecapTab` measures `<ReplayPlayer>`'s rendered height with a `ResizeObserver` and passes it down
as the panel's fixed height (falling back to a `max-h-64` cap until the first measurement lands), so
the panel is always a box the same height as the player, scrolling its own overflow internally. The
round auto-scroll drives the panel's own `scrollTop` directly (`container.scrollBy` against the
round header's and container's `getBoundingClientRect()` delta) rather than `Element.scrollIntoView`,
which would walk up and scroll every scrollable ancestor — including the page — to bring the round
into view; only the panel's internal scroll position ever moves. Auto-follow backs off while the user
is actively scrolling the panel (wheel/touch/scrollbar drag) and resumes once they stop, so it doesn't
fight someone reading back through the feed. `<ReplayPlayer>` reports its position via an
`onPosition(round, tick)` callback fired once per drawn frame; `MatchRecapTab` derives the highlighted
event from it and only calls `setState` when that derived event actually changes, so the panel doesn't
re-render at playback rate — the per-row highlight is driven by that single value, so it always tracks
exactly one row and clears off a clicked row the moment playback reaches the next event.

**Pen tool:** a second, transparent `<canvas>` (`annotationCanvasRef`) sits absolutely positioned
over the replay canvas for telestrator-style marks — pen, box (drag from a corner, unfilled), and
eraser tools; three grenade "stickers" (smoke/molotov/HE, placed with one click, fixed to the
effect's real AoE size — see below); a 5-color palette for pen/box; and Undo/Clear. All of it is
local to the tab: nothing is written beyond the component's own `strokesRef`, there is no
save/persist/share path, and marks are wiped whenever the round changes (they're drawn over that
round's positions specifically) or the player unmounts.

Marks are kept as vector data in `strokesRef`, not just canvas pixels, so a resize (which
necessarily wipes the overlay's bitmap) repaints cleanly at the new size instead of losing the
drawing. Pen points and box corners are normalized 0–1 against the board's side, like the rest of
the annotation math. Grenade stickers store only their (also normalized) center — their radius is
*not* stored, and is instead re-derived at every paint from `grenadeEffectRadius()`
(`src/lib/replay/playback.ts`, the same lookup the live smoke/fire/HE effect rendering uses) run
through the current `Projector.scaleLength()`, so a sticker reads as the grenade's true size under
both auto-fit and calibrated-radar projections and stays correct across zoom/resize — the same
reasoning that keeps `draw.ts`'s live effect AoE rings accurate. Sticker fill/ring colors reuse the
exact hex values `readTheme()` assigns to the live smoke/fire/HE rendering (`STICKER_COLORS`), so a
placed sticker looks like the real effect, not a lookalike.

Undo keeps a stack of pre-mutation snapshots of `strokesRef` (`historyRef`, capped at
`MAX_UNDO_HISTORY`) — every commit (a finished pen/box stroke, a placed sticker), erase, and Clear
pushes one first, so Undo pops back to exactly the prior state regardless of which action ran. The
overlay only captures pointer input (via the Pointer Events API, covering mouse/touch/pen uniformly)
while a tool is selected — `pointer-events: none` otherwise — so it never blocks the scrubber/
controls below it or the replay itself when annotating is off. The eraser removes whole strokes/
stickers it touches (hit-tested against each one's geometry — a sticker's disc uses the same
projector-derived radius as its paint) rather than compositing pixel-level erasure.

## Heatmap tab

Kill/death/grenade locations on `/maps/[slug]`, respecting the season filter (shared with the rest
of the page) plus a CT/T side toggle, a per-player filter, and per-layer toggles, plotted via the shared `project.ts`
(real radar when calibrated, else auto-fit) over the `heatmap.json` artifacts each match's
`replay-extract` run produces — there is no separate Action for this. The client fetch is **lazy**:
`MapHeatmap` (with the shared `useMapRadar` hook) fetches the points only when the Heatmap tab
opens — it POSTs the map's match ids to `/api/maps/[slug]/heatmap`. The route also resolves the
display names of every `playerId` present in the returned points (`getPlayersById()`) and returns
them alongside as `players`, so `MapHeatmap` can offer a per-player filter dropdown without a second
roster fetch. `MapHeatmap` then renders the density additively on a canvas, with grenades drawn as
their effect area. (Decoys are excluded from `heatmap.json` entirely — `buildHeatmapPoints()` skips
them; they carry no signal worth plotting and the tab has no decoy layer.)

**Precomputed rollup (issue #127).** `replay-extract`'s `map-rollup` stage maintains a single merged
`maps/<slug>/heatmap.json` (`MapHeatmapRollup`, read via `getMapHeatmapRollup()`) covering every match
`getMatchIdsForMap()` resolves for the map, rebuilt each time any one of those matches is
(re-)extracted. The route calls `getMapHeatmapPoints(slug, matchIds)`, which reads that rollup first
and falls back to the per-match fan-out (`getMapHeatmap()`, one R2 GET per match) for only the
requested match ids the rollup's own `matchIds` list doesn't include — a map with no rollup yet, or a
match `getMatchIdsForMap()` doesn't (yet) resolve for the map (e.g. a played match whose score isn't
recorded when this stage runs) — so the response is always correct, and a single R2 read once the
rollup covers a map, regardless of match count. The route itself does no merging; that lives in the
query layer alongside the rollup reader, the same shape as `getPlayerRoundTraces()` below.

The rebuild is always a **full** recompute from the per-match `heatmap.json` artifacts (via
`getMatchIdsForMap()` + `getMapHeatmap()`, both driven by the *same* resolved match-id list so the
rollup's `matchIds` and its `points` can never disagree on which matches are included), never an
incremental patch onto the previous rollup. That makes it idempotent and self-healing: concurrent
extracts on the same map (e.g. a `replay-extract-all` backfill matrix) may race and overwrite each
other's rollup write, but each writer computes a fully-correct snapshot from whatever's already in R2,
and every match's own extract rebuilds again on its way to `ready` — so the map converges without any
locking. The rebuild is fail-soft (a `::warning::`, not a thrown error) so a rollup hiccup never fails
the match's own, already-successful replay.

Each point carries the DGLS `player_id` of its actor (attacker for `kill`, victim for `death`,
thrower for a grenade) as `playerId` (`HEATMAP_SCHEMA_VERSION` 2). A point with `playerId: null` is
simply excluded once a player filter is applied; re-extracting that match's replay
(`replay-extract-all`, see "Background jobs" below) backfills it.

`MapHeatmap` is reused in two more places (#128), both passing explicit match-id sets to the same
component/route: the **Recap tab**'s *Heatmap* sub-tab scopes it to the single match
(`matchIds={[matchId]}`), and the **Scouting Report**'s *Map Intel* sub-tab plots the picked map's
full history (`getMatchIdsForMap()` resolves the ids server-side, passed down through
`MatchTabView` → `ScoutingReport`). No new aggregation path — same rollup-first POST to
`/api/maps/[slug]/heatmap`.

The player loads a map's calibration via `GET /api/maps/[slug]/calibration` + `…/radar` and switches
`projectorFor()` to the calibrated branch (auto-fit fallback when uncalibrated). There is no in-site
manual radar-calibration/correction UI — `radar-build`'s automated extraction from the workshop VPK
has proven accurate across the whole map pool (it calibrated the entire pool by running the Action
from the Actions UI), so one wasn't needed.

## Pathing tab

Replays every round a chosen player played on one map **at once**, each round's clock zeroed to its
own start so the same player's many rounds move simultaneously as translucent, additively-blended
ghosts — common paths/timings read as brighter density (issue #128). The pure extraction lives in
`src/lib/replay/aggregate.ts`: `extractPlayerTrace(matchId, round, playerId, faction)` pulls one
player's `frames[]` out of a `ReplayRound` into a `PlayerTrace` (positions re-timed via `playback.ts`'s
`ticksSince(tick, round.startTick)`, `durationTicks` = the round's playback length), and
`traceStateAt(trace, t)` interpolates it at an arbitrary shared-clock tick, returning `null` once `t`
is past that round's own end — so a short round's ghost simply vanishes while longer rounds keep
playing. Both are runtime-agnostic (no DOM, no fetch), reusing `playback.ts`'s
`lerp`/`lerpAngle`/`roundTickRange`/`ticksSince` so the interpolation matches the single-round player
exactly.

**On death**, `extractPlayerTrace` stops reading that round's frames the moment it sees the player
dead — it appends one final frame frozen at their last known-alive position and reads no further, so
the ghost reads as a corpse marker sitting where they actually died. `traceStateAt`'s end-of-frames
clamp then holds that frozen position for the rest of the round. This re-applies the same freeze
`extract.ts` does at the source (see above): a stored `replay.json` reflects whatever `extract.ts`
produced it at extraction time, not the current code, so `extractPlayerTrace` freezes independently
rather than assuming every payload it's handed is already frozen. If the player is already dead on
the very first frame they appear in (no prior alive position exists to freeze at), that frame's own
position is used as a last resort instead — a possibly-imprecise corpse marker beats the round
silently vanishing from the overlay and its round count.

**Survivors** stop at `round.endTick` for the same reason: `round.frames` (`extract.ts`) deliberately
keeps a few seconds *after* `round_end` so the single-round 2D Replay can show the post-round window,
but CS2 resets players toward their next-round spawn during that window — movement that isn't part of
the round itself. Reading past `endTick` would make a surviving player's ghost snap back toward spawn
instead of staying put where the round actually ended; `traceStateAt`'s end-of-frames clamp freezes
them there the same way it freezes a death.

The shared renderer, `<PlayerRoundOverlay>`
(`src/components/PlayerRoundOverlay.tsx`), takes a `PlayerTrace[]` + `tickRate` + map slug and owns the
canvas, radar background (`useMapRadar`), CT/T side toggle, and a play/pause/speed/scrub transport
driven by one clock shared across every trace (via `useReplayClock`, same hook `<ReplayPlayer>` uses —
see "Client renderer" above) — it doesn't care how the traces were sourced, so both scopes below reuse
it as-is:

- **Match-scoped** (`MatchRecapTab`'s *Pathing* sub-tab, `MatchPlayerTrails.tsx`): picks one of
  the match's 4 rostered players and overlays every round of *that one match* they played. Fetches its
  own copy of `replay.json` from the existing `GET /api/matches/[id]/replay/payload` (same endpoint the
  2D Replay sub-tab uses) rather than sharing state with it, matching the Heatmap sub-tab's
  independent-lazy-fetch pattern, and extracts traces client-side.
- **Career-scoped** (the player page's *Pathing* tab, `PlayerTrailsTab.tsx`): the tab itself is
  hidden unless `PlayerHistoryRow.replay_status === 'ready'` for at least one of the player's matches
  (`PlayerView.tsx`, see `docs/patterns.md`'s tab-visibility rule) — a played match alone isn't enough,
  since it may not have a generated replay yet. Once shown, it picks one map from the player's
  (season-filtered) history, restricted the same way to matches with a ready replay, then POSTs that
  map's match ids **and slug** to `POST /api/players/[id]/replay-trails`, which calls
  `getPlayerRoundTraces()` (`src/lib/queries/replay.ts`).

**Precomputed rollup (issue #127).** `getPlayerRoundTraces()` reads the map's trace rollup
(`maps/<slug>/traces.json`, a `MapTraceRollup` read via `getMapTraceRollup()`) first, filtering it to
the requested player and match ids — one R2 GET total once the rollup covers the map. Three tiers,
cheapest first: the rollup; `getMapTraces()` reading each remaining match's own compact
`<matchId>/traces.json` directly (`missingIds()`, `src/lib/queries/_shared.ts`, computes the delta at
each tier); and `fetchPlayerTracesFromReplay()`'s full `replay.json` fan-out (one R2 GET of the whole
payload per match, reading the player's `faction` straight off each payload's own roster and
flattening every match's `extractPlayerTrace()` results) for whatever match has no `traces.json` in
R2 at all. Matches without a ready replay, or where the player isn't on the roster, are silently
skipped at every tier.

The rollup itself is built from a smaller intermediate: `replay-extract`'s `traces` stage writes a
compact per-match `<matchId>/traces.json` (`MatchTraceArtifact`, via `buildMatchTraces()`) holding
every rostered player's `PlayerTrace[]` — positions only, none of `replay.json`'s events/grenades/
shots/blinds/hurts — derived from the same payload the 2D Replay player reads, so there's no second
source of truth. The `map-rollup` stage then merges these compact per-match artifacts (via
`getMapTraces()`) across every match on the map into the single rollup, exactly mirroring the
Heatmap tab's rollup: a full recompute from source on every affected match's extract, never an
incremental patch, so it's idempotent, self-healing under concurrent extracts on the same map, and
fail-soft (never fails the match's own replay). See the Heatmap tab section above for the full
reasoning — both rollups are rebuilt together in the same `map-rollup` stage.

## Background jobs (GitHub Actions)

Three workflows, all triggered via `workflow_dispatch` — from the app (`GITHUB_DISPATCH_TOKEN`,
scoped to `Actions: write`) or manually (Actions UI). They follow the generic job conventions in
[`github-actions.md`](./github-actions.md) (SHA-pinned actions, least-privilege `permissions:`,
`timeout-minutes`, the `stage()`/`background_jobs` state machine); this section covers what's
replay-specific.

Action A's auto-dispatch fires only once, alongside `demo_ingest`'s own auto-dispatch, off the same
`map_result` remote-log event — a manual re-parse of either the stats (`demo_ingest`) or replay
pipeline goes through its own dedicated dispatch route (`/api/matches/[id]/demo/dispatch` or the
Recap tab's Generate/Retry button) and never re-triggers the other. `/api/ingest/matchzy-log` skips
the auto-dispatch entirely if a `replay_extract` row already exists for the match, so a retried event
can't double-fire it. Both Actions pull the demo directly from DatHost themselves if it isn't already
in R2 (`fetchFromDathost.ts`) rather than waiting for it to be pushed — when a `demo_ingest` row is
actually claimed for the match, `replay-extract.ts` treats it as the pull's owner, polling R2 for its
pull to land (much cheaper than DatHost) before falling back to pulling independently, so the two
Actions don't both download and re-upload the same demo.

Once it has the demo bytes, `replay-extract.ts` also waits for (and defers to) `demo_ingest`'s own
verdict on the *same* demo (`awaitDemoIngestVerdict()`, bounded the same as `fetchFromDathost.ts`'s own
fetch ceiling): a demo `demo_ingest` quarantined or a human dismissed is known-bad, and parsing it here
would just reproduce whatever data-quality problem tripped that verdict — a truncated demo's ticks
parse without error, but its player traces come out empty, "succeeding" into a garbage replay rather
than failing loudly the way a bad score at least gets quarantined. On a known-bad verdict, the job
exits cleanly (not a crash) with `replay_status: 'failed'` and a message pointing at the demo review,
writing nothing — any existing `replay.json`/`heatmap.json`/`traces.json` from an earlier good extract
is left untouched. A `demo_ingest` failure (the Action itself broke, not the demo) doesn't gate this —
that says nothing about whether the demo bytes are bad, so replay-extract still tries independently.

| Action | Trigger | Output |
|---|---|---|
| **A — `replay-extract`** | auto, on match end (`/api/ingest/matchzy-log`'s `map_result` handler — `REPLAY_AUTO_DISPATCH=false` is the manual override) or manual (Recap tab / admin `POST /api/matches/[id]/replay/dispatch`) | `replay.json`, compact `heatmap.json` **and** `traces.json`, plus a rebuild of the map's `heatmap.json`/`traces.json` rollups → R2 (`.github/workflows/replay-extract.yml` + `scripts/replay-extract.ts`) |
| **A′ — `replay-extract-all`** | manual (Actions UI / dispatch) | re-runs A for **every** match with a demo, as a matrix (`replay-extract-all.yml` + `scripts/list-demo-matches.ts`) |
| **B — `radar-build`** | per map (Actions UI, or admin `POST /api/maps/[slug]/radar/dispatch`) | radar PNG → R2 `maps/<id>/radar.png` + `maps` row calibration (`radar-build.yml` + `scripts/radar-build.ts`) |

> **Backfilling a logic/schema change:** when the extract, heatmap, or trace output shape changes
> (e.g. the post-round-kill fix, or a future `HEATMAP_SCHEMA_VERSION`/`TRACE_SCHEMA_VERSION` bump),
> run **`replay-extract-all`** to re-extract existing artifacts — this also (re)populates every
> affected map's rollups, since `map-rollup` runs as part of each match's own extract. It enumerates
> matches with a `<id>/game.dem` in R2 (`list-demo-matches.ts`; `only_missing` skips ones
> that already have a `replay.json`) and fans out Action A as a `max-parallel: 3` matrix.
> The Action runs the dispatched ref's code, so dispatch it on the branch/`main` that has
> the fix.

### Stage lists

Each job's ordered `stage()` list (see [`github-actions.md`](./github-actions.md#conventions-every-job-follows)
for what stages are and how they're surfaced):

`replay-extract`: `validate → download-demo → decompress → demo-status → parse-ticks → parse-events →
parse-grenades → assemble → gzip → upload → heatmap → traces → map-rollup → done`.
(`buildReplay()` does the three parse stages plus `assemble` in one library pass; they're surfaced as
ordered stages around that call for progress. `demo-status` is `awaitDemoIngestVerdict()` (see above) —
the job exits cleanly here, before any parsing, on a known-bad verdict. `heatmap` builds + uploads the
`heatmap.json` points artifact; `traces` builds + uploads the `traces.json` per-player trace artifact;
`map-rollup` rebuilds the map's merged `heatmap.json`/`traces.json` rollups from every match on the
map — see the Heatmap/Pathing tab sections above. `map-rollup` is fail-soft: a hiccup there logs a
`::warning::` and leaves this match's own already-`ready` replay untouched.)

`radar-build`: `validate-workshop-id → steamcmd-download → extract-vpk → decode-vtex →
compute-calibration → upload-radar → upsert-map → done`. The deterministic parsing
(`parseOverview()` in `radar.ts`; `workshopIdFromUrl()` in `src/lib/workshop.ts`) is unit-tested; the SteamCMD/Source2Viewer
orchestration is best-effort and isolated — a choke leaves the map uncalibrated (auto-fit fallback),
never blocking playback.

## Schema

Schema changes are applied to the live project and ported into `supabase/migrations/` (see
[`e2e.md`](./e2e.md)). RLS is on with no policies for these tables, so only the service-role key
reaches them — Actions write with it and the app reads server-side. Outputs live at deterministic R2 keys, so there are **no URL columns on
`matches`** — derive the key from the match/map id.

**`matches`** — denormalized status cache for cheap match-page reads (mirrors the existing
`round_history` precedent):

| Column | Type | Purpose |
|---|---|---|
| `replay_status` | text | `none\|queued\|running\|ready\|failed` — gates the Recap tab's 2D Replay/Heatmap sub-tabs |

**`maps`** — calibration columns (workshop link already present):

| Column | Type | Purpose |
|---|---|---|
| `radar_image_url` | text | R2 path to the extracted top-down radar PNG |
| `radar_pos_x`, `radar_pos_y` | real | world→image origin offset |
| `radar_scale` | real | world units per pixel |
| `radar_source` | text | `'vpk'` \| `'auto'` \| `'manual'` |

**`background_jobs`** — latest-run state only, NOT a log; shared with every other background-job
pipeline (`demo_ingest` — see [`hosting.md`](./hosting.md) — `radar_build`, and `ehog_recompute` — see
[`ehog.md`](./ehog.md) — as well as `replay_extract`):

| Column | Type | Notes |
|---|---|---|
| `id` | bigint pk | |
| `job_type` | text | `replay_extract\|radar_build\|demo_ingest\|ehog_recompute` |
| `match_id` | fk → matches, null | target (extract, ehog_recompute) |
| `map_id` | fk → maps, null | target (radar_build) |
| `status` | text | `queued\|running\|succeeded\|failed\|canceled` |
| `stage` | text | current named stage |
| `error_message` | text | on failure |
| `gh_run_id` / `gh_run_url` | bigint / text | deep-link to the run |
| `requested_by` | fk → players, null | who triggered a manual dispatch |
| `created_at`/`started_at`/`finished_at`/`updated_at` | timestamptz | |

**Retention is bounded by design — no cleanup job.** One row per `(job_type, match_id)` (and
`(job_type, map_id)` for radar), **upserted** on each dispatch — it holds only the latest run's state.
Add a **unique index on `(job_type, match_id)`** (the extract script upserts with
`onConflict: 'job_type,match_id'`). This bounds the table to ~`matches×3 + maps` rows forever and *is*
the dedup guard. GitHub retains full run history/logs (~90d) as the audit trail; `ehog_recompute` has
no GitHub Action run behind it (it calls the Vercel Python function directly), so its row's
`gh_run_id`/`gh_run_url` stay null.

## R2 keys

| Key | Object |
|---|---|
| `<matchId>/game.dem` | uploaded demo (`demoKey()`) |
| `<matchId>/replay.json` | gzipped replay payload (`replayKey()`) |
| `<matchId>/heatmap.json` | gzipped compact heatmap points (`heatmapKey()`) |
| `<matchId>/traces.json` | gzipped compact per-player trace artifact (`traceKey()`) |
| `maps/<slug>/heatmap.json` | gzipped merged heatmap rollup for the map (`mapHeatmapKey()`) |
| `maps/<slug>/traces.json` | gzipped merged trace rollup for the map (`mapTraceKey()`) |
| `maps/<mapId>/radar.png` | extracted top-down radar (`radarKey()`) |

Both `getR2Object()`/`putR2Object()` helpers live in `src/lib/r2.ts`. The two `maps/...` key families
use different identifiers: the heatmap/trace rollups are keyed by **slug** (`mapSlug()` of the map's
recorded name), since not every map has a `maps` table row — only calibrated ones do — while the
radar PNG is keyed by the `maps` table's numeric id, which calibration always creates.

## Required secrets / env

The Action needs these as **GitHub Actions secrets** (same values as the app's env): `NEXT_PUBLIC_SUPABASE_URL`,
`SUPABASE_SERVICE_ROLE_KEY`, `CLOUDFLARE_R2_ACCOUNT_ID`, `CLOUDFLARE_R2_ACCESS_KEY_ID`,
`CLOUDFLARE_R2_SECRET_ACCESS_KEY`, `CLOUDFLARE_R2_BUCKET_NAME`. The app additionally needs a
**least-privilege token with `actions:write`** (fine-grained PAT or GitHub App) to dispatch the
workflow — see the dispatch endpoint.
