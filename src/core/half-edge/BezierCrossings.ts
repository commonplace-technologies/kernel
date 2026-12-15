/**
 * ADR-108 K7 — a Bézier drawn across edges is imprinted with its
 * crossings, as a line (`makeFaceEdgeWithCrossings`) and an arc
 * (`makeArcEdgeWithCrossings`) are.
 *
 * {@link makeBezierEdgeWithCrossings} takes a Bézier of any kind (cubic,
 * rational cubic, general degree, rational general degree) between two
 * vertices and:
 *
 * 1. splits every edge it crosses at the true crossing (K1: the cutter
 *    reads the curve itself, `splitEdgesByCutter` with a `curve` cutter;
 *    a crossed Bézier edge is split on its own curve, `splitEdge`);
 * 2. cuts the curve at those crossings into pieces of the same kind
 *    (de Casteljau, in homogeneous form for the rational kinds, so each
 *    piece is the same curve, not a re-fit), each ending exactly on its
 *    vertex;
 * 3. lays each piece through the kernel's Bézier maker
 *    (`HalfEdgeMesh.makeFreeformEdge`): a piece lying in a flat face both
 *    its ends are in splits it, any other piece is a wire. A piece lying
 *    on a curved rail-pair face both its ends are in cuts it through the
 *    general imprint (`Imprint.ts`), into `trimmed-rail` pieces. A piece that runs
 *    along an existing edge is that edge; one beside an existing edge of
 *    another shape (a curve crossing a straight edge twice) is a second
 *    edge between the same two vertices.
 *
 * So a Bézier across a flat face divides it at every pass, and its pieces
 * outside the face, or out of its plane, are wires. Still refused (thrown
 * by the maker): a piece lying on a face of a grid kind (tangent
 * developable, bicubic patch, NURBS), which the imprint cannot cut.
 *
 * Lazy: it reads the K1 solver and the curved-edge split
 * (`CurvedEdgeOps`), which are off first paint. Until they have loaded,
 * the Bézier's crossings with other Béziers are not found (K1 answers
 * `evaluator-not-loaded`); {@link loadBezierCrossings} waits for both.
 * @internal
 */
import type { HalfEdge, HalfEdgeMesh, Vertex } from './HalfEdgeMesh';
import type { Vector3 } from '../math/linear';
import { splitBezierKindAt, parametricCurveOf, nearestOnHalfEdgeCurve } from './CurvedEdgeOps';
import type { BezierKindCurve } from './CurvedEdgeGeometry';
import { activeWeldTolerance } from './Cutter';
import { TOLERANCES } from '../math/KernelTolerances';
import { nearestPointOnArc } from '../math/ArcMath';
import { nearestPointOnEllipse } from '../math/EllipseMath';
import { memoizeImport } from '../memoizeImport';
import { loadDevelopedArcEvaluator } from './DevelopedArcCore';
import { loadCurveIntersectionSolver } from '../math/CurveIntersection';
import { imprint } from './Imprint';
import { splitEdgesByCutter } from './MeshEdgeSplit';

/**
 * Wait for what {@link makeBezierEdgeWithCrossings} reads: the K1 solver
 * and the curved-edge operations.
 * @internal
 */
export const loadBezierCrossings = memoizeImport(async () => {
    await Promise.all([loadDevelopedArcEvaluator(), loadCurveIntersectionSolver()]);
    return true;
});

/** A crossing within this curve parameter of an end is that end. */
const END_T = TOLERANCES.curveSplitParamInset;

/** The same curve, running the other way. */
function reversed(c: BezierKindCurve): BezierKindCurve {
    const controls = c.controls.map((p) => p.clone()).reverse();
    switch (c.type) {
        case 'bezier-cubic':
            return { type: 'bezier-cubic', controls: controls as [Vector3, Vector3, Vector3, Vector3] };
        case 'rational-bezier-cubic':
            return {
                type: 'rational-bezier-cubic',
                controls: controls as unknown as typeof c.controls,
                weights: [...c.weights].reverse() as unknown as typeof c.weights,
            };
        case 'bezier-general':
            return { type: 'bezier-general', controls };
        case 'rational-bezier-general':
            return { type: 'rational-bezier-general', controls, weights: [...c.weights].reverse() };
    }
}

/** Distance from `p` to the edge of `h`, on its own curve. */
function distanceToEdge(mesh: HalfEdgeMesh, h: HalfEdge, p: Vector3): number {
    const c = h.curve;
    if (c.type === 'line') {
        const a = h.twin!.vertex.position, b = h.vertex.position;
        const ab = b.clone().sub(a);
        const len = ab.lengthSq();
        const t = len > 0 ? Math.min(1, Math.max(0, p.clone().sub(a).dot(ab) / len)) : 0;
        return p.distanceTo(a.clone().addScaledVector(ab, t));
    }
    if (c.type === 'arc') return nearestPointOnArc(c, p).distance;
    if (c.type === 'ellipse') return nearestPointOnEllipse(c, p).distance;
    return nearestOnHalfEdgeCurve(h, p, mesh)?.distance ?? Infinity;
}

