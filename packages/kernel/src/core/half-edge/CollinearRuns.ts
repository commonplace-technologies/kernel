/**
 * A flat face's boundary with straight runs of points on it, triangulated
 * without a triangle of no area.
 *
 * The BSP gateway densifies every edge once, for every face that reads it
 * ({@link ../bsp/TessellationGateway.ts}, `BspEdgeSampler`), so a straight edge
 * shared with a curved face carries that face's samples: the side of a box
 * whose top is twisted has the top's rail samples along its top edge, all
 * on one line. `earcut` on such a ring takes three neighboring samples
 * for an ear whenever rounding makes them turn the right way, and emits a
 * triangle with no area. Its winding is then rounding noise, so it can
 * face the wrong way and leave the soup open, and its middle vertex lies on
 * its own long edge, a T-junction. Off the axes rounding does this at every
 * scale; at building scale tilted off-origin the box's soup had 62 open
 * edges with nothing drawn on it.
 *
 * So the runs are taken out first. {@link reduceCollinearRuns} keeps a
 * ring's corners and records, for each pair of corners it keeps, the points
 * that lie on the segment between them. `earcut` triangulates the corners,
 * and {@link fanWayPoints} puts the recorded points back: a triangle with
 * recorded points on an edge is fanned from its opposite corner. Nothing
 * is moved and no point is added; the points go back by index, so none is
 * lost to a tolerance. A ring with no run is passed through untouched, and
 * its face triangulates exactly as before.
 *
 * @see ../bsp/TessellationGateway.ts
 */

import type { Vector3 } from '../math/linear';
import { TOLERANCES } from '../math/KernelTolerances';
import { earcutTouchingHoles } from './EarcutTouchingHoles';

/**
 * A ring with its straight runs taken out.
 * @internal
 */
export interface ReducedRing {
    /** The ring's corners, as indices into the caller's positions, in ring order. */
    readonly corners: number[];
}

/**
 * The points taken out of runs, by the corner pair they lie between.
 * `get(\`${a}>${b}\`)` lists them from `a` to `b`; the reverse key lists
 * them from `b` to `a`.
 * @internal
 */
export type WayPoints = Map<string, number[]>;

/**
 * `true` when every point `ring[k]`, `from < k < to` (indices into `ring`,
 * cyclic), lies on the segment `ring[from] → ring[to]`: within
 * `TOLERANCES.sinThetaDegeneracy` of the segment's length off its line,
 * and strictly between its ends, in order.
 */
function runIsStraight(
    ring: readonly number[],
    positions: readonly Vector3[],
    from: number,
    to: number,
): boolean {
    const n = ring.length;
    const a = positions[ring[from % n]];
    const b = positions[ring[to % n]];
    const dx = b.x - a.x;
    const dy = b.y - a.y;
    const dz = b.z - a.z;
    const len2 = dx * dx + dy * dy + dz * dz;
    if (!(len2 > 0)) return false;
    const off2 = TOLERANCES.sinThetaDegeneracy * TOLERANCES.sinThetaDegeneracy * len2;
    let last = 0;
    for (let k = from + 1; k < to; k++) {
        const p = positions[ring[k % n]];
        const px = p.x - a.x;
        const py = p.y - a.y;
        const pz = p.z - a.z;
        const t = (px * dx + py * dy + pz * dz) / len2;
        if (!(t > last) || !(t < 1)) return false;
        last = t;
        // |p × d|² / |d|² is the squared distance off the line.
        const cx = py * dz - pz * dy;
        const cy = pz * dx - px * dz;
        const cz = px * dy - py * dx;
        if ((cx * cx + cy * cy + cz * cz) / len2 > off2) return false;
    }
    return true;
}

/**
 * Take the straight runs out of `ring` (indices into `positions`, in ring
 * order): every point lying on the segment between the corners on either
 * side of it is recorded in `wayPoints` under that pair and left out of
 * the returned corners.
 *
 * The test is against the run's own chord, so a slowly turning run of
 * samples (an arc of large radius) does not drift off its chord one
 * sample at a time; and it is relative (`sinThetaDegeneracy`), so it reads
 * the same at every scale. A ring with no point to take out comes back as
 * the same indices, in the same order, from the same start.
 * @internal
 */
