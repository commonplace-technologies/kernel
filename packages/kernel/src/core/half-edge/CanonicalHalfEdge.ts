/**
 * Deterministic "one half-edge per undirected edge" picks.
 *
 * Half-edge ids were `uuidv4()` — random per run — so the historical
 * canonical pick `he.id > he.twin.id` was a per-run COIN FLIP. Wherever the
 * rest of an algorithm is orientation- or order-sensitive (which half of a
 * crossed edge `splitEdgesByCutter` splits, which half a lookup returns,
 * which edge a first-match scan finds first), that flip changed the
 * output: a reversed fan-sort normal showed up as a ~50/50 per-run
 * F=2 / F=3 result instead of a deterministic failure. New ids are now
 * counted (`EntityId.ts`), but a loaded document keeps its UUIDs, so id
 * order still means nothing;
 * only the tie-breaks that read them are replaced, by one of two rules:
 *
 * - {@link isFirstHalfOfPair} — INSERTION ORDER, for scans over a
 *   collection. Keeps the half the scan meets first. Total (covers
 *   self-loops and zero-length edges, which geometry cannot order) and
 *   deterministic because `Map` / `Set` iteration is insertion-ordered.
 * - {@link canonicalHalfByPosition} — GEOMETRIC and antisymmetric, for
 *   stateless picks that must agree across calls with no shared scan
 *   (e.g. a reference-edge key). Same spirit as `selfLoopArcForward`.
 *
 * Sites where either half gives the same answer (pure dedup) keep their id
 * compare, with a comment saying the choice is immaterial.
 */
import type { HalfEdge } from './HalfEdgeMesh';
import { edgeOf } from './RadialRingCore';

/**
 * `true` the first time a scan meets any half of an undirected edge,
 * `false` for every other half (on an edge with more than one use, ADR-110,
 * every half of every use). `seen` is the scan's own set, created empty
 * before the loop, and holds each edge's `edgeOf` key; the rule is "keep
 * the half the scan meets first", so the pick follows the iteration order
 * of whatever is scanned (the mesh's insertion-ordered `halfEdges` map, a
 * spatial query's result list, …) — never the random ids.
 *
 * Call it at the point the old `he.id > he.twin.id` skip sat, so the
 * filters before it see both halves exactly as before.
 * @internal
 */
export function isFirstHalfOfPair(he: HalfEdge, seen: Set<HalfEdge>): boolean {
    const edge = edgeOf(he);
    if (seen.has(edge)) return false;
    seen.add(edge);
    return true;
}

/**
 * The half of a twin pair whose ORIGIN is lexicographically smaller than
 * its destination (x, then y, then z). Antisymmetric — `he` and `he.twin`
 * resolve to the same half — and a pure function of geometry, so it is
 * stable across runs and across calls with no shared state.
 *
 * Coincident endpoints (a self-loop circle, a zero-length edge) cannot be
 * ordered by position; those fall back to the id compare. Callers must
 * only use this where that residual is immaterial (both halves then have
 * the same endpoints; see the call site's note).
 * @internal
 */
export function canonicalHalfByPosition(he: HalfEdge): HalfEdge {
    const twin = he.twin;
    if (!twin) return he;
    const o = twin.vertex.position;
    const d = he.vertex.position;
    const c = o.x !== d.x ? o.x - d.x : o.y !== d.y ? o.y - d.y : o.z - d.z;
    if (c < 0) return he;
    if (c > 0) return twin;
    return he.id > twin.id ? twin : he;
}
