/**
 * ADR-100 amendment — a twisted `ruled-chain` face drawn by the
 * tessellation core: an n-sided ruled face whose two rails are chains of
 * straight edges, ruled between points of equal normalized arc length.
 *
 * The rim sampler publishes the face's columns on its rails first
 * ({@link publishChainRims}): every breakpoint of either chain, and as
 * many more as the rule asks for, each put on both rails at its `u`, so
 * the faces across each rail edge read the same points. An edge some
 * other face has already fixed (a strip's rail, a published rim) keeps
 * its points, and their `u` are put on the other rail too. Where the face
 * twists, its rows (`v` values) are put on its two end rulings as well.
 *
 * The face is then cut along the rulings at every `u` both rails carry
 * ({@link sampleRuledChainFace}), and each column at the rows. A cell
 * whose rail carries a point the other does not (a point a grid face
 * across put there) is triangulated by ear clipping (`earcut`) over its
 * outline in `(u, v)`; every other cell is the grid's own two triangles
 * per row. Each triangle keeps its own plane's normal: the rails turn at
 * every breakpoint.
 * @internal
 */
import { earcut } from '../math/earcut';
import { Vector3 } from '../math/linear';
import type { Face, HalfEdge, HalfEdgeMesh } from './HalfEdgeMesh';
import { chainPoint, ruledChainRails, sampleRuledChain, type RuledChainRails } from './RuledChain';
import { TOLERANCES } from '../math/KernelTolerances';
import { OWN_PLANES, SampledFaceBuilder, type SampledFace } from './SampledFace';
import { pointOnRuling, resolveRuledStripOrientation } from './RimSamplerFrames';

/** Two `u` closer than this are one column. */
const SAME_U = TOLERANCES.ruledChainBreakpoint;

/** A twisted chain face's rails as half-edges, each run in the direction of `u`. */
interface ChainEdges {
    rails: RuledChainRails;
    /** Rail A's edges from `A(0)` to `A(1)`. */
    a: HalfEdge[];
    /** Rail B's edges from `B(0)` to `B(1)`. */
    b: HalfEdge[];
    /** The ruling at `u = 0` (from `A(0)` to `B(0)`) and at `u = 1` (from `B(1)` to `A(1)`). */
    rulingA: HalfEdge;
    rulingB: HalfEdge;
}

/** The rail edges of a `ruled-chain` face, or `null` when its descriptor is stale. */
function chainEdges(mesh: HalfEdgeMesh, face: Face): ChainEdges | null {
    const s = face.surface;
    if (s.kind !== 'ruled-chain' || face.innerLoops.length > 0) return null;
    const rails = ruledChainRails(mesh, face, s);
    if (!rails) return null;
    const loop = mesh.getFaceEdges(face, 'outer');
    const n = loop.length;
    const i = loop.indexOf(s.rulingA);
    const j = loop.indexOf(s.rulingB);
    if (i < 0 || j < 0) return null;
    // As `RuledChain.railsOf` reads them: chain B runs on from rulingA,
    // chain A runs back from rulingB.
    const b: HalfEdge[] = [];
    for (let k = (i + 1) % n; k !== j; k = (k + 1) % n) b.push(loop[k]);
    const a: HalfEdge[] = [];
    for (let k = (j + 1) % n; k !== i; k = (k + 1) % n) a.push(loop[k]);
    a.reverse();
    if (a.length !== rails.a.length - 1 || b.length !== rails.b.length - 1) return null;
    return { rails, a, b, rulingA: s.rulingA, rulingB: s.rulingB };
}

/** `points` run from `from` (the nearer end first). */
function runFrom(points: readonly Vector3[], from: Vector3): Vector3[] {
    const first = points[0], last = points[points.length - 1];
    return first.distanceToSquared(from) <= last.distanceToSquared(from) ? points.slice() : points.slice().reverse();
}

/** The `u` of `p` on the chain segment from breakpoint `k` to `k + 1`. */
function uOnSegment(points: readonly Vector3[], t: readonly number[], k: number, p: Vector3): number {
    const d = new Vector3().subVectors(points[k + 1], points[k]);
    const L2 = d.lengthSq();
    const w = L2 > 0 ? Math.min(1, Math.max(0, new Vector3().subVectors(p, points[k]).dot(d) / L2)) : 0;
    return t[k] + w * (t[k + 1] - t[k]);
}

/** Sorted `u` values, those within {@link SAME_U} of one before merged into it. */
function mergedU(values: readonly number[]): number[] {
    const sorted = [...values].sort((x, y) => x - y);
    const out: number[] = [];
    for (const u of sorted) if (out.length === 0 || u - out[out.length - 1] > SAME_U) out.push(u);
    return out;
}

/**
 * What the rim sampler is asked for and told while it publishes a chain face.
 * @internal
 */