export function reduceCollinearRuns(
    ring: readonly number[],
    positions: readonly Vector3[],
    wayPoints: WayPoints,
): ReducedRing {
    const n = ring.length;
    if (n < 4) return { corners: [...ring] };
    // A point that is a corner whatever the rest of the ring does.
    let start = -1;
    for (let i = 0; i < n && start < 0; i++) {
        if (!runIsStraight(ring, positions, i + n - 1, i + n + 1)) start = i;
    }
    if (start < 0) return { corners: [...ring] };
    // Fast path: no point lies between its two neighbors.
    let any = false;
    for (let i = 0; i < n && !any; i++) {
        if (runIsStraight(ring, positions, i + n - 1, i + n + 1)) any = true;
    }
    if (!any) return { corners: [...ring] };

    const corners: number[] = [];
    let k = start;
    const end = start + n;
    while (k < end) {
        corners.push(ring[k % n]);
        let j = k + 1;
        while (j + 1 <= end && runIsStraight(ring, positions, k, j + 1)) j++;
        if (j > k + 1) {
            const between: number[] = [];
            for (let m = k + 1; m < j; m++) between.push(ring[m % n]);
            const a = ring[k % n];
            const b = ring[j % n];
            wayPoints.set(`${a}>${b}`, between);
            wayPoints.set(`${b}>${a}`, [...between].reverse());
        }
        k = j;
    }
    // Rotate so the reduced ring starts where the input did when that point
    // is still a corner (it reads the same to a caller that logs the start).
    const head = corners.indexOf(ring[0]);
    if (head > 0) return { corners: [...corners.slice(head), ...corners.slice(0, head)] };
    return { corners };
}

/**
 * Put the recorded points back into triangles over the corners: a triangle
 * `(a, b, c)` with points `w₁ … w_k` recorded on edge `a → b` becomes the
 * fan `(a, w₁, c), (w₁, w₂, c), …, (w_k, b, c)`, and each piece is looked
 * at again for the triangle's other two edges. The fan keeps the
 * triangle's winding, and no piece has three points on one line unless
 * the triangle had. A triangle with nothing recorded on its edges is
 * passed through as it is.
 *
 * @param tris Triangles as index triples into the caller's positions.
 * @returns The refined triangles, in the same form.
 * @internal
 */
export function fanWayPoints(tris: readonly number[], wayPoints: WayPoints): number[] {
    if (wayPoints.size === 0) return [...tris];
    const out: number[] = [];
    // An edge is split once along one path of pieces, a path splits at
    // most 256 edges, and the pieces made in all are bounded: way points
    // that lead back to an edge already split (a ring that crosses itself,
    // or numbers no ring holds) would otherwise split without end, or past
    // the call stack. A piece past any of these stays as it is.
    let points = 0;
    for (const between of wayPoints.values()) points += between.length;
    let budget = 16 * (tris.length + points) + 1024;
    const splitting = new Set<string>();
    const refine = (a: number, b: number, c: number): void => {
        const tri = [a, b, c];
        for (let e = 0; e < 3 && --budget > 0; e++) {
            const p = tri[e];
            const q = tri[(e + 1) % 3];
            const r = tri[(e + 2) % 3];
            const key = `${p}>${q}`;
            const between = splitting.has(key) || splitting.size >= 256 ? undefined : wayPoints.get(key);
            if (!between) continue;
            const chain = [p, ...between, q];
            splitting.add(key);
            for (let m = 0; m + 1 < chain.length; m++) refine(chain[m], chain[m + 1], r);
            splitting.delete(key);
            return;
        }
        out.push(a, b, c);
    };
    for (let t = 0; t + 2 < tris.length; t += 3) refine(tris[t], tris[t + 1], tris[t + 2]);
    return out;
}

/**
 * `earcut` leaves out a ring point it cannot make an ear of: a boundary
 * that crosses itself (a loft wall whose arc dips under the edge it ends
 * on). Leaving it out opens the soup along the run it skipped, so each
 * such run goes back in, fanned from the triangle across the chord that
 * skipped it ({@link fanWayPoints}), as the converter's fan always filled
 * it. A ring whose every point is used comes back as it was.
 * @internal
 */
