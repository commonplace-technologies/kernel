/**
 * ADR-036 — Assembly-time reconciliation of the recombined soup: the
 * edges the weld would leave without a twin.
 *
 * **Where they come from.** The fragment selection is right; what is not
 * watertight is the geometry the BSP hands to {@link ./AssembleBrep.ts}.
 *
 *   - *T-junctions.* When one operand's planes split the other's faces
 *     ({@link ./PlaneEdgeIntersect.ts#splitPolygonAtPlane}), the crossing
 *     vertex is inserted on the split fragment but not on the neighbor
 *     sharing that edge. The neighbor keeps a long edge `A → B`; the
 *     split side carries `B → M` and `M → A`.
 *   - *Band disagreements.* Classification treats a vertex within
 *     {@link TOLERANCES.booleanTessellationChord} of a plane as on it.
 *     The two operands therefore read one intersection curve slightly
 *     differently: a vertex one side computed sits a band or so off the
 *     edge the other side kept straight, and where two nearly coplanar
 *     facets meet (every curved wall is a run of them) the two sides put
 *     the bend at different points along the seam, tens of bands apart.
 *
 * Either way the soup is left with a CRACK: open edges that run out along
 * one side of a seam and back along the other, enclosing no area.
 *
 * **What this pass does.** It zips each crack from its tips
 * ({@link zipCracks}), inserting existing soup vertices as way-points on
 * the edges that need them. Classification ({@link ./Classify.ts}) and
 * the BSP tree are untouched; this is a pure pre-weld rewrite of the
 * flat `BspPolygon[]` boundary.
 *
 * **The conditions it keeps.**
 *
 *   1. *Existing vertices only.* No new point is ever computed, and no
 *      vertex moves.
 *   2. *Open edges only.* An edge that already has its reverse is never
 *      split, whatever lies near it: splitting it would take its partner
 *      away. (A distance test alone cannot tell: near the sharp corner of
 *      a thin fragment one vertex is within tolerance of two edges, and
 *      only one of them is missing it.)
 *   3. *Connectivity before distance.* A vertex is inserted into an edge
 *      only when an open edge joins the two head to tail and doubles
 *      back along it. The distance gate, {@link CRACK_WIDTH_IN_BANDS}, is
 *      what keeps a hole with real area from being closed.
 *   4. *One identity.* "The same vertex" is the assembly weld's answer
 *      ({@link ./VertexWeld.ts}); the caller passes the weld it will
 *      assemble with.
 *
 * Anything the zip cannot close stays open, and
 * {@link ./MeshBoolean.ts} refuses the result as before.
 *
 * @see ./AssembleBrep.ts
 * @see ./VertexWeld.ts
 * @see ./PlaneEdgeIntersect.ts
 * @see ADR-036
 */

import { Vector3 } from '../math/linear';
import type { BspPolygon } from './BspTree';
import { createVertexWeld, type VertexWeld } from './VertexWeld';
import { booleanChord } from './BooleanScale';

/**
 * A fragment after reconciliation. `waypoint[i]` is `true` when
 * `vertices[i]` was inserted on a side of the fragment (it is not one of
 * its corners); absent when nothing was inserted.
 * {@link triangulateReconciled} reads it.
 * @internal
 */
export interface ReconciledPolygon extends BspPolygon {
    waypoint?: readonly boolean[];
}

/**
 * How wide a crack {@link zipCracks} closes, in multiples of the
 * on-plane band. The two operands read one intersection curve off
 * different planes, each within the band of the other's, so the two
 * readings sit `band / sin φ` apart for a dihedral `φ` between the cut
 * faces. Eight bands closes every cut steeper than about 7°; a shallower
 * one stays open and the Boolean is refused, as before.
 * @internal
 */
export const CRACK_WIDTH_IN_BANDS = 8;

/** A welded vertex index. */
type Key = number;

/**
 * An open edge of the soup, and what is still open of it: `from → to`
 * shrinks from either end as the crack it lies on is zipped.
 */
