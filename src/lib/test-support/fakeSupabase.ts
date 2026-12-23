/**
 * In-memory Supabase stand-in for testing `src/lib/queries.ts` and route-handler mutations without
 * a live database. Also backs `src/lib/dev-fallback-supabase.ts` (serving `npm run build`/`npm run
 * dev` when no Supabase env vars are configured) — a behavior change here affects that path too,
 * not just tests.
 *
 * Implements exactly the query-builder surface real call sites use (verified by grep):
 * `.select()`, `.eq()`, `.in()`, `.neq()`, `.gt()`, `.gte()`, `.lte()`, `.is()`, `.not()`, `.or()`,
 * `.order()`, `.range()`, `.limit()`, `.single()`, `.maybeSingle()`, `.insert()`, `.update()`,
 * `.upsert()`, `.delete()`, plus `.rpc()` on the client itself. It is not a general
 * PostgREST/Supabase reimplementation — it covers real call shapes, nothing more (e.g. `.not()`
 * only supports the `'is'` operator, `.or()` only supports the `eq`/`is`/`neq`/`gt`/`gte`/`lt`/`lte`
 * comparators real call sites use, and none of `.insert()`/`.delete()`/`.update()`/`.upsert()` emulate
 * FK or unique constraints.
 *
 * A `.range()` read must also `.order()`, or it rejects: paging without a stable order can repeat
 * or skip rows on a real database (see `fetchAllPages()`). `setFakeRowCap()` (below) simulates
 * PostgREST's response cap for the test suite.
 *
 * `.insert()`/`.upsert()` assign an auto-incrementing `id` (current max in the table + 1) to any row
 * that doesn't already specify one, mirroring a real serial primary key — this only matters when a
 * caller chains `.select().single()`/`.maybeSingle()` after the write to read the generated id back,
 * same as `materializePod()`'s `.insert({...}).select('id').single()`.
 *
 * `.rpc(name, args)` has no generic in-memory equivalent — RPC bodies are arbitrary SQL/PL-pgSQL —
 * so a test registers a fake implementation per RPC name via `createFakeSupabaseClient(db, {
 * [name]: (args, db) => ... })` rather than this file trying to interpret one generically.
 *
 * Embedded-resource selects (`weeks(week_number, seasons(name))`) are resolved against `FK_MAP`
 * and nested as a single object (to-one, matching the runtime shape Supabase actually returns —
 * queries.ts itself documents this with "Supabase types embedded to-one relations as arrays, but
 * returns objects at runtime") or an array (to-many, e.g. `weeks(matches(...))`). A to-many embed's
 * row order follows `.order(col, { referencedTable })`, scoped by the embed's key — this harness
 * doesn't distinguish two different to-many embeds that reuse the same key at different nesting
 * depths, since `queries.ts` never does that.
 */

import type { SupabaseClient } from '@supabase/supabase-js';

export type Row = Record<string, unknown>;
export type FakeDb = Record<string, Row[]>;