export function keepEveryRingPoint(tris: number[], rings: readonly (readonly number[])[], positions: readonly Vector3[]): number[] {
    // Every ring point used by index: the usual case, read without keys.
    const byIndex = new Uint8Array(positions.length);
    for (let k = 0; k < tris.length; k++) byIndex[tris[k]] = 1;
    if (rings.every((ring) => ring.every((i) => byIndex[i] === 1))) return tris;
    // A point two rings share (holes meeting along a line) is used when
    // either copy of it is.
    const at = (i: number) => `${positions[i].x}|${positions[i].y}|${positions[i].z}`;
    const usedAt = new Set(tris.map(at));
    const used = { has: (i: number) => byIndex[i] === 1 || usedAt.has(at(i)) };
    if (rings.every((ring) => ring.every((i) => used.has(i)))) return tris;
    const runs: WayPoints = new Map();
    for (const ring of rings) {
        const n = ring.length;
        const start = ring.findIndex((i) => used.has(i));
        if (start < 0) continue;
        for (let k = 0; k < n;) {
            const a = ring[(start + k) % n];
            let j = k + 1;
            while (j < n && !used.has(ring[(start + j) % n])) j++;
            if (j > k + 1) {
                const between: number[] = [];
                for (let m = k + 1; m < j; m++) between.push(ring[(start + m) % n]);
                const b = ring[(start + j) % n];
                runs.set(`${a}>${b}`, between);
                runs.set(`${b}>${a}`, [...between].reverse());
            }
            k = j;
        }
    }
    return fanWayPoints(tris, runs);
}

/** `t` of `p` along `a → b` when `p` lies strictly between them on the segment (see {@link runIsStraight}); else `null`. */
function onSegment(a: Vector3, b: Vector3, p: Vector3): number | null {
    const dx = b.x - a.x, dy = b.y - a.y, dz = b.z - a.z;
    const len2 = dx * dx + dy * dy + dz * dz;
    if (!(len2 > 0)) return null;
    const px = p.x - a.x, py = p.y - a.y, pz = p.z - a.z;
    const t = (px * dx + py * dy + pz * dz) / len2;
    if (!(t > 0) || !(t < 1)) return null;
    const cx = py * dz - pz * dy, cy = pz * dx - px * dz, cz = px * dy - py * dx;
    const off2 = TOLERANCES.sinThetaDegeneracy * TOLERANCES.sinThetaDegeneracy * len2;
    return (cx * cx + cy * cy + cz * cz) / len2 > off2 ? null : t;
}

/**
 * Split the triangles of `tris` whose edge runs along a ring's straight
 * edge and past it, at the ring points that lie on that triangle edge.
 *
 * `earcut` may join two points of a line that two holes' edges run along
 * (or a hole's edge and the outline's) by one triangle edge, passing over
 * the hole edges' inner ends: those ends lie on the triangle's edge, not
 * at its corners, so the edge the neighbor face draws meets the fill at a
 * T-junction (NIST FTC 09, a plate of 36 holes, two of them on one line).
 * For each triangle edge `p → q`, the ring points reached from `p` (and
 * from `q`) by ring edges that stay on the segment are recorded, in order
 * from `p`, and the triangle is fanned through them ({@link fanWayPoints}).
 * Triangles with no such edge come back as they were.
 *
 * @param rings Each ring's indices into `positions`, in ring order.
 * @internal
 */
export function splitAtRingPointsOnEdges(tris: readonly number[], rings: readonly (readonly number[])[], positions: readonly Vector3[]): number[] {
    // Each ring point's two ring neighbors (-1: not on a ring).
    const prev = new Int32Array(positions.length).fill(-1);
    const next = new Int32Array(positions.length).fill(-1);
    for (const ring of rings) {
        const n = ring.length;
        for (let k = 0; k < n; k++) {
            prev[ring[k]] = ring[(k + n - 1) % n];
            next[ring[k]] = ring[(k + 1) % n];
        }
    }
    let runs: WayPoints | null = null;
    // The ring points from `start` along the segment `a → b`, with their `t`:
    // a walk each way round the ring while it stays on the segment.
    const walk = (start: number, a: Vector3, b: Vector3, out: Map<number, number>): void => {
        for (const step of [prev, next]) {
            let at = start;
            for (let guard = 0; guard < positions.length; guard++) {
                const m = step[at];
                if (m < 0 || m === start || out.has(m)) break;
                const t = onSegment(a, b, positions[m]);
                if (t === null) break;
                out.set(m, t);
                at = m;
            }
        }
    };
    for (let i = 0; i + 2 < tris.length; i += 3) {
        for (let e = 0; e < 3; e++) {
            const p = tris[i + e];
            const q = tris[i + (e + 1) % 3];
            // A ring edge has nothing between its ends.
            if (next[p] === q || prev[p] === q) continue;
            const a = positions[p], b = positions[q];
            // Quick reject: neither end's ring neighbors lie on the segment.
            if ((prev[p] < 0 || onSegment(a, b, positions[prev[p]]) === null)
                && (next[p] < 0 || onSegment(a, b, positions[next[p]]) === null)
                && (prev[q] < 0 || onSegment(a, b, positions[prev[q]]) === null)
                && (next[q] < 0 || onSegment(a, b, positions[next[q]]) === null)) continue;
            runs ??= new Map();
            if (runs.has(`${p}>${q}`)) continue;
            const on = new Map<number, number>();
            walk(p, a, b, on);
            walk(q, a, b, on);
            const between = [...on].sort((x, y) => x[1] - y[1]).map(([m]) => m);
            runs.set(`${p}>${q}`, between);
            runs.set(`${q}>${p}`, [...between].reverse());
        }
    }
    return runs === null || runs.size === 0 ? [...tris] : fanWayPoints(tris, runs);
}

