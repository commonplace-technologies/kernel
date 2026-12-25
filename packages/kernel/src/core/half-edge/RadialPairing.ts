/**
 * Which faces on an edge with several uses share a use (ADR-110 D3), split
 * out of `RadialEdgeOps.ts`.
 * @internal
 */
import type { HalfEdge, HalfEdgeMesh } from './HalfEdgeMesh';
import { flatFaceNormal } from './FaceRegion';
import { TOLERANCES } from '../math/KernelTolerances';

/**
 * A new pairing of the faces on one edge ({@link pairUsesAgain}): `pairs`
 * of face-bearing halves twinned with each other, `alone` faces each
 * twinned with a free half, and the free halves no use keeps (`drop`).
 * @internal
 */
export interface UsePairing {
    pairs: Array<[HalfEdge, HalfEdge]>;
    alone: Array<[HalfEdge, HalfEdge]>;
    drop: HalfEdge[];
}

/** Rings longer than this are not paired again (2^n candidate pairings). */
const MAX_REPAIR_RING = 16;

/**
 * ADR-110 D3 (decision 2026-10-24) — pair the faces on one edge again:
 * `members` are its face-bearing halves in radial order, `free` the free
 * halves of its uses, `runsAB` which way each runs. A use pairs two faces
 * radially next to each other that run opposite ways; a face with no
 * partner keeps a free half that runs the other way (its own when it
 * has one). Of the pairings that free halves can carry, the one with the
 * most pairs wins, then (with `flatIn`) the one pairing the most faces that
 * go on flat across the edge, then the one keeping the most pairs as they were.
 * `null` when none can be carried. O(2^n · n) for a ring of `n`.
 * @internal
 */
export function pairUsesAgain(
    members: readonly HalfEdge[], free: readonly HalfEdge[], runsAB: (h: HalfEdge) => boolean, flatIn: HalfEdgeMesh | null = null,
): UsePairing | null {
    const n = members.length;
    if (n < 2 || n > MAX_REPAIR_RING) return null;
    // Cycle edge i joins members i and i + 1; it can be a pair when they
    // run opposite ways (a ring of two has one such edge).
    const edges = n === 2 ? 1 : n;
    const canPair: boolean[] = [];
    for (let i = 0; i < edges; i++) canPair.push(runsAB(members[i]) !== runsAB(members[(i + 1) % n]));
    let best: { score: [number, number, number]; result: UsePairing } | null = null;
    for (let mask = 0; mask < 1 << edges; mask++) {
        const used = new Array<boolean>(n).fill(false);
        const pairs: Array<[HalfEdge, HalfEdge]> = [];
        let ok = true;
        for (let i = 0; i < edges && ok; i++) {
            if (!(mask & (1 << i))) continue;
            const j = (i + 1) % n;
            if (!canPair[i] || used[i] || used[j]) { ok = false; break; }
            used[i] = used[j] = true;
            pairs.push([members[i], members[j]]);
        }
        if (!ok) continue;
        if (best && pairs.length < best.score[0]) continue;
        // Faces left alone: their own free half first, then any free half
        // running the other way.
        const left = new Set(free);
        const alone: Array<[HalfEdge, HalfEdge]> = [];
        const needs: HalfEdge[] = [];
        for (let i = 0; i < n; i++) {
            if (used[i]) continue;
            const m = members[i];
            if (m.twin && left.has(m.twin)) { left.delete(m.twin); alone.push([m, m.twin]); } else needs.push(m);
        }
        for (const m of needs) {
            const f = [...left].find((x) => runsAB(x) !== runsAB(m));
            if (!f) { ok = false; break; }
            left.delete(f);
            alone.push([m, f]);
        }
        if (!ok) continue;
        let kept = 0;
        for (const [x, y] of pairs) if (x.twin === y) kept++;
        for (const [m, f] of alone) if (m.twin === f) kept++;
        const flat = flatIn ? pairs.filter(([x, y]) => goesOnFlat(flatIn, x, y)).length : 0;
        const score: [number, number, number] = [pairs.length, flat, kept];
        const ahead = best ? score.findIndex((x, i) => x !== best!.score[i]) : 0;
        if (!best || (ahead >= 0 && score[ahead] > best.score[ahead])) {
            best = { score, result: { pairs, alone, drop: [...left] } };
        }
    }
    return best?.result ?? null;
}

/** Do the faces of `x` and `y`, on one edge and running opposite ways, lie in one plane, one going on from the other? */
function goesOnFlat(mesh: HalfEdgeMesh, x: HalfEdge, y: HalfEdge): boolean {
    const a = flatFaceNormal(mesh, x.face!);
    const b = flatFaceNormal(mesh, y.face!);
    return !!a && !!b && a.dot(b) > 1 - TOLERANCES.sheetParallel;
}

/**
 * Whether two faces next to each other in `members`, running opposite ways,
 * should share a use and do not: both have a free side, or one goes on flat
 * from the other (a floor either side of a wall's foot) while a face at an
 * angle has its place.
 * @internal
 */
export function foldsAgain(mesh: HalfEdgeMesh, members: readonly HalfEdge[], runsAB: (h: HalfEdge) => boolean): boolean {
    return members.some((m, i) => {
        const o = members[(i + 1) % members.length];
        if (m.twin === o || runsAB(m) === runsAB(o)) return false;
        return (!m.twin!.face && !o.twin!.face) || goesOnFlat(mesh, m, o);
    });
}
