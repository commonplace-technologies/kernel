/**
 * A cut split where it touches a corner of either face it was solved
 * from (`SolidImprint.ts`, step 2).
 *
 * A curve two faces share that touches a loop of one of them at a corner
 * without leaving the face stays one stretch through that corner: the
 * clip cuts only where the curve leaves a face. A box edge tangent to a
 * cylinder's wall is such a corner. Each side face of the box meets the
 * wall in an ellipse through the tangent point, and each ellipse touches
 * the other there: the cut through the point, laid on the wall, makes no
 * vertex there, while the box's loops (and the overlap of its wall piece,
 * a figure of eight pinched at that point) end their edges at it. The
 * wall was then cut twice along the same arcs, and its two lobes met at
 * two vertices one place (verb fuzz, 2026-11-30: a box ∩ cylinder united
 * with the cylinder, refused `imprint:unpartnered`).
 *
 * Split at the corner, each stretch ends where the faces' own edges end.
 * Exact (R1): the stretches are slices of the curve itself; the split
 * point is the corner's own position, within `tol` of the curve.
 * @internal
 */
import { Box3, type Vector3 } from '../math/linear';
import type { Face, HalfEdge, HalfEdgeMesh, Vertex } from './HalfEdgeMesh';
import { loopsOf, sliceImprintCurve, type ImprintCurve } from './Imprint';
import { imprintCurvePoint } from './ImprintCurvePoint';
import { sampleHalfEdgeUniform } from './EdgeTessellation';
import { edgeTube, vertexBand } from './TouchBand';

/** Samples along a stretch searched for the corner's nearest point. */
const SAMPLES = 64;
/** Rounds of golden-section refinement of that point. */
const REFINE_ROUNDS = 48;

/** The `t` in `[lo, hi]` minimizing `f`, by golden section. */
function argMin(f: (t: number) => number, lo: number, hi: number): number {
    const g = (Math.sqrt(5) - 1) / 2;
    let a = lo, b = hi;
    let c = b - g * (b - a), d = a + g * (b - a);
    let fc = f(c), fd = f(d);
    for (let i = 0; i < REFINE_ROUNDS; i++) {
        if (fc < fd) { b = d; d = c; fd = fc; c = b - g * (b - a); fc = f(c); } else { a = c; c = d; fc = fd; d = a + g * (b - a); fd = f(d); }
    }
    return (a + b) / 2;
}

/** The corners of `face`'s loops, each with the two loop edges that meet there. */
function cornersOf(mesh: HalfEdgeMesh, face: Face): Array<{ v: Vertex; edges: [HalfEdge, HalfEdge] }> {
    const out: Array<{ v: Vertex; edges: [HalfEdge, HalfEdge] }> = [];
    for (const loop of loopsOf(mesh, face)) {
        const es = loop.edges;
        es.forEach((h, i) => out.push({ v: h.vertex, edges: [h, es[(i + 1) % es.length]] }));
    }
    return out;
}

/** Does loop edge `h` lie along the curve (its interior samples within `band` plus the edge's own tube)? */
function alongCurve(mesh: HalfEdgeMesh, h: HalfEdge, paramAt: (p: Vector3, band: number) => number | null, band: number): boolean {
    return sampleHalfEdgeUniform(h, ALONG_SAMPLES, mesh).slice(1, -1).every((p) => paramAt(p, band + edgeTube(h)) !== null);
}

/** Samples of a loop edge read against the curve ({@link alongCurve}). */
const ALONG_SAMPLES = 5;

/**
 * `ic` split at every corner of `on`'s faces lying on it (within `tol`,
 * the curve's tube and the corner's own band), more than `tol` from either end, where a loop edge at that corner runs along it: the
 * stretches between, in order. `[ic]` when it
 * passes through none (or cannot be evaluated).
 * @internal
 */
export function splitAtTouchedCorners(
    mesh: HalfEdgeMesh, ic: ImprintCurve, on: ReadonlyArray<{ mesh: HalfEdgeMesh; face: Face }>, tol: number,
): ImprintCurve[] {
    if (ic.start.distanceTo(ic.end) <= tol) return [ic]; // closed: its own seam is where it starts
    const at = imprintCurvePoint(ic, mesh);
    if (!at) return [ic];
    const samples: Vector3[] = [];
    for (let i = 0; i <= SAMPLES; i++) samples.push(at(i / SAMPLES));
    const box = new Box3().setFromPoints(samples);
    const reach = tol + (ic.tube ?? 0);
    // The parameter of the curve's nearest point to `p`, when that point is within `band` of it.
    const paramAt = (p: Vector3, band: number): number | null => {
        if (box.distanceToPoint(p) > band) return null;
        let k = 0;
        for (let i = 1; i <= SAMPLES; i++) if (samples[i].distanceToSquared(p) < samples[k].distanceToSquared(p)) k = i;
        const t = argMin((s) => at(s).distanceToSquared(p), Math.max(0, (k - 1) / SAMPLES), Math.min(1, (k + 1) / SAMPLES));
        return at(t).distanceTo(p) <= band ? t : null;
    };
    const cuts: Array<{ t: number; p: Vector3 }> = [];
    for (const o of on) {
        for (const { v, edges } of cornersOf(o.mesh, o.face)) {
            const p = v.position;
            if (p.distanceTo(ic.start) <= tol || p.distanceTo(ic.end) <= tol) continue;
            // On the curve within the sum of both tolerances (ADR-309 D2),
            // as the seam cut reads it (`TouchBand.clearOfEnds`).
            const t = paramAt(p, reach + vertexBand(v));
            if (t === null || cuts.some((c) => c.p.distanceTo(p) <= tol)) continue;
            // Only where the face's own loop runs along the curve from the
            // corner: there its edges end, and the cut must end with them.
            // A curve that only grazes a corner is cut there by nothing.
            if (!edges.some((h) => alongCurve(o.mesh, h, paramAt, reach))) continue;
            cuts.push({ t, p });
        }
    }
    if (cuts.length === 0) return [ic];
    cuts.sort((x, y) => x.t - y.t);
    const out: ImprintCurve[] = [];
    let t0 = 0, p0 = ic.start;
    for (const c of [...cuts, { t: 1, p: ic.end }]) {
        const piece = sliceImprintCurve(ic, t0, c.t, p0, c.p, mesh);
        if (!piece) return [ic];
        out.push(ic.tube === undefined ? piece : { ...piece, tube: ic.tube });
        t0 = c.t;
        p0 = c.p;
    }
    return out;
}