interface OpenEdge {
    poly: number;
    edge: number;
    from: Key;
    to: Key;
    /** Way-points inserted from the edge's start, in order along it. */
    tailSplits: Key[];
    /** Way-points inserted from the edge's end, in order back from it. */
    headSplits: Key[];
}

/**
 * Close the cracks between fragment edges so the welded assembly is
 * watertight.
 *
 * **Pure.** Input polygons are not mutated; a polygon that gains no
 * way-point is returned by identity, and a soup with no open edge is
 * returned as it came.
 *
 * @param polygons The Phase-4 recombined boundary — a flat fragment list.
 * @param weld The assembly's vertex weld. Defaults to a fresh one at
 *        {@link TOLERANCES.booleanTessellationChord}.
 * @returns The same boundary with way-points inserted on its open edges.
 * @internal
 */
export function resolveTJunctions(
    polygons: readonly BspPolygon[],
    weld: VertexWeld = createVertexWeld(booleanChord()),
): ReconciledPolygon[] {
    // "One vertex" here is exactly the assembly weld's notion of identity.
    const vkey = (v: Vector3): Key => weld.indexOf(v);

    const open = openEdgesOf(polygons, vkey);
    if (open.length === 0) return polygons as ReconciledPolygon[];
    return insertWaypoints(polygons, zipCracks(polygons, open));
}

/**
 * The open edges of a soup: for every directed edge with more copies
 * than its reverse, as many instances as the difference.
 */
function openEdgesOf(
    polygons: readonly BspPolygon[],
    vkey: (v: Vector3) => Key,
): OpenEdge[] {
    const keys: Key[][] = polygons.map((poly) => poly.vertices.map(vkey));
    // A directed edge `a → b` is keyed `a·n + b` over the `n` keys seen:
    // exact below 2^53, i.e. ~9e7 vertices (as `MeshGLConverter` keys its
    // edges). Numbers, not `"a>b"` strings: building those was the bulk
    // of this pass.
    let n = 1;
    for (const k of keys) for (const x of k) if (x >= n) n = x + 1;
    const edge = (a: Key, b: Key): number => a * n + b;
    const count = new Map<number, number>();
    for (const k of keys) {
        const m = k.length;
        if (m < 3) continue;
        for (let i = 0; i < m; i++) {
            const a = k[i];
            const b = k[(i + 1) % m];
            if (a === b) continue;
            const e = edge(a, b);
            count.set(e, (count.get(e) ?? 0) + 1);
        }
    }
    const open: OpenEdge[] = [];
    const taken = new Map<number, number>();
    for (let p = 0; p < polygons.length; p++) {
        const k = keys[p];
        const m = k.length;
        if (m < 3) continue;
        for (let i = 0; i < m; i++) {
            const from = k[i];
            const to = k[(i + 1) % m];
            if (from === to) continue;
            const e = edge(from, to);
            const deficit = (count.get(e) ?? 0) - (count.get(edge(to, from)) ?? 0);
            const seen = taken.get(e) ?? 0;
            if (seen >= deficit) continue;
            taken.set(e, seen + 1);
            open.push({ poly: p, edge: i, from, to, tailSplits: [], headSplits: [] });
        }
    }
    return open;
}

/** Rewrite each polygon to walk through the way-points recorded on its edges. */
function insertWaypoints(
    polygons: readonly ReconciledPolygon[],
    split: ReadonlyMap<number, ReadonlyMap<number, readonly Vector3[]>>,
): ReconciledPolygon[] {
    if (split.size === 0) return polygons as ReconciledPolygon[];
    return polygons.map((poly, p) => {
        const byEdge = split.get(p);
        if (!byEdge) return poly;
        const vertices: Vector3[] = [];
        const waypoint: boolean[] = [];
        for (let i = 0; i < poly.vertices.length; i++) {
            vertices.push(poly.vertices[i]);
            waypoint.push(poly.waypoint?.[i] ?? false);
            for (const w of byEdge.get(i) ?? []) {
                vertices.push(w);
                waypoint.push(true);
            }
        }
        return { vertices, normal: poly.normal, sourceFace: poly.sourceFace, waypoint };
    });
}