// table -> embed key (the alias used in a select string) -> which column relates this table to
// which target table, and in which direction. 'one': `fk` lives on this table and points at the
// target's id (matches -> weeks). 'many': `fk` lives on the target table and points back at this
// row's id (weeks -> matches). Only covers the embeds real call sites (queries.ts, gauntlet-engine.ts)
// actually perform. A to-one `fk` listing several columns is a composite key, matched against the
// target's columns of the same names.
type EmbedMapping = { kind: 'many'; fk: string; table: string } | { kind: 'one'; fk: string | string[]; table: string };
const FK_MAP: Record<string, Record<string, EmbedMapping>> = {
  matches: {
    weeks: { kind: 'one', fk: 'week_id', table: 'weeks' },
    player_match_stats: { kind: 'many', fk: 'match_id', table: 'player_match_stats' },
    match_server_state: { kind: 'many', fk: 'match_id', table: 'match_server_state' },
    scrim_nights: { kind: 'one', fk: 'scrim_night_id', table: 'scrim_nights' },
  },
  player_match_stats: {
    matches: { kind: 'one', fk: 'match_id', table: 'matches' },
  },
  scrim_signups: {
    players: { kind: 'one', fk: 'player_id', table: 'players' },
  },
  weeks: {
    seasons: { kind: 'one', fk: 'season_id', table: 'seasons' },
    season_phases: { kind: 'one', fk: ['season_id', 'phase'], table: 'season_phases' },
    matches: { kind: 'many', fk: 'week_id', table: 'matches' },
    week_byes: { kind: 'many', fk: 'week_id', table: 'week_byes' },
  },
  gauntlet_pods: {
    // gauntlet_pod_slots has two FKs into gauntlet_pods (pod_id, source_pod_id) — getSeedByPlayer()
    // (gauntlet-engine.ts) disambiguates with `gauntlet_pod_slots!pod_id(...)`, which this fake
    // resolves to the one mapping below regardless of the `!hint` (see parseSelect()).
    gauntlet_pod_slots: { kind: 'many', fk: 'pod_id', table: 'gauntlet_pod_slots' },
  },
  match_server_state: {
    matches: { kind: 'one', fk: 'match_id', table: 'matches' },
  },
  live_match_score: {
    matches: { kind: 'one', fk: 'match_id', table: 'matches' },
  },
};

interface ParsedSelect {
  cols: string[];
  embeds: { key: string; inner: string }[];
}

function parseSelect(select: string): ParsedSelect {
  const cols: string[] = [];
  const embeds: { key: string; inner: string }[] = [];
  let depth = 0;
  let current = '';
  const parts: string[] = [];
  for (const ch of select) {
    if (ch === '(') depth++;
    if (ch === ')') depth--;
    if (ch === ',' && depth === 0) {
      parts.push(current);
      current = '';
    } else {
      current += ch;
    }
  }
  if (current.trim()) parts.push(current);

  for (const raw of parts) {
    const part = raw.trim();
    if (!part) continue;
    // `table!fk_column(...)` disambiguates which FK to embed through when more than one points
    // between the two tables (e.g. `gauntlet_pod_slots!pod_id(...)`, since gauntlet_pod_slots has
    // both `pod_id` and `source_pod_id` pointing at gauntlet_pods) — the `!hint` is only meaningful
    // to real PostgREST; this fake has exactly one FK_MAP entry per (table, embed key) either way,
    // so the hint is discarded once it's stripped off the key.
    const m = part.match(/^([a-zA-Z_][a-zA-Z0-9_]*)(?:![a-zA-Z_][a-zA-Z0-9_]*)?\(([\s\S]*)\)$/);
    if (m) embeds.push({ key: m[1], inner: m[2] });
    else cols.push(part);
  }
  return { cols, embeds };
}

/** The row a to-one embed of `row` points at. */
function findToOne(row: Row, mapping: EmbedMapping & { kind: 'one' }, db: FakeDb): Row | undefined {
  const rows = db[mapping.table] ?? [];
  if (Array.isArray(mapping.fk)) {
    const cols = mapping.fk;
    return rows.find((r) => cols.every((col) => r[col] === row[col]));
  }
  return rows.find((r) => r.id === row[mapping.fk as string]);
}

function resolveEmbed(
  table: string,
  row: Row,
  key: string,
  inner: string,
  db: FakeDb,
  referencedOrders: Record<string, OrderSpec[]>,
): unknown {
  const mapping = FK_MAP[table]?.[key];
  if (!mapping) {
    throw new Error(`fakeSupabase: no FK_MAP entry for "${table}.${key}" — add one in fakeSupabase.ts`);
  }
  if (mapping.kind === 'many') {
    let rows = (db[mapping.table] ?? []).filter((r) => r[mapping.fk] === row.id);
    const orderSpecs = referencedOrders[key];
    if (orderSpecs) rows = sortRows(rows, orderSpecs);
    return rows.map((r) => projectRow(mapping.table, r, inner, db, referencedOrders));
  }
  const target = findToOne(row, mapping, db);
  if (!target) return null;
  return projectRow(mapping.table, target, inner, db, referencedOrders);
}