export interface ChainRimAccess {
    /** The edge's points as they stand (origin to destination). */
    polylineOf(he: HalfEdge): readonly Vector3[];
    /** Whether another face has settled the edge's points. */
    isFixed(he: HalfEdge): boolean;
    /** Put `points` (origin to destination) on the edge and its twin. */
    setRimPolyline(he: HalfEdge, points: Vector3[]): void;
    /** How many columns the face asks for (`0`: the face is not drawn as a chain). */
    columns(face: Face, rails: RuledChainRails): number;
    /** The face's rows at `columns` samples of its rails, as `RimSampler.rowsOf` plans a strip's. */
    rowLines(face: Face, a: readonly Vector3[], b: readonly Vector3[]): number[] | null;
}

/**
 * Publish a twisted `ruled-chain` face's columns on its rails and its
 * rows on its end rulings (see the module note). The face's rows, `v`
 * from `0` to `1` (`[0, 1]`: one row), or `null` when the face is not
 * drawn as a chain (a stale descriptor, or a rule that leaves it alone).
 * @internal
 */
export function publishChainRims(mesh: HalfEdgeMesh, face: Face, io: ChainRimAccess): readonly number[] | null {
    const e = chainEdges(mesh, face);
    if (!e) return null;
    const { rails } = e;
    const N = io.columns(face, rails);
    if (N < 2) return null;
    const u = [...sampleRuledChain(rails, N).u];
    // The points already fixed on either rail are columns too.
    const sides = [
        { edges: e.a, p: rails.a, t: rails.ta },
        { edges: e.b, p: rails.b, t: rails.tb },
    ];
    for (const { edges, p, t } of sides) {
        edges.forEach((he, k) => {
            if (!io.isFixed(he)) return;
            for (const q of io.polylineOf(he)) u.push(uOnSegment(p, t, k, q));
        });
    }
    const U = mergedU(u);
    for (const { edges, p, t } of sides) {
        edges.forEach((he, k) => {
            if (io.isFixed(he)) return;
            const base = io.polylineOf(he);
            if (base.length !== 2) return;
            const [start, end] = runFrom(base, p[k]);
            const inner = U.filter((x) => x > t[k] + SAME_U && x < t[k + 1] - SAME_U).map((x) => chainPoint(p, t, x));
            const run = [start, ...inner, end];
            io.setRimPolyline(he, run[0] === base[0] ? run : run.reverse());
        });
    }
    const a = U.map((x) => chainPoint(rails.a, rails.ta, x));
    const b = U.map((x) => chainPoint(rails.b, rails.tb, x));
    const lines = io.rowLines(face, a, b);
    const rows = lines && lines.length > 2 ? lines.map((j) => j / (U.length - 1)) : [0, 1];
    if (rows.length > 2) {
        // The rows on each end ruling not already settled.
        for (const [he, from, to] of [[e.rulingA, a[0], b[0]], [e.rulingB, a[a.length - 1], b[b.length - 1]]] as const) {
            if (io.isFixed(he) || he.curve.type !== 'line') continue;
            const base = io.polylineOf(he);
            if (base.length !== 2) continue;
            const [start, end] = runFrom(base, from);
            const run = [start, ...rows.slice(1, -1).map((v) => pointOnRuling(from, to, v)), end];
            io.setRimPolyline(he, run[0] === base[0] ? run : run.reverse());
        }
    }
    return rows;
}

/** One rail's points in the order of `u`, each with its `u`; `null` when they do not run forward. */
function railRun(
    edges: readonly HalfEdge[],
    p: readonly Vector3[],
    t: readonly number[],
    polylineOf: (he: HalfEdge) => readonly Vector3[],
): Array<{ u: number; p: Vector3 }> | null {
    const out: Array<{ u: number; p: Vector3 }> = [];
    for (let k = 0; k < edges.length; k++) {
        const run = runFrom(polylineOf(edges[k]), p[k]);
        for (let j = out.length === 0 ? 0 : 1; j < run.length; j++) {
            const u = j === 0 ? t[k] : j === run.length - 1 ? t[k + 1] : uOnSegment(p, t, k, run[j]);
            if (out.length > 0 && !(u > out[out.length - 1].u)) return null;
            out.push({ u, p: run[j] });
        }
    }
    return out;
}

/**
 * The points of an end ruling from `A` to `B`, each with its `v`, as the
 * faces across it read them; `null` when they do not run forward.
 */
function sideRun(points: readonly Vector3[], from: Vector3, to: Vector3): Array<{ v: number; p: Vector3 }> | null {
    const run = runFrom(points, from);
    const d = new Vector3().subVectors(to, from);
    const L2 = d.lengthSq();
    if (!(L2 > 0) || run.length < 2) return null;
    const out = run.map((p, k) => ({ v: k === 0 ? 0 : k === run.length - 1 ? 1 : new Vector3().subVectors(p, from).dot(d) / L2, p }));
    for (let k = 1; k < out.length; k++) if (!(out[k].v > out[k - 1].v)) return null;
    return out;
}

/**
 * A twisted `ruled-chain` face sampled off the rim points its sampler
 * published (see the module note); `null` when its rails or rows cannot
 * be read (the caller draws it flat over its boundary).
 * @internal
 */
