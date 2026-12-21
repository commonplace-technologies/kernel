/**
 * PieceSeams — seams as data for the pieces of a flat pattern that does
 * not develop (the material-aware pattern design, K5): split faces cut
 * into strips, and gores.
 *
 * A piece's outline is divided into **runs**, each a stretch of seam
 * line with a stable `key`: the face's boundary edges (keyed by the model
 * edge, so the piece across that edge carries the same key), the folds
 * between strips, and the long sides between gores. Each run carries its
 * seam allowance and **match marks** at equal spacing, so the pieces on
 * both sides of a seam can be lined up. The **cut path** is the outline
 * offset outward by each run's allowance plus half the kerf, mitered at
 * the corners.
 *
 * This is an affordance: which seams are cut, folded or joined, and with
 * what allowance, is the caller's choice (the material's seams, or the
 * user's). Nothing here is drawn by itself.
 * @module
 */
import { Vector2 } from '../math/linear';
import type { Face, HalfEdge } from '../half-edge/HalfEdgeMesh';
import { MAX_BOUNDARY_WALK_STEPS } from '../half-edge/FaceBounds';
import type { GoreSplit, StripSplit } from './StripSplit';
import type { MaterialSpec, SeamType } from './Material';
import { RESOLUTION_REL, UNIT_ZERO } from '../math/tolerances/basis';
import { shoelaceArea as signedArea } from '../math/PlanarPolygon';
import { refuse, type FabricationRefusal } from './FabricationRefusal';
import { say, sentences } from '../messages/say';

/**
 * Where a run sits: on an edge of the model face (`edge`), on the fold
 * between two strips of one face (`fold`), or on the side shared by two
 * gores, or a gore's side on the face's own edge (`gore-side`).
 * @internal
 */
export type SeamRunKind = 'edge' | 'fold' | 'gore-side';

/**
 * A match mark: a point on the seam line and the run's outward unit
 * normal there (a notch is cut along it).
 * @internal
 */
export interface SeamMark {
    at: Vector2;
    normal: Vector2;
}

/**
 * One run of seam line on a piece.
 * @internal
 */
export interface SeamRun {
    /**
     * Stable key the piece across the seam shares: `edge:<id>` for a model
     * edge (the smaller of its two half-edge ids), `fold:<face>:<k>` for
     * the fold after strip `k`, `gore:<face>:<k>` for the side between
     * gores `k − 1` and `k` (0 and the count: the face's first and last
     * gore sides).
     */
    key: string;
    kind: SeamRunKind;
    /** The face's boundary half-edge the run lies on; `null` for folds and gore sides. */
    halfEdgeId: string | null;
    /** The seam line, in the piece outline's (counter-clockwise) order. */
    path: Vector2[];
    length: number;
    /** Material beyond the seam line on this run (0 for a butt joint). */
    allowance: number;
    marks: SeamMark[];
}

/**
 * One piece's seams.
 * @internal
 */
export interface PieceSeams {
    /** The runs round the outline, counter-clockwise, then (for an uncut split face) its folds. */
    runs: SeamRun[];
    /** The outline offset outward by each run's allowance plus half the kerf. */
    cutPath: Vector2[];
    /** `false` when the cut path crosses itself (a tight concave corner). */
    cutPathSimple: boolean;
}

/**
 * How seams are laid out.
 * @internal
 */
export interface SeamOptions {
    /** The allowance on a run, by its key and kind; a number for every run. */
    allowance: number | ((run: { key: string; kind: SeamRunKind; halfEdgeId: string | null }) => number);
    /** The width the cut removes; the cut path runs half of it outside the allowance. */
    kerf: number;
    /** The spacing of match marks along a run: `max(1, round(length / spacing))` intervals, marks between. */
    markSpacing: number;
}

/**
 * Seam options from a material: its seam of `type` (or its first), its
 * kerf. The reason when the material has no such seam.
 * @internal
 */
export function seamOptionsFor(material: MaterialSpec, markSpacing: number, type?: SeamType): SeamOptions | FabricationRefusal {
    const seam = type ? material.seams.find((s) => s.type === type) : material.seams[0];
    if (!seam) return refuse('no-such-seam', sentences(type ? say('piece-seams/no-such-seam', { material: material.id, seam: type }) : say('piece-seams/no-such-seam#none', { material: material.id })));
    return { allowance: seam.allowance, kerf: material.kerf, markSpacing };
}

/** A run before its allowance and marks. */
interface RunInput {
    key: string;
    kind: SeamRunKind;
    halfEdgeId: string | null;
    path: Vector2[];
    /** Mark intervals fixed by the caller (shared between two pieces), else from the run's length. */
    intervals?: number;
}