function projectRow(
  table: string,
  row: Row,
  select: string,
  db: FakeDb,
  referencedOrders: Record<string, OrderSpec[]> = {},
): Row {
  const { cols, embeds } = parseSelect(select);
  const out: Row = cols.includes('*') ? { ...row } : {};
  if (!cols.includes('*')) {
    for (const c of cols) out[c] = row[c];
  }
  for (const e of embeds) out[e.key] = resolveEmbed(table, row, e.key, e.inner, db, referencedOrders);
  return out;
}

type FilterOp = 'eq' | 'neq' | 'gt' | 'gte' | 'lte' | 'in' | 'is' | 'not_is';
interface Filter {
  col: string;
  op: FilterOp;
  val: unknown;
}
type OrOp = 'eq' | 'neq' | 'is' | 'gt' | 'gte' | 'lt' | 'lte';
interface OrClause {
  col: string;
  op: OrOp;
  val: unknown;
}
interface OrderSpec {
  col: string;
  ascending: boolean;
}

/**
 * A filter column's value on `row`. A dotted column (`'matches.weeks.season_id'`) walks to-one
 * embeds through `FK_MAP`, the way PostgREST filters on an embedded resource; a missing link
 * resolves to `undefined`, so an `!inner` embed's filter drops the row like the real join does.
 */
function filterValue(table: string, row: Row, col: string, db: FakeDb): unknown {
  const path = col.split('.');
  let currentTable = table;
  let current: Row | undefined = row;
  for (const key of path.slice(0, -1)) {
    const mapping = FK_MAP[currentTable]?.[key];
    if (!mapping || mapping.kind !== 'one') {
      throw new Error(`fakeSupabase: no to-one FK_MAP entry for "${currentTable}.${key}" (filter "${col}")`);
    }
    current = current && findToOne(current, mapping, db);
    currentTable = mapping.table;
    if (!current) return undefined;
  }
  return current[path[path.length - 1]];
}

function matchFilter(row: Row, f: Filter, table: string, db: FakeDb): boolean {
  const rv = filterValue(table, row, f.col, db);
  switch (f.op) {
    case 'eq':
      return rv === f.val;
    case 'neq':
      return rv !== f.val;
    case 'gt':
      return (rv as number) > (f.val as number);
    case 'gte':
      return (rv as number) >= (f.val as number);
    case 'lte':
      return (rv as string | number) <= (f.val as string | number);
    case 'in':
      return (f.val as unknown[]).includes(rv);
    case 'is':
      return rv === f.val;
    case 'not_is':
      return f.val === null ? rv !== null : rv !== f.val;
  }
}

/** Shared by `.or()` clauses (e.g. `col.lte.val`) — a separate, slightly wider operator set than
 * `matchFilter`'s since `.or()` expressions this codebase builds mix comparators freely
 * (`name_changed_at.is.null,name_changed_at.lte.${cutoff}`). */
function matchOrClause(row: Row, c: OrClause): boolean {
  const rv = row[c.col];
  switch (c.op) {
    case 'eq':
    case 'is':
      return rv === c.val;
    case 'neq':
      return rv !== c.val;
    case 'gt':
      return (rv as number) > (c.val as number);
    case 'gte':
      return (rv as number) >= (c.val as number);
    case 'lt':
      return (rv as string | number) < (c.val as string | number);
    case 'lte':
      return (rv as string | number) <= (c.val as string | number);
  }
}

function coerceOrValue(raw: string): unknown {
  if (raw === 'null') return null;
  if (/^-?\d+$/.test(raw)) return Number(raw);
  return raw;
}

/** Shared by top-level `.order()` and a to-many embed's `.order(col, { referencedTable })`. */
function sortRows(rows: Row[], specs: OrderSpec[]): Row[] {
  return [...rows].sort((a, b) => {
    for (const spec of specs) {
      const av = a[spec.col] as string | number | null;
      const bv = b[spec.col] as string | number | null;
      if (av === bv) continue;
      if (av == null) return spec.ascending ? -1 : 1;
      if (bv == null) return spec.ascending ? 1 : -1;
      return av < bv ? (spec.ascending ? -1 : 1) : spec.ascending ? 1 : -1;
    }
    return 0;
  });
}