export function sampleRuledChainFace(
    mesh: HalfEdgeMesh,
    face: Face,
    polylineOf: (he: HalfEdge) => readonly Vector3[],
    rows: readonly number[],
): SampledFace | null {
    const e = chainEdges(mesh, face);
    if (!e) return null;
    const A = railRun(e.a, e.rails.a, e.rails.ta, polylineOf);
    const B = railRun(e.b, e.rails.b, e.rails.tb, polylineOf);
    if (!A || !B) return null;
    // The columns: every `u` both rails carry, as indices into each.
    const cols: Array<[number, number]> = [];
    for (let i = 0, j = 0; i < A.length && j < B.length;) {
        const d = A[i].u - B[j].u;
        if (Math.abs(d) <= SAME_U) cols.push([i++, j++]);
        else if (d < 0) i++;
        else j++;
    }
    const n = cols.length;
    if (n < 2 || cols[0][0] !== 0 || cols[0][1] !== 0 || cols[n - 1][0] !== A.length - 1 || cols[n - 1][1] !== B.length - 1) return null;
    const aCol = cols.map(([i]) => A[i].p);
    const bCol = cols.map(([, j]) => B[j].p);
    // The loop runs rail B forward and rail A back, clockwise in
    // `(u, v)`: the cells, counter-clockwise there, are turned over.
    if (resolveRuledStripOrientation(aCol, bCol, n) === null) return null;
    const orientation = -1;

    const out = new SampledFaceBuilder();
    // Each column's points from rail A to rail B, indexed, with their `v`.
    const column = (c: number): Array<{ v: number; k: number }> => {
        const [i, j] = cols[c];
        const u = A[i].u;
        const a = A[i].p, b = B[j].p;
        const side = c === 0 || c === n - 1 ? sideRun(polylineOf(c === 0 ? e.rulingA : e.rulingB), a, b) : null;
        const chain = side ?? rows.map((v) => ({ v, p: v === 0 ? a : v === 1 ? b : pointOnRuling(a, b, v) }));
        return chain.map(({ v, p }) => ({ v, k: out.point(p, [u, v]) }));
    };
    let left = column(0);
    for (let c = 0; c + 1 < n; c++) {
        const right = column(c + 1);
        const [i0, j0] = cols[c];
        const [i1, j1] = cols[c + 1];
        if (i1 === i0 + 1 && j1 === j0 + 1) {
            zipColumns(out, left, right, orientation);
        } else {
            // A rail carries points between the columns the other does not.
            const ring: Array<{ k: number; u: number; v: number }> = [];
            const u0 = A[i0].u, u1 = A[i1].u;
            ring.push({ k: left[0].k, u: u0, v: 0 });
            for (let i = i0 + 1; i < i1; i++) ring.push({ k: out.point(A[i].p, [A[i].u, 0]), u: A[i].u, v: 0 });
            for (const q of right) ring.push({ k: q.k, u: u1, v: q.v });
            for (let j = j1 - 1; j > j0; j--) ring.push({ k: out.point(B[j].p, [B[j].u, 1]), u: B[j].u, v: 1 });
            for (let q = left.length - 1; q > 0; q--) ring.push({ k: left[q].k, u: u0, v: left[q].v });
            const flat: number[] = [];
            for (const q of ring) flat.push(q.u, q.v);
            const tris = earcut(flat);
            for (let t = 0; t + 2 < tris.length; t += 3) {
                const [p, q, r] = [ring[tris[t]], ring[tris[t + 1]], ring[tris[t + 2]]];
                // Counter-clockwise in `(u, v)`, the grid cells' handedness.
                const ccw = (q.u - p.u) * (r.v - p.v) - (q.v - p.v) * (r.u - p.u) > 0;
                if (ccw) out.triangle(p.k, q.k, r.k, orientation);
                else out.triangle(p.k, r.k, q.k, orientation);
            }
        }
        left = right;
    }
    return out.build(OWN_PLANES);
}

/**
 * Zip two neighboring columns up in `v`, as a twisted strip's cells are
 * (`FaceSamplers.sampleTwistedStripCells`): the same `v` on both gives
 * the grid's two triangles a cell, `(a₀, a₁, b₁)` and `(a₀, b₁, b₀)`.
 */
function zipColumns(
    out: SampledFaceBuilder,
    left: ReadonlyArray<{ v: number; k: number }>,
    right: ReadonlyArray<{ v: number; k: number }>,
    orientation: 1 | -1,
): void {
    let p = 0;
    let q = 0;
    while (p < left.length - 1 || q < right.length - 1) {
        const lv = p < left.length - 1 ? left[p + 1].v : Infinity;
        const rv = q < right.length - 1 ? right[q + 1].v : Infinity;
        if (lv === rv) {
            out.triangle(left[p].k, right[q].k, right[q + 1].k, orientation);
            out.triangle(left[p].k, right[q + 1].k, left[p + 1].k, orientation);
            p++;
            q++;
        } else if (rv < lv) {
            out.triangle(left[p].k, right[q].k, right[q + 1].k, orientation);
            q++;
        } else {
            out.triangle(left[p].k, right[q].k, left[p + 1].k, orientation);
            p++;
        }
    }
}
