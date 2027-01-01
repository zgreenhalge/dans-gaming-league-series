@AGENTS.md

**New to this codebase (human or agent)?** All reference docs live in [`docs/`](./docs/) —
[`docs/README.md`](./docs/README.md)'s index table maps every area (routes, formulas, hosting,
replay, CSS, …) to its owning doc; treat that table as authoritative rather than any list here, since
it's the one place new docs get added. Read [`docs/glossary.md`](./docs/glossary.md) first: it
defines DGLS-specific domain terms (gauntlet, H2H, faction, RWR, etc.) and maps concepts to the files
that implement them. [`docs/season-lifecycle.md`](./docs/season-lifecycle.md) then walks a season
end to end — each stage, who acts, what gates it, and the route or function behind it. For
cross-cutting conventions every change should follow, see [`docs/patterns.md`](./docs/patterns.md).

When citing code in docs, comments, or commits, reference it by **symbol name** (e.g.
`getGauntletStats()` in `src/lib/queries/gauntlet.ts`), never by line number — line numbers rot. See
[`docs/patterns.md`](./docs/patterns.md).

## Guiding philosophy

**Keep it simple and learnable.** Prefer straightforward solutions over clever ones. Every implementation choice should be easy to understand, modify, and extend without needing to unravel abstractions. When there are two ways to do something, pick the one a newcomer could follow. This is a real constraint — favor obvious code over abstraction.

**Always prefer extracting/abstracting shared logic whenever possible.** If you're about to write a join/aggregation/derivation that already exists elsewhere (even inline in a component), factor it into a shared helper (`src/lib/queries/` or `src/lib/util.ts`) and have both call sites use it — don't let two copies of the same logic drift apart.

**Artifacts describe the present, not the past.** Docs, code comments, config `note` fields — everything committed describes how things *are*, never how they changed. No dates, no changelog prose, no "previously / used to / re-enabled." This is a hard rule: see AGENTS.md's "Artifacts describe the present, not the past" and [`docs/patterns.md`](./docs/patterns.md). The lone exception is a deliberate decision log kept to avoid regressing to known-bad config.

## Working with the user