/** Assigns the next auto-increment id for a table (current max numeric `id` + 1, or 1 if empty) —
 * mirrors a real serial primary key closely enough for `.insert(...).select('id').single()` chains
 * to read back a generated id, without modeling actual sequence/gap semantics. Exported for RPC
 * fakes (e.g. `seasonScheduleDraftRpc.ts`) that mint their own rows the same way `.insert()` does
 * here, rather than reimplementing this. */
export function nextId(rows: Row[]): number {
  let max = 0;
  for (const r of rows) {
    if (typeof r.id === 'number' && r.id > max) max = r.id;
  }
  return max + 1;
}

let unboundedRowCap: number | null = null;

/**
 * Caps every unbounded select (see `FakeQueryBuilder.isUnbounded()`) at `n` rows, the way
 * PostgREST's `max-rows` cuts off a response without an error; `null` turns the cap off. A read
 * that pages through `fetchAllPages()` still sees every row, as long as the page size is no larger
 * than `n`. `test-support/setupPaging.ts` sets both for every test, so an unpaged unfiltered read
 * loses rows and its test fails. Reads bounded by an `.eq()`/`.in()` filter are not capped: a small
 * fixture can't tell a legitimately small result from a truncated one there.
 */
export function setFakeRowCap(n: number | null): void {
  unboundedRowCap = n;
}

/** Shape of the error a failing read or write resolves with — this fake's own builder never produces
 *  one; `clientFailingOn()` injects it. */
export interface FakeError {
  code: string;
  message: string;
}

/** What a `.throwOnError()` chain rejects with: an `Error` carrying the PostgREST `code`, as
 *  supabase-js's `PostgrestError` does, so a caller that branches on `err instanceof Error` takes
 *  the same path here as against a real database. */
export class FakePostgrestError extends Error {
  readonly code: string;
  constructor({ code, message }: FakeError) {
    super(message);
    this.name = 'PostgrestError';
    this.code = code;
  }
}

class FakeQueryBuilder<T = Row> implements PromiseLike<{ data: T[] | T | null; error: FakeError | null }> {
  private filters: Filter[] = [];
  private orClauses: OrClause[] | null = null;
  private selectStr = '*';
  private selectCalled = false;
  private orderSpecs: OrderSpec[] = [];
  private referencedOrders: Record<string, OrderSpec[]> = {};
  private rangeSpec: { from: number; to: number } | null = null;
  private limitN: number | null = null;
  private singleMode = false;
  private mode: 'select' | 'insert' | 'update' | 'upsert' | 'delete' = 'select';
  private insertRows: Row[] = [];
  private updateValues: Row = {};
  private upsertRows: Row[] = [];
  private upsertConflict: string[] = ['id'];
  private upsertIgnoreDuplicates = false;
  private shouldThrowOnError = false;

  constructor(private table: string, private db: FakeDb) {}