function polylineLength(path: readonly Vector2[]): number {
    let len = 0;
    for (let i = 1; i < path.length; i++) len += path[i].distanceTo(path[i - 1]);
    return len;
}

/** The outward normal of segment `a → b` on a counter-clockwise loop. */
function outward(a: Vector2, b: Vector2): Vector2 {
    const d = b.clone().sub(a);
    const len = d.length();
    return len > 0 ? new Vector2(d.y / len, -d.x / len) : new Vector2();
}

/** Marks at `intervals` equal arc-length steps along `path`, ends excluded. */
function marksAlong(path: readonly Vector2[], intervals: number): SeamMark[] {
    const total = polylineLength(path);
    const out: SeamMark[] = [];
    if (!(total > 0)) return out;
    let seg = 0, walked = 0;
    for (let k = 1; k < intervals; k++) {
        const target = (total * k) / intervals;
        while (seg < path.length - 2 && walked + path[seg].distanceTo(path[seg + 1]) < target) {
            walked += path[seg].distanceTo(path[seg + 1]);
            seg++;
        }
        const a = path[seg], b = path[seg + 1];
        const l = a.distanceTo(b);
        const t = l > 0 ? (target - walked) / l : 0;
        out.push({ at: a.clone().lerp(b, Math.min(1, Math.max(0, t))), normal: outward(a, b) });
    }
    return out;
}

/** Longest a miter may reach, in offsets, before the corner is beveled. */
const MITER_LIMIT = 4;

/** Do segments `ab` and `cd` cross at an interior point of both? */
function segmentsCross(a: Vector2, b: Vector2, c: Vector2, d: Vector2): boolean {
    const o = (p: Vector2, q: Vector2, r: Vector2) => (q.x - p.x) * (r.y - p.y) - (q.y - p.y) * (r.x - p.x);
    const d1 = o(a, b, c), d2 = o(a, b, d), d3 = o(c, d, a), d4 = o(c, d, b);
    return d1 * d2 < 0 && d3 * d4 < 0;
}

function isSimple(loop: readonly Vector2[]): boolean {
    const n = loop.length;
    for (let i = 0; i < n; i++) {
        for (let j = i + 2; j < n; j++) {
            if (i === 0 && j === n - 1) continue;
            if (segmentsCross(loop[i], loop[(i + 1) % n], loop[j], loop[(j + 1) % n])) return false;
        }
    }
    return true;
}

/**
 * A counter-clockwise loop of segments, each moved outward by its own
 * distance, joined by miters (beveled past {@link MITER_LIMIT}).
 */
function offsetLoop(points: readonly Vector2[], dist: readonly number[]): Vector2[] {
    const n = points.length;
    const out: Vector2[] = [];
    for (let i = 0; i < n; i++) {
        const prev = (i + n - 1) % n;
        const a = points[prev], v = points[i], b = points[(i + 1) % n];
        const n1 = outward(a, v), n2 = outward(v, b);
        const d1 = dist[prev], d2 = dist[i];
        const p1 = v.clone().addScaledVector(n1, d1);
        const p2 = v.clone().addScaledVector(n2, d2);
        // Intersect the two offset lines: p1 + s·(v − a) and p2 + t·(b − v).
        const u = v.clone().sub(a), w = b.clone().sub(v);
        const den = u.x * w.y - u.y * w.x;
        const reach = MITER_LIMIT * Math.max(d1, d2);
        if (Math.abs(den) > UNIT_ZERO * u.length() * w.length()) {
            const r = p2.clone().sub(p1);
            const s = (r.x * w.y - r.y * w.x) / den;
            const x = p1.clone().addScaledVector(u, s);
            if (x.distanceTo(v) <= reach || reach === 0) { out.push(x); continue; }
        } else if (p1.distanceTo(p2) <= UNIT_ZERO) {
            out.push(p1);
            continue;
        }
        out.push(p1, p2);
    }
    return out;
}