/**
 * A hole's ring cut into one ring per hole where it passes a point twice:
 * two holes that meet at a corner are one ring through the corner twice
 * (validator rule 32), and `earcut` can lose one of them when given the
 * ring whole.
 */
function holesAtRepeats(ring: readonly number[], positions: readonly Vector3[]): number[][] {
    const out: number[][] = [];
    const stack: number[] = [];
    // Where each point stands on the stack, by its coordinates: one look-up per point.
    const onStack = new Map<string, number>();
    const key = (i: number): string => `${positions[i].x},${positions[i].y},${positions[i].z}`;
    for (const i of ring) {
        const at = onStack.get(key(i));
        if (at === undefined) { onStack.set(key(i), stack.length); stack.push(i); continue; }
        const part = stack.splice(at + 1);
        for (const j of part) onStack.delete(key(j));
        if (part.length >= 2) out.push([stack[at], ...part]);
    }
    if (stack.length >= 3) out.push(stack);
    return out;
}

/**
 * The triangles of a flat region bounded by `rings` (indices into
 * `positions`, the outline first, then each hole), as index triples into
 * `positions`; `null` when the outline is one straight line. The one
 * planar triangulation the drawing and the tessellation core share:
 *
 * 1. a hole's ring through a point twice is cut there into one ring per
 *    hole, and each ring's straight runs are taken out
 *    ({@link reduceCollinearRuns});
 * 2. the corners are ear clipped (`earcut`), a hole touching the outline
 *    spliced into it where the plain clip loses area
 *    ({@link earcutTouchingHoles});
 * 3. the runs are fanned back in ({@link fanWayPoints});
 * 4. a ring point the clip left out goes back in ({@link keepEveryRingPoint});
 * 5. a triangle edge with ring points on it is split at them
 *    ({@link splitAtRingPointsOnEdges}).
 *
 * The triangles are wound as `earcut` winds them in the projection
 * `flat` gives (`x, y` per point of `positions`); the caller turns them
 * to its face.
 * @internal
 */
export function triangulateRings(
    rings: readonly (readonly number[])[],
    positions: readonly Vector3[],
    flat: (i: number) => { x: number; y: number },
): number[] | null {
    const wayPoints: WayPoints = new Map();
    const coords: number[] = [];
    const toIndex: number[] = [];
    const holes: number[] = [];
    const cut = [rings[0], ...rings.slice(1).flatMap((ring) => holesAtRepeats(ring, positions))];
    for (let r = 0; r < cut.length; r++) {
        const { corners } = reduceCollinearRuns(cut[r], positions, wayPoints);
        if (corners.length < 3) {
            // A ring that is all one line: no area of its own to cut out,
            // and an outline of no area has no fill.
            if (r === 0) return null;
            continue;
        }
        if (r > 0) holes.push(toIndex.length);
        for (const i of corners) {
            const p = flat(i);
            coords.push(p.x, p.y);
            toIndex.push(i);
        }
    }
    const tris = earcutTouchingHoles(coords, holes).map((k) => toIndex[k]);
    return splitAtRingPointsOnEdges(keepEveryRingPoint(fanWayPoints(tris, wayPoints), rings, positions), rings, positions);
}