  select(cols: string): this {
    this.selectStr = cols;
    this.selectCalled = true;
    return this;
  }
  /** Appends row(s) to the table — mirrors the mutation call shape route handlers use, e.g.
   * `.from('season_players').insert({ season_id, player_id })`. Doesn't emulate unique/FK
   * constraints; a route relying on the DB rejecting a duplicate insert needs a dedicated test.
   * Any row missing `id` gets one auto-assigned (see `nextId()`); the assigned/inserted rows are
   * only returned in `data` if `.select()` was chained, same as real Supabase. */
  insert(rows: Row | Row[]): this {
    this.mode = 'insert';
    this.insertRows = Array.isArray(rows) ? rows : [rows];
    return this;
  }
  /** Applies `values` to every row matching the filters/or-clauses built up by the chained
   * `.eq()`/`.in()`/etc. calls, reusing the same `matchesRow()` logic `.delete()` relies on.
   * Matching is evaluated against each row's pre-update state, same as a real `UPDATE ... WHERE`. */
  update(values: Row): this {
    this.mode = 'update';
    this.updateValues = values;
    return this;
  }
  /** Insert-or-update by `opts.onConflict` (comma-separated column list; defaults to `'id'`) —
   * matches an existing row by equality on every listed column, updates it in place (unless
   * `opts.ignoreDuplicates`, which leaves it untouched), else inserts a new row. */
  upsert(rows: Row | Row[], opts?: { onConflict?: string; ignoreDuplicates?: boolean }): this {
    this.mode = 'upsert';
    this.upsertRows = Array.isArray(rows) ? rows : [rows];
    this.upsertConflict = (opts?.onConflict ?? 'id').split(',').map((c) => c.trim());
    this.upsertIgnoreDuplicates = opts?.ignoreDuplicates ?? false;
    return this;
  }
  /** Marks this builder for row removal — the `.eq()` filters chained after `.delete()` select
   * which rows to remove, same as a real Supabase delete builder. */
  delete(): this {
    this.mode = 'delete';
    return this;
  }
  eq(col: string, val: unknown): this {
    this.filters.push({ col, op: 'eq', val });
    return this;
  }
  neq(col: string, val: unknown): this {
    this.filters.push({ col, op: 'neq', val });
    return this;
  }
  gt(col: string, val: unknown): this {
    this.filters.push({ col, op: 'gt', val });
    return this;
  }
  gte(col: string, val: unknown): this {
    this.filters.push({ col, op: 'gte', val });
    return this;
  }
  lte(col: string, val: unknown): this {
    this.filters.push({ col, op: 'lte', val });
    return this;
  }
  in(col: string, vals: unknown[]): this {
    this.filters.push({ col, op: 'in', val: vals });
    return this;
  }
  is(col: string, val: unknown): this {
    this.filters.push({ col, op: 'is', val });
    return this;
  }
  not(col: string, op: string, val: unknown): this {
    if (op !== 'is') throw new Error(`fakeSupabase: .not() only supports "is" (got "${op}")`);
    this.filters.push({ col, op: 'not_is', val });
    return this;
  }
  /** Only supports comma-joined `col.op.val` clauses with `op` one of `eq`/`is`/`neq`/`gt`/`gte`/
   * `lt`/`lte` (real call shapes only — see file header). `val` is split off after the second `.`
   * rather than by a naive `.split('.')`, so an ISO timestamp value (which itself contains a `.`
   * before its milliseconds) survives intact. */
  or(expr: string): this {
    this.orClauses = expr.split(',').map((clause) => {
      const first = clause.indexOf('.');
      const second = clause.indexOf('.', first + 1);
      if (first === -1 || second === -1) {
        throw new Error(`fakeSupabase: malformed .or() clause "${clause}" (expected "col.op.val")`);
      }
      const col = clause.slice(0, first);
      const op = clause.slice(first + 1, second) as OrOp;
      const val = clause.slice(second + 1);
      if (!['eq', 'is', 'neq', 'gt', 'gte', 'lt', 'lte'].includes(op)) {
        throw new Error(`fakeSupabase: .or() doesn't support operator "${op}" (clause "${clause}")`);
      }
      return { col, op, val: coerceOrValue(val) };
    });
    return this;
  }
  order(col: string, opts?: { ascending?: boolean; referencedTable?: string }): this {
    const spec: OrderSpec = { col, ascending: opts?.ascending ?? true };
    if (opts?.referencedTable) {
      (this.referencedOrders[opts.referencedTable] ??= []).push(spec);
    } else {
      this.orderSpecs.push(spec);
    }
    return this;
  }
  range(from: number, to: number): this {
    this.rangeSpec = { from, to };
    return this;
  }
  limit(n: number): this {
    this.limitN = n;
    return this;
  }
  /** Same behavior as `.maybeSingle()` in this fake — real Supabase's `.single()` additionally
   * errors on zero or multiple matched rows, but nothing in this codebase's tests currently depends
   * on that distinction (see file header on constraint/error emulation). */
  single(): this {
    this.singleMode = true;
    return this;
  }
  maybeSingle(): this {
    this.singleMode = true;
    return this;
  }
  /** Mirrors real Supabase's `.throwOnError()`: an `error` result rejects the awaited chain instead
   *  of resolving with it, so a caller that ends its write with `.throwOnError()` doesn't need its
   *  own `if (error) throw error` check. */
  throwOnError(): this {
    this.shouldThrowOnError = true;
    return this;
  }