- **Questions and planning requests are not implementation triggers.** When the user asks "what could we do about X?" or asks for a plan, respond with analysis and stop — don't start editing until they say to proceed.
- **Read the doc that owns the area before changing code in it.** [`docs/README.md`](./docs/README.md)'s index table maps every area to its doc — check it rather than assuming from memory, since new docs get added there first. `docs/patterns.md`'s "Read the doc that owns the area" section has a quick-reference for the most common cases. The cross-cutting design heuristics — KISS, YAGNI, DRY, WYSIWYG, SOLID-as-modules, POLA — live in [`docs/patterns.md`](./docs/patterns.md). Reading first beats reverse-engineering, and you update the relevant doc in the same change that alters its behavior.
- **The user verifies UI on the deployed preview (often on their phone), not localhost.** Don't spin up the dev server to self-diagnose a visual change — you can't see the result and they don't expose localhost to the internet. Finish the change, hand it back, and let them test. Use `npm run build` to catch type/lint errors, not the dev server to "check" UI. **A preview exists only while the branch has an open PR** — pushes to a branch with no PR don't deploy ([`docs/vercel.md`](./docs/vercel.md)), so the preview to test appears once the PR is opened. **Admin-only UI can't be verified on a preview** (previews have no admin access): don't make a preview check a PR requirement for it — it gets checked after merge, or locally on the rare occasion that's worth doing.
- **When a number looks wrong, investigate the data before changing code.** Stats often look off because matches were entered out of chronological order — not because the logic is broken. Confirm the data is what you think it is before restructuring a query or derivation to "explain" an anomaly. Reverting a needless logic change costs more than a `select`.
- **Git: commit and push freely, in logical groups, on a feature branch.** No need to ask permission first — once a change is complete and verified (build/typecheck/tests as applicable), commit it and push. Default to **multiple logically-grouped commits** (not one mega-commit). Cite code by symbol name in commit messages (see [`docs/patterns.md`](./docs/patterns.md)). Commit messages and PR titles follow [Conventional Commits](https://www.conventionalcommits.org/) (`type(scope): subject`, e.g. `fix(trades): gate opportunities on killer distance too`). CI (`.github/workflows/pr-checks.yml`) enforces it on the PR title, which becomes the squash commit on `main`, plus a completed PR-template checklist. Opening a PR and merging one are separate, still-gated actions — see the merge-approval rule below.
- **Supabase MCP mutations require live, per-operation approval.** This is a hard rule — see AGENTS.md's "Supabase changes require live, per-operation approval." Never run `apply_migration`, a non-`SELECT` `execute_sql`, or any project/branch-management tool without showing the user the exact command and getting an explicit yes *at that moment*; approval for one operation, or from earlier in the conversation, never carries over to the next one.
- **Merging a PR requires its own live approval.** This is a hard rule — see AGENTS.md's "Merging a PR requires its own live approval." Opening a PR, pushing fixes to one you opened, and merging one are different levels of authorization; approval to merge one PR (including "merge once CI is green") never carries over to a follow-up, precursor, or fix PR, even a trivial one — ask again, naming that specific PR, every time. Don't open a PR the user hasn't asked for either, even as an obvious next step.

## Commands

See README.md for frontend npm commands.

## Environment

See README.md for the full env var list. One non-obvious constraint: `SUPABASE_SERVICE_ROLE_KEY` in the frontend is server-side only. Never put it in a `NEXT_PUBLIC_*` var.

## Architecture

### Database constraints
Full schema is in [`docs/architecture.md`](./docs/architecture.md) and `src/lib/types.ts`. Non-obvious rules:

- **Always read aggregates from `player_season_leaderboard`** — never compute them client-side.
- **Canonical sort is Wins → RWR% → ADR** (all descending). Use `canonicalSort()` from `src/lib/util.ts` everywhere player rows are ranked. Never sort by ADR alone.
- `total_assists` and `total_rounds_won` are absent from the view. `getSeasonBaseData()` in `src/lib/queries/leaderboard.ts` augments them by reading `player_match_stats` directly.
- **A season has two phases** — `season_phases` rows `regular` and `playoffs` (the gauntlet) hold what differs between them (status, start date, pick/ban format, planned settings); `seasons` holds what they share (name, roster, map pool, buy-in). A `weeks` row belongs to one phase. Read phase settings off `season.regular` / `season.playoffs` (`seasonPhase()`, `src/lib/util.ts`).
- **Gauntlet matches** are all `is_playoff_game = true`, so they're excluded from the regular view. Use `getGauntletStats()` / `getGauntletSeasonLeaderboard()` (`src/lib/queries/gauntlet.ts`) for gauntlet data.
- **RLS is on** for every `public` table; `anon` can only `select`, and only on the tables the browser's Realtime subscriptions watch, and all server reads and writes use the service-role client `getAdminClient()` (`src/lib/supabase-admin.ts`). **A new table must `enable row level security` in the same migration that creates it** (AGENTS.md, "New tables must enable row level security"). Full model, and what a new subscription needs: [`docs/architecture.md`](./docs/architecture.md) (Database). The service-role key bypasses RLS, so a Supabase credential or MCP tool is not "safe by default" — see the live-approval rule above.
- **Scrim matches are not league matches.** A `matches` row has either a `week_id` (league) or a `scrim_night_id` (scrim), never both. League stats must never include scrims: scope reads through `weeks` (`getWeekLookup()` / `resolveAllMatches()`), or wrap a direct `matches` read in `onlyLeagueMatches()` (`src/lib/queries/_shared.ts`). Add any new league-facing read to `src/lib/queries-scrim-isolation.test.ts`.
- **Numeric precision is a storage-vs-display split.** Per-match `adr` in `player_match_stats` is stored as a whole number; aggregate ADR is *recomputed* from `total_damage / total_rounds_played` (see `overall_adr` in `src/lib/queries/leaderboard.ts`) and is a true float — display layers show it at 2 decimals (`overall_adr.toFixed(2)`). Don't "fix" a decimal aggregate ADR to look like an integer, and don't massage match-card numbers — show them as stored.

### Frontend patterns
- **`src/lib/queries/`** — all data-fetching lives here, split by domain (`seasons.ts`, `match.ts`, `player.ts`, `leaderboard.ts`, `gauntlet.ts`, `maps.ts`, `h2h.ts`, `ehog.ts`, and more) behind a barrel `index.ts` — every existing `import { X } from '@/lib/queries'` still resolves unchanged. See `docs/recipes.md`'s query-helper recipe for which file a new function belongs in, and the `src/lib/queries-*.test.ts` / `src/lib/test-support/` regression harness for testing it. Don't write ad-hoc `getAdminClient().from(...)` calls in page components.
- Server Components by default. API routes exist only for authenticated mutations.
- Dev mock auth providers (`dev-zach-mock`, `dev-dan-mock`) are active in `NODE_ENV=development` only — no Steam API key needed locally.
- **Played match check:** use `isPlayedScore(m.final_score)` from `src/lib/util.ts` — the one played-match predicate, which the leaderboard view mirrors.
- **Tab UI:** use `tabCls(active)` from `src/lib/util.ts` for the standard bordered-underline tab button style.
- **Score parsing:** use `parseScore()` from `src/lib/util.ts` — handles both `"13-9"` and `"13 – 9"` (em-dash).
- **Seasonal filter is universal.** Any view that aggregates stats across seasons must respect the same filter as the rest of the site — `useSeasonFilter()` / `<SeasonFilter>` from `src/components/SeasonFilter.tsx`, with the same `includeRegular`/`includeGauntlet`/`selectedSeason`/career semantics used by `getCareerLeaderboard()` and `CareerStatsView`. Don't build a one-off season selector.
- **Hover lift effects:** The codebase defines two hover interaction classes in `globals.css`:
  - **`lift-card`** — for standalone cards/panels/buttons that should rise on hover with a smooth `translateY(-2px)` transform and drop shadow. Use this for anything that should feel like it's floating above the page (hero cards, standalone result cards, clickable panels).
  - **`lift-row`** — for rows/cells in bordered containers (season lists, match grids, table rows). Uses an inset accent border and subtle background tint instead of transform (since `translateY` would create gaps between neighbors). Use this for list items inside bordered containers, and for stat-table rows that are clickable — a stat table's rows come from `Tr` (`src/components/StatTable.tsx`), which adds it with `clickable`. Rows that aren't clickable don't highlight.
  - Both classes support the `--lift-accent` custom property to override the hover accent color (useful for semantic colors like win/loss). The default is the site accent color.

## Gotchas

- League plays on CS2 Wingman **community workshop maps**, not the official active-duty pool. Don't hardcode official-map asset URLs.
- **Map names in the DB are user-typed strings** — always compare case-insensitively (`.toLowerCase()`). Use `mapSlug()` from `src/lib/maps.ts` for URL segments. Maps and their image URLs live in the `maps` table ([`docs/recipes.md`](./docs/recipes.md), "Add a new map").
- **Vercel Function Storage is capped (Hobby, 10 GB).** Every retained deployment stores a bundle per server route, so a heavy import multiplies by routes × deployments. Before adding a dependency with native binaries, a new `opengraph-image`, or a heavy import inside `src/lib/queries/` (the barrel spreads it to nearly every route), read [`docs/vercel.md`](./docs/vercel.md) and measure the traced bundle size.