/** The kernel maker for `c`'s kind, laying it beside any edge already between `a` and `b`. */
function make(mesh: HalfEdgeMesh, a: Vertex, b: Vertex, c: BezierKindCurve): HalfEdge {
    switch (c.type) {
        case 'bezier-cubic': return mesh.makeBezierEdge(a, b, c, false, true);
        case 'rational-bezier-cubic': return mesh.makeRationalBezierEdge(a, b, c, false, true);
        case 'bezier-general': return mesh.makeBezierGeneralEdge(a, b, c, false, true);
        case 'rational-bezier-general': return mesh.makeRationalBezierGeneralEdge(a, b, c, false, true);
    }
}

/**
 * The phrase of the maker's refusal for a curve lying on a curved face
 * (`HalfEdgeMesh.makeFreeformEdge`). The maker is eager and has no cut
 * for a curved face; the general imprint does.
 */
const ON_CURVED_FACE = 'lies on a curved face';

/**
 * Lay one piece: through the kernel maker, or, when it lies on a curved
 * face both its ends are in, through the general imprint (`imprint`): a
 * rail-pair face is cut along it into `trimmed-rail` pieces. A face kind
 * the imprint cannot cut (the grid kinds) keeps the maker's refusal.
 */
function lay(mesh: HalfEdgeMesh, a: Vertex, b: Vertex, c: BezierKindCurve): HalfEdge {
    try {
        return make(mesh, a, b, c);
    } catch (e) {
        if (!(e instanceof Error) || !e.message.includes(ON_CURVED_FACE)) throw e;
        for (const face of mesh.facesContainingBoth(a, b)) {
            const r = imprint(mesh, [{ curve: c, start: a.position.clone(), end: b.position.clone() }], [face]);
            const he = r.edges.length > 0 ? mesh.findHalfEdge(a, b) : null;
            if (he) return he;
        }
        throw e;
    }
}

/**
 * Draw `curve` from `v1` to `v2`, split at every edge it crosses (see the
 * module header). Returns the half-edges from `v1` to `v2`, in order along
 * the curve, one per piece. Throws what the Bézier maker throws (a piece
 * lying on a grid-kind face), with the edges it crossed already split; run it
 * inside a command, which puts the mesh back.
 * @internal
 */
export function makeBezierEdgeWithCrossings(
    mesh: HalfEdgeMesh,
    v1: Vertex,
    v2: Vertex,
    curve: BezierKindCurve,
): HalfEdge[] {
    if (v1 === v2) return [];
    const tol = activeWeldTolerance();
    const first = curve.controls[0];
    const c = first.distanceTo(v2.position) < first.distanceTo(v1.position) ? reversed(curve) : curve;

    const hits = splitEdgesByCutter(mesh, { type: 'curve', curve: c, start: v1.position, end: v2.position }, { tol });
    const chain: Array<{ vertex: Vertex; t: number }> = [{ vertex: v1, t: 0 }];
    for (const h of hits) {
        if (h.vertex === v1 || h.vertex === v2) continue;
        if (h.tCutter < END_T || h.tCutter > 1 - END_T) continue;
        if (chain[chain.length - 1].vertex === h.vertex) continue;
        chain.push({ vertex: h.vertex, t: h.tCutter });
    }
    chain.push({ vertex: v2, t: 1 });

    // Pieces: cut what is left of the curve at each crossing in turn. The
    // remainder `[t₀, 1]` is the curve reparametrized linearly, so the next
    // crossing is at `(t − t₀) / (1 − t₀)` on it.
    const pieces: BezierKindCurve[] = [];
    let rest = c;
    let t0 = 0;
    for (let i = 1; i + 1 < chain.length; i++) {
        const { vertex, t } = chain[i];
        const [left, right] = splitBezierKindAt(rest, (t - t0) / (1 - t0), vertex.position) as [BezierKindCurve, BezierKindCurve];
        pieces.push(left);
        rest = right;
        t0 = t;
    }
    pieces.push(rest);

    const out: HalfEdge[] = [];
    for (let i = 0; i < pieces.length; i++) {
        const a = chain[i].vertex, b = chain[i + 1].vertex;
        const piece = pieces[i];
        // A piece along an edge already there (K1's overlap) is that edge.
        const existing = mesh.findHalfEdge(a, b);
        const at = parametricCurveOf(piece, mesh);
        if (existing && at && [0.25, 0.5, 0.75].every((s) => distanceToEdge(mesh, existing, at(s)) <= 8 * tol)) {
            out.push(existing);
            continue;
        }
        out.push(lay(mesh, a, b, piece));
    }
    return out;
}