  then<TResult1 = { data: T[] | T | null; error: FakeError | null }, TResult2 = never>(
    onfulfilled?: ((value: { data: T[] | T | null; error: FakeError | null }) => TResult1 | PromiseLike<TResult1>) | null,
    onrejected?: ((reason: unknown) => TResult2 | PromiseLike<TResult2>) | null,
  ): PromiseLike<TResult1 | TResult2> {
    return this.execute()
      .then((result) => {
        if (this.shouldThrowOnError && result.error) throw new FakePostgrestError(result.error);
        return result;
      })
      .then(onfulfilled, onrejected);
  }

  /** A read with nothing bounding it to a small set: no `.eq()`/`.in()` filter (a parent id, an id
   *  list), no `.limit()`, not `.single()`/`.maybeSingle()`. Only these reads take the row cap. */
  private isUnbounded(): boolean {
    if (this.limitN != null || this.singleMode) return false;
    return !this.filters.some((f) => f.op === 'eq' || f.op === 'in');
  }

  private matchesRow(row: Row): boolean {
    if (!this.filters.every((f) => matchFilter(row, f, this.table, this.db))) return false;
    if (this.orClauses) return this.orClauses.some((c) => matchOrClause(row, c));
    return true;
  }

  /** Shared by the insert/update/upsert branches: `.select()` wasn't chained → real Supabase
   * returns `data: null`; otherwise project the affected rows and respect `.single()`/
   * `.maybeSingle()`. */
  private projectWrite(rows: Row[]): { data: T[] | T | null; error: null } {
    if (!this.selectCalled) return { data: null, error: null };
    const projected = rows.map((r) => projectRow(this.table, r, this.selectStr, this.db, this.referencedOrders)) as T[];
    if (this.singleMode) return { data: (projected[0] ?? null) as T | null, error: null };
    return { data: projected, error: null };
  }

  private async execute(): Promise<{ data: T[] | T | null; error: FakeError | null }> {
    if (this.mode === 'insert') {
      const table = (this.db[this.table] ??= []);
      let counter = nextId(table);
      const inserted = this.insertRows.map((r) => {
        const row: Row = { ...r };
        if (row.id === undefined) row.id = counter++;
        table.push(row);
        return row;
      });
      return this.projectWrite(inserted);
    }
    if (this.mode === 'update') {
      const table = this.db[this.table] ?? [];
      const matched: Row[] = [];
      for (const row of table) {
        if (this.matchesRow(row)) {
          Object.assign(row, this.updateValues);
          matched.push(row);
        }
      }
      return this.projectWrite(matched);
    }
    if (this.mode === 'upsert') {
      const table = (this.db[this.table] ??= []);
      const results: Row[] = [];
      for (const incoming of this.upsertRows) {
        const existing = table.find((row) => this.upsertConflict.every((col) => row[col] === incoming[col]));
        if (existing) {
          // A real `ignoreDuplicates` upsert returns only the rows it inserted, so a skipped
          // duplicate is absent from the `.select()` result — that's how a caller tells it lost.
          if (!this.upsertIgnoreDuplicates) {
            Object.assign(existing, incoming);
            results.push(existing);
          }
        } else {
          const row: Row = { ...incoming };
          if (row.id === undefined) row.id = nextId(table);
          table.push(row);
          results.push(row);
        }
      }
      return this.projectWrite(results);
    }
    if (this.mode === 'delete') {
      const table = this.db[this.table] ?? [];
      this.db[this.table] = table.filter((row) => !this.matchesRow(row));
      return { data: null, error: null };
    }

    if (this.rangeSpec && this.orderSpecs.length === 0) {
      throw new Error(
        `fakeSupabase: "${this.table}" read pages with .range() but has no .order() — page over a unique key (see fetchAllPages())`,
      );
    }

    const table = this.db[this.table] ?? [];
    let rows = table.filter((row) => this.matchesRow(row));

    if (this.orderSpecs.length > 0) rows = sortRows(rows, this.orderSpecs);

    if (this.rangeSpec) {
      rows = rows.slice(this.rangeSpec.from, this.rangeSpec.to + 1);
    } else if (this.limitN != null) {
      rows = rows.slice(0, this.limitN);
    }
    if (unboundedRowCap != null && this.isUnbounded()) rows = rows.slice(0, unboundedRowCap);

    const projected = rows.map((r) => projectRow(this.table, r, this.selectStr, this.db, this.referencedOrders)) as T[];

    if (this.singleMode) {
      return { data: (projected[0] ?? null) as T | null, error: null };
    }
    return { data: projected, error: null };
  }
}