/**
 * A binary min-heap of folds by `off`, then by `rank` (a vertex's place
 * in the order edges first arrived), so equal folds come out as a scan in
 * that order would find them.
 */
interface Queued<F> {
    off: number;
    rank: number;
    /** The vertex the fold is at, and the read of it the fold came from. */
    at: Key;
    ver: number;
    fold: F;
}

class FoldQueue<F> {
    private readonly items: Array<Queued<F>> = [];

    private less(i: number, j: number): boolean {
        const a = this.items[i], b = this.items[j];
        return a.off < b.off || (a.off === b.off && a.rank < b.rank);
    }

    private swap(i: number, j: number): void {
        const t = this.items[i];
        this.items[i] = this.items[j];
        this.items[j] = t;
    }

    push(item: Queued<F>): void {
        const items = this.items;
        items.push(item);
        let i = items.length - 1;
        while (i > 0) {
            const parent = (i - 1) >> 1;
            if (!this.less(i, parent)) break;
            this.swap(i, parent);
            i = parent;
        }
    }

    pop(): Queued<F> | undefined {
        const items = this.items;
        if (items.length === 0) return undefined;
        const top = items[0];
        const last = items.pop()!;
        if (items.length > 0) {
            items[0] = last;
            let i = 0;
            for (;;) {
                const l = 2 * i + 1, r = l + 1;
                let m = i;
                if (l < items.length && this.less(l, m)) m = l;
                if (r < items.length && this.less(r, m)) m = r;
                if (m === i) break;
                this.swap(i, m);
                i = m;
            }
        }
        return top;
    }
}

/**
 * Zip the cracks among the open edges and say where each was split.
 *
 * A CRACK is a run of open edges that encloses no area: it goes out
 * along one side of a seam and comes back along the other. A T-junction
 * is the simplest one (`A → B` out, `B → M → A` back). The two sides
 * also disagree by the on-plane band: a vertex one side computed sits a
 * band or so off the edge the other side kept straight, and where two
 * nearly coplanar facets meet, the two sides put the bend at different
 * points along the seam.
 *
 * A crack is closed from its tips, by connectivity first and distance
 * second. A TIP is a vertex `v` where an open edge `u → v` arrives and
 * an open edge `v → w` leaves back the way the first came: `w` lies on
 * the segment `v … u` (or `u` on `v … w`), within
 * {@link CRACK_WIDTH_IN_BANDS} bands. The longer edge is split at the
 * shorter one's far end, the two equal pieces cancel, and what is left of
 * the longer edge is open from that vertex on, which is the next tip.
 * Two open edges that are each other's reverse cancel outright.
 *
 * Where two cracks meet at a small angle a vertex near the meeting point
 * is within the width of both; the tightest fold is always zipped first,
 * so each crack takes its own vertices.
 *
 * Every step removes at least one open edge, so the loop terminates. A
 * hole with real area has no tip: it stays open and the Boolean is
 * refused as before.
 */