/** Runs round one closed outline (counter-clockwise or not) into seams and a cut path. */
function seamsOfLoop(runs: RunInput[], folds: RunInput[], options: SeamOptions): PieceSeams {
    // Orient counter-clockwise: reverse every run and their order if not.
    const loop: Vector2[] = [];
    for (const r of runs) loop.push(...r.path.slice(0, -1));
    let ordered = runs;
    if (signedArea(loop) < 0) ordered = runs.slice().reverse().map((r) => ({ ...r, path: r.path.slice().reverse() }));
    const allowanceOf = (r: RunInput) => typeof options.allowance === 'number'
        ? options.allowance : options.allowance({ key: r.key, kind: r.kind, halfEdgeId: r.halfEdgeId });
    const finish = (r: RunInput): SeamRun => {
        const length = polylineLength(r.path);
        const intervals = r.intervals ?? Math.max(1, Math.round(length / options.markSpacing));
        return {
            key: r.key, kind: r.kind, halfEdgeId: r.halfEdgeId, path: r.path.map((p) => p.clone()),
            length, allowance: allowanceOf(r), marks: marksAlong(r.path, intervals),
        };
    };
    const out = ordered.map(finish);
    const points: Vector2[] = [];
    const dist: number[] = [];
    for (const r of out) {
        for (let i = 0; i < r.path.length - 1; i++) { points.push(r.path[i]); dist.push(r.allowance + options.kerf / 2); }
    }
    const cutPath = offsetLoop(points, dist);
    return { runs: [...out, ...folds.map(finish)], cutPath, cutPathSimple: isSimple(cutPath) };
}

/** The key of a model edge: the smaller of its two half-edge ids. */
function edgeKey(h: HalfEdge): string {
    const t = h.twin?.id;
    return `edge:${t !== undefined && t < h.id ? t : h.id}`;
}

/** The face's outer boundary half-edges, in order. */
function boundary(face: Face): HalfEdge[] {
    const out: HalfEdge[] = [];
    let h: HalfEdge | null = face.outerLoop;
    for (let k = 0; h && k < MAX_BOUNDARY_WALK_STEPS; k++) {
        out.push(h);
        h = h.next;
        if (h === face.outerLoop) break;
    }
    return out;
}

/** The index in `loop` of the point at `p` (within `eps`), or -1. */
function indexOf(loop: readonly Vector2[], p: Vector2, eps: number): number {
    let best = -1, bestD = eps;
    loop.forEach((q, i) => { const d = q.distanceTo(p); if (d <= bestD) { bestD = d; best = i; } });
    return best;
}

/**
 * The boundary runs of a strip-split face's outline: the outline divided
 * at its anchored corners, each stretch matched to the face's boundary
 * half-edge between those corners. `null` when a boundary edge's ends are
 * not both anchored (a face with more than its four rail corners).
 */
function splitBoundaryRuns(face: Face, outline: readonly Vector2[], anchors: ReadonlyMap<string, Vector2>): RunInput[] | null {
    const edges = boundary(face);
    if (edges.length < 2) return null;
    let extent = 0;
    for (const p of outline) extent = Math.max(extent, Math.abs(p.x), Math.abs(p.y));
    const eps = RESOLUTION_REL * Math.max(1, extent);
    // Each anchored corner's place on the outline.
    const at = new Map<string, number>();
    for (const [id, p] of anchors) {
        const i = indexOf(outline, p, eps);
        if (i >= 0) at.set(id, i);
    }
    const n = outline.length;
    const corners = [...new Set(at.values())].sort((x, y) => x - y);
    const runs: RunInput[] = [];
    for (let c = 0; c < corners.length; c++) {
        const i0 = corners[c], i1 = corners[(c + 1) % corners.length];
        const path: Vector2[] = [];
        for (let i = i0; ; i = (i + 1) % n) {
            path.push(outline[i]);
            if (i === i1 && path.length > 1) break;
            if (path.length > n + 1) return null;
        }
        const from = [...at].filter(([, i]) => i === i0).map(([id]) => id);
        const to = [...at].filter(([, i]) => i === i1).map(([id]) => id);
        const h = edges.find((e) => (from.includes(e.twin?.vertex.id ?? '') && to.includes(e.vertex.id))
            || (to.includes(e.twin?.vertex.id ?? '') && from.includes(e.vertex.id)));
        if (!h) return null;
        runs.push({ key: edgeKey(h), kind: 'edge', halfEdgeId: h.id, path });
    }
    // Every boundary edge must be one run.
    return runs.length === edges.length ? runs : null;
}

/**
 * Seams of a face split into strips (`splitToTolerance`). With
 * `cutFolds` false, one piece: its four boundary runs and its folds
 * (marked, not cut). With `cutFolds` true, one piece per strip, each with
 * its own cut path: its two rail sides (keyed by the rail edge and the
 * strip, `edge:<id>@<k>`), and its two rulings (a fold, or the face's end
 * edge). `null` when the outline cannot be matched to the face's edges.
 * @internal
 */