/** A test-registered stand-in for one Postgres RPC's body — given the call's `args` and the live
 * `FakeDb`, returns (or resolves to) whatever `data` the real RPC would have returned. */
export type RpcHandler = (args: Record<string, unknown>, db: FakeDb) => unknown | Promise<unknown>;

/** Throw from an `RpcHandler` to have `.rpc()` resolve with `{ data: null, error }` — the shape a real
 *  Postgres function's `raise exception` reaches the caller in (`code` defaults to `P0001`, the
 *  SQLSTATE of a plain `raise exception`). Any other thrown error rejects. */
export class FakeRpcError extends Error {
  constructor(message: string, readonly code: string = 'P0001') {
    super(message);
  }
}

type FakeRpcResult = { data: unknown; error: FakeError | null };

/** The thenable `.rpc()` returns. Awaited as is it resolves `{ data, error }`; after
 *  `.throwOnError()` an `error` result rejects with a `FakePostgrestError` instead, mirroring
 *  supabase-js. */
class FakeRpcBuilder implements PromiseLike<FakeRpcResult> {
  private shouldThrowOnError = false;
  constructor(private run: () => Promise<FakeRpcResult>) {}
  throwOnError(): this {
    this.shouldThrowOnError = true;
    return this;
  }
  then<TResult1 = FakeRpcResult, TResult2 = never>(
    onfulfilled?: ((value: FakeRpcResult) => TResult1 | PromiseLike<TResult1>) | null,
    onrejected?: ((reason: unknown) => TResult2 | PromiseLike<TResult2>) | null,
  ): PromiseLike<TResult1 | TResult2> {
    return this.run()
      .then((result) => {
        if (this.shouldThrowOnError && result.error) throw new FakePostgrestError(result.error);
        return result;
      })
      .then(onfulfilled, onrejected);
  }
}

export class FakeSupabaseClient {
  /** Every fake db carries the `data_version` row the persistent read cache keys on, so a test can
   *  run with the cache engaged without declaring it. */
  constructor(private db: FakeDb, private rpcHandlers: Record<string, RpcHandler> = {}) {
    db.data_version ??= [{ id: 1, version: 1 }];
  }
  from<T = Row>(table: string): FakeQueryBuilder<T> {
    return new FakeQueryBuilder<T>(table, this.db);
  }
  /** Looks up a handler registered under `name` (see `createFakeSupabaseClient`'s second argument)
   * and runs it against the live fake db. Throws synchronously if nothing was registered for `name`
   * — a test exercising an `.rpc()` call site must register a fake implementation for it. */
  rpc(name: string, args: Record<string, unknown> = {}): FakeRpcBuilder {
    const handler = this.rpcHandlers[name];
    if (!handler) {
      throw new Error(
        `fakeSupabase: no .rpc() handler registered for "${name}" — pass one via createFakeSupabaseClient(db, { ${name}: (args, db) => ... })`,
      );
    }
    return new FakeRpcBuilder(() =>
      Promise.resolve()
        .then(() => handler(args, this.db))
        .then(
          (data) => ({ data, error: null }),
          (err) => {
            if (err instanceof FakeRpcError) return { data: null, error: { code: err.code, message: err.message } };
            throw err;
          },
        ),
    );
  }
}