function zipCracks(
    polygons: readonly ReconciledPolygon[],
    open: OpenEdge[],
): Map<number, Map<number, Vector3[]>> {
    const width = CRACK_WIDTH_IN_BANDS * booleanChord();
    const position = new Map<Key, Vector3>();
    const arriving = new Map<Key, Set<OpenEdge>>();
    const leaving = new Map<Key, Set<OpenEdge>>();
    const link = (map: Map<Key, Set<OpenEdge>>, at: Key, e: OpenEdge): void => {
        const set = map.get(at);
        if (set) set.add(e); else map.set(at, new Set([e]));
    };
    for (const e of open) {
        const verts = polygons[e.poly].vertices;
        if (!position.has(e.from)) position.set(e.from, verts[e.edge]);
        if (!position.has(e.to)) position.set(e.to, verts[(e.edge + 1) % verts.length]);
        link(leaving, e.from, e);
        link(arriving, e.to, e);
    }
    const close = (e: OpenEdge): void => {
        leaving.get(e.from)!.delete(e);
        arriving.get(e.to)!.delete(e);
    };

    /** How far `p` is off the segment `a … b`, or `null` when it is not strictly between its ends. */
    const ab = new Vector3();
    const ap = new Vector3();
    const offSegment = (p: Key, a: Key, b: Key): number | null => {
        const pa = position.get(a)!;
        ab.subVectors(position.get(b)!, pa);
        ap.subVectors(position.get(p)!, pa);
        const len2 = ab.lengthSq();
        if (len2 === 0) return null;
        const t = ap.dot(ab) / len2;
        if (t <= 0 || t >= 1) return null;
        const off = ap.addScaledVector(ab, -t).length();
        return off <= width ? off : null;
    };

    interface Fold { incoming: OpenEdge; outgoing: OpenEdge; trim: 'none' | 'incoming' | 'outgoing'; off: number }
    /** The tightest fold at `v`: the first of the least `off`, in the sets' order. */
    const foldAt = (v: Key): Fold | null => {
        const ins = arriving.get(v);
        const outs = leaving.get(v);
        if (!ins || !outs || outs.size === 0) return null;
        let best: Fold | null = null;
        for (const incoming of ins) {
            for (const outgoing of outs) {
                let fold: Fold | null = null;
                if (outgoing.to === incoming.from) {
                    fold = { incoming, outgoing, trim: 'none', off: -1 };
                } else {
                    const short = offSegment(outgoing.to, v, incoming.from);
                    const long = short === null ? offSegment(incoming.from, v, outgoing.to) : null;
                    if (short !== null) fold = { incoming, outgoing, trim: 'incoming', off: short };
                    else if (long !== null) fold = { incoming, outgoing, trim: 'outgoing', off: long };
                }
                if (fold && (!best || fold.off < best.off)) best = fold;
            }
        }
        return best;
    };

    // The tightest fold of all is zipped first; of equal ones, the one at
    // the vertex that first had an edge arrive. Each vertex's own tightest
    // fold is kept in a queue, and a zip step re-reads only the vertices
    // whose open edges it changed: a fold at `v` depends on nothing but
    // the edges arriving at and leaving `v`. (Scanning every vertex at
    // every step was quadratic in the open edges: most of a curved
    // Boolean's time.)
    const rank = new Map<Key, number>();
    for (const v of arriving.keys()) rank.set(v, rank.size);
    const queue = new FoldQueue<Fold>();
    const version = new Map<Key, number>();
    const reread = (v: Key): void => {
        const r = rank.get(v);
        if (r === undefined) return; // no edge ever arrives: never a fold
        const ver = (version.get(v) ?? 0) + 1;
        version.set(v, ver);
        const fold = foldAt(v);
        if (fold) queue.push({ off: fold.off, rank: r, at: v, ver, fold });
    };
    for (const v of arriving.keys()) reread(v);
    const tightestFold = (): Fold | null => {
        for (let top = queue.pop(); top; top = queue.pop()) {
            if (version.get(top.at) === top.ver) return top.fold;
        }
        return null;
    };

    for (let fold = tightestFold(); fold; fold = tightestFold()) {
        const { incoming, outgoing } = fold;
        // The vertices whose edges this step changes, before it moves them.
        const v = incoming.to, u = incoming.from, w = outgoing.to;
        close(incoming);
        close(outgoing);
        if (fold.trim === 'incoming') {
            // `u → v` is the longer: its piece `w → v` cancels `v → w`.
            incoming.headSplits.push(outgoing.to);
            incoming.to = outgoing.to;
            link(leaving, incoming.from, incoming);
            link(arriving, incoming.to, incoming);
        } else if (fold.trim === 'outgoing') {
            // `v → w` is the longer: its piece `v → u` cancels `u → v`.
            outgoing.tailSplits.push(incoming.from);
            outgoing.from = incoming.from;
            link(leaving, outgoing.from, outgoing);
            link(arriving, outgoing.to, outgoing);
        }
        reread(v);
        if (u !== v) reread(u);
        if (w !== v && w !== u) reread(w);
    }

    const split = new Map<number, Map<number, Vector3[]>>();
    for (const e of open) {
        if (e.tailSplits.length + e.headSplits.length === 0) continue;
        const along = [...e.tailSplits, ...[...e.headSplits].reverse()];
        let byEdge = split.get(e.poly);
        if (!byEdge) split.set(e.poly, (byEdge = new Map()));
        byEdge.set(e.edge, along.map((k) => position.get(k)!));
    }
    return split;
}

