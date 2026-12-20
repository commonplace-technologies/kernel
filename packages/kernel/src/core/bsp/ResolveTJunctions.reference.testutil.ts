/**
 * The T-junction zip as it was before the fold queue: every step scans
 * every vertex for the tightest fold. Kept as the reference the queued
 * zip (`ResolveTJunctions.ts`) is held to, choice for choice
 * (`ResolveTJunctions.foldOrder.test.ts`).
 */
import { Vector3 } from '../math/linear';
import type { BspPolygon } from './BspTree';
import { TOLERANCES } from '../math/KernelTolerances';
import { createVertexWeld, type VertexWeld } from './VertexWeld';
import type { ReconciledPolygon } from './ResolveTJunctions';

/** `ResolveTJunctions.CRACK_WIDTH_IN_BANDS`, restated: the test mocks that module, and importing it here would wait on the mock. */
const CRACK_WIDTH_IN_BANDS = 8;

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
export function resolveTJunctionsByScan(
    polygons: readonly BspPolygon[],
    weld: VertexWeld = createVertexWeld(TOLERANCES.booleanTessellationChord),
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
    const count = new Map<string, number>();
    for (const k of keys) {
        const n = k.length;
        if (n < 3) continue;
        for (let i = 0; i < n; i++) {
            const a = k[i];
            const b = k[(i + 1) % n];
            if (a === b) continue;
            const e = `${a}>${b}`;
            count.set(e, (count.get(e) ?? 0) + 1);
        }
    }
    const open: OpenEdge[] = [];
    const taken = new Map<string, number>();
    for (let p = 0; p < polygons.length; p++) {
        const k = keys[p];
        const n = k.length;
        if (n < 3) continue;
        for (let i = 0; i < n; i++) {
            const from = k[i];
            const to = k[(i + 1) % n];
            if (from === to) continue;
            const e = `${from}>${to}`;
            const deficit = (count.get(e) ?? 0) - (count.get(`${to}>${from}`) ?? 0);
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
    const width = CRACK_WIDTH_IN_BANDS * TOLERANCES.booleanTessellationChord;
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
    const tightestFold = (): Fold | null => {
        let best: Fold | null = null;
        for (const [v, ins] of arriving) {
            const outs = leaving.get(v);
            if (!outs || outs.size === 0) continue;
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
        }
        return best;
    };

    for (let fold = tightestFold(); fold; fold = tightestFold()) {
        const { incoming, outgoing } = fold;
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