/** Build a fake client typed as `SupabaseClient` so it structurally satisfies every call site.
 * `rpcHandlers` supplies a fake implementation per RPC name for any `.rpc()` call sites exercised —
 * see `RpcHandler`. */
export function createFakeSupabaseClient(db: FakeDb, rpcHandlers: Record<string, RpcHandler> = {}): SupabaseClient {
  return new FakeSupabaseClient(db, rpcHandlers) as unknown as SupabaseClient;
}

/** Wraps a client so touching one table throws instead of delegating to the real fake table —
 * simulates a client-level failure (a broken connection, an unexpected error) distinct from a
 * legitimate "not found" result this fake would otherwise return. Every other table still delegates
 * to `client`. */
export function clientThrowingOn(client: SupabaseClient, table: string, message = `simulated ${table} failure`): SupabaseClient {
  return {
    from: (t: string) => {
      if (t === table) throw new Error(message);
      return client.from(t);
    },
    rpc: client.rpc.bind(client),
  } as unknown as SupabaseClient;
}

/** A chainable stand-in for the rest of a failing write's builder chain (`.eq()`, `.in()`,
 * `.select()`, `.throwOnError()`, ...) — any property access other than `then` returns the same
 * proxy, so a caller that filters, projects, or calls `.throwOnError()` after the failing verb
 * (e.g. `.delete().in(...).throwOnError()`) keeps working right up to the final `await`, with no
 * fixed method list to keep in sync with the real builder's surface. `.throwOnError()` makes the
 * final `await` reject with the injected error instead of resolving `{ data: null, error }`,
 * mirroring `FakeQueryBuilder.throwOnError()` above. */
function failingChain(error: FakeError): Record<string, unknown> {
  let shouldThrow = false;
  const chain = new Proxy(
    {},
    {
      get(_target, prop) {
        if (prop === 'then') {
          return (
            onfulfilled?: ((value: { data: null; error: FakeError }) => unknown) | null,
            onrejected?: ((reason: unknown) => unknown) | null,
          ) => (shouldThrow ? Promise.reject(new FakePostgrestError(error)) : Promise.resolve({ data: null, error })).then(onfulfilled, onrejected);
        }
        if (prop === 'throwOnError') {
          return () => {
            shouldThrow = true;
            return chain;
          };
        }
        return () => chain;
      },
    },
  );
  return chain;
}

/** Wraps a client so one table's `method` resolves `{ data: null, error }` instead of landing —
 * simulating a read or write failure this fake's own builder has no way to produce on its own (it
 * emulates no constraints — see this file's header). Every other
 * method on the same table, and every other table, still goes through the real builder, so chained
 * access that doesn't touch `method` keeps working. A failing `'select'` also fails a write that
 * chains `.select()` on the same table (`.insert(...).select('id')`), since the write returns the
 * same builder. `onlyWhen` narrows the failure to calls whose arguments it accepts (e.g. one
 * column list out of several `select()`s on the same table); other calls run the real builder. */
export function clientFailingOn(
  client: SupabaseClient,
  table: string,
  method: 'select' | 'insert' | 'update' | 'upsert' | 'delete',
  error: FakeError,
  onlyWhen?: (...args: unknown[]) => boolean,
): SupabaseClient {
  return {
    from: (t: string) => {
      const builder = client.from(t);
      if (t !== table) return builder;
      const real = (builder as unknown as Record<string, (...args: unknown[]) => unknown>)[method].bind(builder);
      return Object.assign(builder, {
        [method]: (...args: unknown[]) => (!onlyWhen || onlyWhen(...args) ? failingChain(error) : real(...args)),
      });
    },
    rpc: client.rpc.bind(client),
  } as unknown as SupabaseClient;
}