/**
 * Triangulate one reconciled fragment so that no triangle has its three
 * vertices on one side of the fragment.
 *
 * A fan from vertex 0 does: with a way-point `M` on the side `A → B` it
 * emits the flat triangle `(A, M, B)`, whose "diagonal" `A … B` lies
 * along the fragment's own boundary. The neighbor across that side
 * carries the same way-point and emits the same diagonal, so the edge
 * `A … B` ends up with four half-edges and the weld cannot twin it. The
 * flat triangles also reach the coplanar merge with no normal.
 *
 * Here every diagonal joins two different sides, so it is strictly
 * inside the fragment and no other fragment can share it. The choice is
 * combinatorial (which side each vertex is on), not metric: corners are
 * clipped as ears, and a corner is skipped when clipping it would leave
 * the rest of the fragment on fewer than three sides.
 *
 * A fragment with no way-point is fanned from vertex 0, as before.
 *
 * @param count The fragment's vertex count.
 * @param waypoint {@link ReconciledPolygon.waypoint}.
 * @returns Triples of positions in the fragment's vertex list.
 * @internal
 */
export function triangulateReconciled(
    count: number,
    waypoint: readonly boolean[] | undefined,
): Array<[number, number, number]> {
    const tris: Array<[number, number, number]> = [];
    if (!waypoint || !waypoint.some(Boolean)) {
        for (let i = 1; i + 1 < count; i++) tris.push([0, i, i + 1]);
        return tris;
    }
    // `line[i]` names the side the edge `v[i] → v[i + 1]` lies on. A
    // way-point continues the side it was inserted in.
    const first = waypoint.indexOf(false);
    if (first < 0) return tris;
    const v: number[] = [];
    const line: number[] = [];
    let side = -1;
    for (let s = 0; s < count; s++) {
        const i = (first + s) % count;
        if (!waypoint[i]) side++;
        v.push(i);
        line.push(side);
    }
    let nextLine = side + 1;
    while (v.length > 3) {
        const m = v.length;
        const sides = new Set(line).size;
        let clip = -1;
        for (let i = 0; i < m; i++) {
            const prev = (i + m - 1) % m;
            const arriving = line[prev];
            const leaving = line[i];
            if (arriving === leaving) continue; // a way-point: its ear is flat
            // A side survives the clip when its next vertex along is still on it.
            const lost = (line[(prev + m - 1) % m] === arriving ? 0 : 1)
                + (line[(i + 1) % m] === leaving ? 0 : 1);
            if (sides - lost + 1 >= 3) { clip = i; break; }
        }
        if (clip < 0) return tris; // no area left
        const prev = (clip + m - 1) % m;
        tris.push([v[prev], v[clip], v[(clip + 1) % m]]);
        line[prev] = nextLine++; // the diagonal is a side of what remains
        v.splice(clip, 1);
        line.splice(clip, 1);
    }
    if (new Set(line).size >= 3) tris.push([v[0], v[1], v[2]]);
    return tris;
}
