/**
 * ADR-308 — a glued seam that folds. By default `unfold` cuts every glued
 * seam: its two sides may differ in flat length by up to about the gap.
 * With `NetOptions.foldGlued`, a run of glued edges between two faces (a
 * chain of edges, consecutive round the placed face, whose other side is
 * all one face) may be one fold of a net instead, where the run lays flat
 * the same way on both sides: the two flat runs match, after a rigid
 * motion, within `foldGlued.within`. A straight crease between two pieces
 * always does; a curved one does where the surfaces either side bend
 * alike. Each side keeps its own run; the paper bends along a curve each
 * side's surface holds within the seam's gap.
 * @internal
 */
import type { Face, HalfEdge } from '../half-edge/HalfEdgeMesh';
import { edgeGlueGap } from '../half-edge/GluedSeam';
import { MAX_BOUNDARY_WALK_STEPS } from '../half-edge/FaceBounds';
import { Vector2 } from '../math/linear';
import { congruent, pointAt, runLength } from './FlatPageGeometry';
import * as libm from '../math/fdlibm';

/**
 * How glued seams may fold: `within`, the largest distance (model units)
 * between a run's two flat images once one is moved onto the other;
 * `shortest`, the shortest run that may hold two pieces together (none
 * by default).
 * @internal
 */
export interface FoldGlued {
    within: number;
    shortest?: number;
}

/**
 * A run of glued edges from a placed face to one face still to place, as a hinge.
 * @internal
 */
export interface GluedRunHinge {
    /** The run's half-edges on the placed face, in its loop order. */
    edgeIds: string[];
    to: string;
    fromPath: Vector2[];
    toPath: Vector2[];
    length: number;
}

/**
 * The glued runs from `face` to faces still to place whose two flat runs
 * match within `fold.within` (each pair of points at equal shares of
 * their lengths). `runOn` reads an edge's run on a face's piece.
 * @internal
 */
export function gluedRunHinges(
    face: Face,
    remaining: ReadonlySet<string>,
    fold: FoldGlued,
    runOn: (faceId: string, h: HalfEdge) => Vector2[] | null,
): GluedRunHinge[] {
    const out: GluedRunHinge[] = [];
    for (const start of [face.outerLoop, ...(face.innerLoops ?? [])]) {
        if (!start) continue;
        const loop: HalfEdge[] = [];
        let h: HalfEdge = start;
        do { loop.push(h); h = h.next!; } while (h && h !== start && loop.length <= MAX_BOUNDARY_WALK_STEPS);
        const other = (e: HalfEdge): string | null => {
            const f = edgeGlueGap(e) !== undefined ? e.twin?.face : null;
            return f && f !== face && remaining.has(f.id) ? f.id : null;
        };
        // Start the walk where a run begins, so no run wraps past the loop's start.
        const n = loop.length;
        let first = 0;
        while (first < n && other(loop[first]) !== null && other(loop[(first + n - 1) % n]) === other(loop[first])) first++;
        if (first === n) first = 0;
        for (let i = 0; i < n;) {
            const e = loop[(first + i) % n], to = other(e);
            if (to === null) { i++; continue; }
            const run: HalfEdge[] = [];
            while (i < n && other(loop[(first + i) % n]) === to) { run.push(loop[(first + i) % n]); i++; }
            const fromPath: Vector2[] = [], toPath: Vector2[] = [];
            let ok = true;
            for (const r of run) {
                const a = runOn(face.id, r), b = r.twin ? runOn(to, r.twin) : null;
                if (!a || !b) { ok = false; break; }
                fromPath.push(...(fromPath.length ? a.slice(1) : a));
                const back = b.slice().reverse();
                toPath.push(...(toPath.length ? back.slice(1) : back));
            }
            if (!ok) continue;
            const length = runLength(fromPath);
            if (!(length > 0) || length < (fold.shortest ?? 0)) continue;
            if (!congruent(fromPath, toPath, () => fold.within)) continue;
            out.push({ edgeIds: run.map((r) => r.id), to, fromPath, toPath, length });
        }
    }
    return out;
}

/** Points compared along a run when one side is moved onto the other. */
const RUN_SAMPLES = 32;

/**
 * The turn and shift (no reflection) that carry the run `to` onto the run
 * `from` best in least squares, point for point at equal shares of their
 * lengths: a glued run's two sides differ a little in length, so neither
 * end pins it.
 * @internal
 */
export function runOntoRun(from: readonly Vector2[], to: readonly Vector2[]): (p: Vector2) => Vector2 {
    const a: Vector2[] = [], b: Vector2[] = [];
    for (let k = 0; k <= RUN_SAMPLES; k++) { a.push(pointAt(from, k / RUN_SAMPLES)); b.push(pointAt(to, k / RUN_SAMPLES)); }
    const n = a.length;
    let ax = 0, ay = 0, bx = 0, by = 0;
    for (let i = 0; i < n; i++) { ax += a[i].x / n; ay += a[i].y / n; bx += b[i].x / n; by += b[i].y / n; }
    let sxx = 0, sxy = 0;
    for (let i = 0; i < n; i++) {
        const px = b[i].x - bx, py = b[i].y - by, qx = a[i].x - ax, qy = a[i].y - ay;
        sxx += px * qx + py * qy; sxy += px * qy - py * qx;
    }
    const th = libm.atan2(sxy, sxx), c = libm.cos(th), s = libm.sin(th);
    return (p: Vector2) => {
        const x = p.x - bx, y = p.y - by;
        return new Vector2(ax + c * x - s * y, ay + s * x + c * y);
    };
}
