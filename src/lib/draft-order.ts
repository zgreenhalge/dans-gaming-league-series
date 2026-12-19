/**
 * How a ranking is dealt into groups — shared by both phases of a season: the regular phase drafts
 * divisions with these orders (`season-format.ts`) and the playoffs seat each round's pods with them
 * (`playoffs-format.ts`).
 */

/** A dealing order: `snake` (1-2-2-1), `straight` (1-2-1-2) or `tiered` (the top players together). */
export type DealOrder = 'snake' | 'straight' | 'tiered';

/**
 * Distributes an ordered seed list across `numGroups` groups so each group gets one seed per tier.
 * Snake pattern per block of `2 * numGroups` seeds: forward 0..numGroups-1, then backward
 * numGroups-1..0 (endpoints repeat), repeating for further blocks — e.g. seeds 2-13 into three
 * groups give {2,7,8,13}, {3,6,9,12}, {4,5,10,11}.
 */
export function snakeGroups(seeds: number[], numGroups: number): number[][] {
  const groups: number[][] = Array.from({ length: numGroups }, () => []);
  const blockSize = numGroups * 2;
  seeds.forEach((seed, i) => {
    const rel = i % blockSize;
    const g = rel < numGroups ? rel : blockSize - 1 - rel;
    groups[g].push(seed);
  });
  return groups;
}

/** Deals a ranking into divisions of `sizes`:
 * - `snake` — ranks 1..k go to divisions 1..k, ranks k+1..2k to k..1, and so on, so each division
 *   gets an even share of the top, middle and bottom.
 * - `straight` — ranks 1..k to divisions 1..k every round, so division 1 always picks first.
 * - `tiered` — the top players fill division 1, the next fill division 2, and so on (skill
 *   divisions).
 * Snake and straight deal sizes as even as possible (see `divisionSizesFor()`, `season-format.ts`);
 * `sizes` matters for `tiered`. Each division lists its players in ranking order. */
export function draftDivisions(rankedIds: number[], sizes: number[], order: DealOrder): number[][] {
  const k = sizes.length;
  const divisions: number[][] = Array.from({ length: k }, () => []);
  if (order === 'tiered') {
    let next = 0;
    sizes.forEach((size, d) => {
      divisions[d] = rankedIds.slice(next, next + size);
      next += size;
    });
    return divisions;
  }
  if (order === 'snake') return snakeGroups(rankedIds, k);
  rankedIds.forEach((id, i) => divisions[i % k].push(id));
  return divisions;
}