export function stripSplitSeams(face: Face, split: StripSplit, options: SeamOptions, cutFolds = false): PieceSeams[] | null {
    const runs = splitBoundaryRuns(face, split.loops[0], split.anchors);
    if (!runs) return null;
    const foldRuns = (k: number): RunInput => ({
        key: `fold:${face.id}:${k}`, kind: 'fold', halfEdgeId: null,
        path: [split.folds[k][0].clone(), split.folds[k][1].clone()],
    });
    if (!cutFolds) return [seamsOfLoop(runs, split.folds.map((_, k) => foldRuns(k)), options)];
    // The two runs that are rulings (the face's end edges) are those whose
    // ends are a strip outline's first two corners and last two.
    const n = split.strips;
    const firstRuling = split.stripOutlines[0];
    const lastStrip = split.stripOutlines[n - 1];
    const m = lastStrip.length / 2;
    const near = (p: Vector2, q: Vector2) => p.distanceTo(q) <= RESOLUTION_REL * Math.max(1, p.length());
    const endRun = (a: Vector2, b: Vector2) => runs.find((r) => (near(r.path[0], a) && near(r.path.at(-1)!, b)) || (near(r.path[0], b) && near(r.path.at(-1)!, a)));
    const startEdge = endRun(firstRuling[0], firstRuling[firstRuling.length - 1]);
    const endEdge = endRun(lastStrip[m - 1], lastStrip[m]);
    const railRuns = runs.filter((r) => r !== startEdge && r !== endEdge);
    if (!startEdge || !endEdge || railRuns.length !== 2) return null;
    // The b = 0 rail runs from the start corner; the other is b = 1.
    const [bottom, top] = near(railRuns[0].path[0], firstRuling[0]) || near(railRuns[0].path.at(-1)!, firstRuling[0])
        ? [railRuns[0], railRuns[1]] : [railRuns[1], railRuns[0]];
    const out: PieceSeams[] = [];
    split.stripOutlines.forEach((o, k) => {
        const half = o.length / 2;
        const p = o.slice(0, half), qRev = o.slice(half);
        const pieceRuns: RunInput[] = [
            { key: `${bottom.key}@${k}`, kind: 'edge', halfEdgeId: bottom.halfEdgeId, path: p },
            k === n - 1
                ? { ...endEdge, path: [p[half - 1], qRev[0]] }
                : { ...foldRuns(k), path: [p[half - 1], qRev[0]] },
            { key: `${top.key}@${k}`, kind: 'edge', halfEdgeId: top.halfEdgeId, path: qRev },
            k === 0
                ? { ...startEdge, path: [qRev[qRev.length - 1], p[0]] }
                : { ...foldRuns(k - 1), path: [qRev[qRev.length - 1], p[0]] },
        ];
        out.push(seamsOfLoop(pieceRuns, [], options));
    });
    return out;
}

/**
 * Seams of a patch cut into gores (`goreSplit`): per gore, its two long
 * sides (`gore:<face>:<k>`, shared with the neighboring gore, with the
 * same number of marks on both: the count is read from the mean of their
 * two flat lengths) and its two ends (`gore-end:<face>:<k>:0|1`, on the
 * face's own edges).
 * @internal
 */
export function goreSeams(faceId: string, gores: GoreSplit['gores'], options: SeamOptions): PieceSeams[] {
    const n = gores.length;
    // Side k is gore k's a0 and gore k−1's a1.
    const intervals: number[] = [];
    for (let k = 0; k <= n; k++) {
        const lens: number[] = [];
        if (k < n) lens.push(polylineLength(gores[k].sides.a0));
        if (k > 0) lens.push(polylineLength(gores[k - 1].sides.a1));
        const mean = lens.reduce((s, x) => s + x, 0) / lens.length;
        intervals.push(Math.max(1, Math.round(mean / options.markSpacing)));
    }
    return gores.map((g, k) => {
        const { a0, a1 } = g.sides;
        const runs: RunInput[] = [
            { key: `gore:${faceId}:${k}`, kind: 'gore-side', halfEdgeId: null, path: a0, intervals: intervals[k] },
            { key: `gore-end:${faceId}:${k}:1`, kind: 'gore-side', halfEdgeId: null, path: [a0[a0.length - 1], a1[a1.length - 1]] },
            { key: `gore:${faceId}:${k + 1}`, kind: 'gore-side', halfEdgeId: null, path: a1.slice().reverse(), intervals: intervals[k + 1] },
            { key: `gore-end:${faceId}:${k}:0`, kind: 'gore-side', halfEdgeId: null, path: [a1[0], a0[0]] },
        ];
        return seamsOfLoop(runs, [], options);
    });
}
