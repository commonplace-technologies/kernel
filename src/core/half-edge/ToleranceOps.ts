/**
 * ADR-126 — the operations on imported tolerances, off the first-paint
 * path: `EntityTolerance.loadToleranceOps` loads this module and calls
 * it from there (the contract is in `EntityTolerance.ts`).
 *
 * Here so far: the readers and writers of a tolerance, and scaling by a
 * transform (D7). No first-paint module may import this one statically:
 * a function a lazy chunk imports from a first-paint module is bundled
 * into first paint, so the readers live here, where the validator rules,
 * the importers and the Boolean (all lazy) import them.
 * @internal
 */
import { Line3, Vector3, type Matrix4 } from '../math/linear';
import { closestPointOnLine } from '../math/PinnedThreeMath';
import { tessellateHalfEdge } from './EdgeTessellation';
import type { HalfEdge, HalfEdgeMesh, Vertex } from './HalfEdgeMesh';
import { usable } from './EntityTolerance';
import { RingLap } from './VertexRingWalk';
import { LINEAR_MAP_REL } from '../math/tolerances/scene';
import { isEffectivelyPlanar } from './RuledSurface';
import { hasRails } from './FaceSurface';
import { developedArcImplOrNull } from './DevelopedArcCore';

/**
 * A bound on the factor by which the linear part `L` of `m` stretches a
 * length: the square root of the largest row sum of `|LᵀL|`, which bounds
 * its largest eigenvalue (Gershgorin). Exact for a rigid motion (1), a
 * uniform scale by `s` (`s`) and a stretch along a world axis; above the
 * true stretch otherwise, never below it, so a scaled tube still covers.
 * @internal
 */
export function largestStretch(m: Matrix4): number {
    const e = m.elements;
    const dot = (i: number, j: number) => Math.abs(e[i] * e[j] + e[i + 1] * e[j + 1] + e[i + 2] * e[j + 2]);
    return Math.sqrt(Math.max(
        dot(0, 0) + dot(0, 4) + dot(0, 8),
        dot(4, 0) + dot(4, 4) + dot(4, 8),
        dot(8, 0) + dot(8, 4) + dot(8, 8),
    ));
}

/**
 * ADR-126 D7: the tolerances a transform `m` gives the entities it moves.
 * A rigid motion (within {@link LINEAR_MAP_REL}) leaves them bit for bit;
 * otherwise each is multiplied by {@link largestStretch}, so the tube
 * still covers every face it covered. An edge takes it when both its ends
 * are in `moved` (as its curve does, `CarryTransform.ts`), a vertex when
 * it is; `moved` omitted means every entity of the mesh.
 * @internal
 */
export function scaleTolerances(mesh: HalfEdgeMesh, m: Matrix4, moved?: ReadonlySet<string>): void {
    const k = largestStretch(m);
    if (Math.abs(k - 1) <= LINEAR_MAP_REL) return;
    const takes = (id: string) => !moved || moved.has(id);
    for (const h of mesh.halfEdges.values()) if (h.tol && takes(h.vertex.id) && takes(h.twin!.vertex.id)) h.tol *= k;
    for (const v of mesh.vertices.values()) if (v.tol && takes(v.id)) v.tol *= k;
}

// ─── Reading and writing a tolerance (D2) ─────────────────────────────

/**
 * The largest edge tolerance at a vertex, 0 where every edge is exact.
 * Walks the stored ring to its end, and stops where it circles without
 * coming back (`RingLap`), so a ring that does not close (the
 * validator's business) cannot hang a read.
 * @internal
 */
export function largestEdgeTolerance(v: Vertex): number {
    const start = v.halfEdge;
    let tol = 0;
    if (!start) return tol;
    const lap = new RingLap(start);
    let h: HalfEdge | null = start;
    while (h) {
        if (h.tol !== undefined && h.tol > tol) tol = h.tol;
        h = h.rotationNext;
        if (h === start || (h && lap.circled(h))) break;
    }
    return tol;
}

/**
 * This edge's tolerance; 0 when it is exact.
 * @internal
 */
export function edgeTolerance(h: HalfEdge): number {
    return h.tol ?? 0;
}

/**
 * This vertex's tolerance: its own where it stores one, else the largest
 * of its edges'; 0 when it and they are exact.
 * @internal
 */
export function vertexTolerance(v: Vertex): number {
    return Math.max(v.tol ?? 0, largestEdgeTolerance(v));
}

/**
 * How far a boundary vertex may stand off its face beyond the face's own
 * band (ADR-126 D8): its tolerance, or the full width of the tube its seam
 * partner on the other solid lent it (`lendSeamTubes`), whichever is wider.
 * Validator rule 21(b) reads a trimmed-rail face's vertices so, as rule
 * 27(b) reads a trimmed-patch face's.
 * @internal
 */
export function seamVertexTolerance(v: Vertex, lentVertexTubes?: ReadonlyMap<Vertex, number>): number {
    return Math.max(vertexTolerance(v), 2 * (lentVertexTubes?.get(v) ?? 0));
}

/**
 * Whether any edge or vertex of the mesh carries a tolerance.
 * @internal
 */
export function meshHasTolerance(mesh: HalfEdgeMesh): boolean {
    for (const h of mesh.halfEdges.values()) if (h.tol !== undefined) return true;
    for (const v of mesh.vertices.values()) if (v.tol !== undefined) return true;
    return false;
}

/**
 * The largest tolerance of any edge or vertex of `meshes`; 0 when all are
 * exact. ADR-126 D7: the BSP fallback welds at it.
 * @internal
 */
export function largestTolerance(meshes: readonly HalfEdgeMesh[]): number {
    let tol = 0;
    for (const m of meshes) {
        for (const h of m.halfEdges.values()) if (h.tol !== undefined && h.tol > tol) tol = h.tol;
        for (const v of m.vertices.values()) if (v.tol !== undefined && v.tol > tol) tol = v.tol;
    }
    return tol;
}

/**
 * Set an edge's tolerance on both of its halves, or clear it with
 * `undefined` (or anything that is not a finite number above zero).
 * @internal
 */
export function setEdgeTolerance(h: HalfEdge, tol: number | undefined): void {
    const value = usable(tol) ? tol : undefined;
    if (h.tol !== value) h.tol = value;
    if (h.twin && h.twin.tol !== value) h.twin.tol = value;
}

/**
 * Set a vertex's own tolerance. A value its edges already cover is not
 * stored (D2: "stored only where a corner gap exceeds its edges'").
 * @internal
 */
export function setVertexTolerance(v: Vertex, tol: number | undefined): void {
    const value = usable(tol) && tol > largestEdgeTolerance(v) ? tol : undefined;
    if (v.tol !== value) v.tol = value;
}

/**
 * ADR-126 D3: whether the face of `h` may border a tolerant edge. A flat
 * face and a `trimmed-patch` face may (the only kinds an import makes,
 * each with an on-surface test that takes a band); so may a wall an
 * Offset (push) built from the edge's own 3D curve, the edge one of its
 * rails (D7: it lies on the curve exactly, and the tube is still the
 * other face's), and what a cut leaves of that wall (a `trimmed-rail`
 * face, its rails by value) where the edge still runs along a rail. Any
 * other authored curved face may not: an operation that puts one beside
 * a tolerant edge tightens it first (D5), and until that is built, leaves
 * the edge exact, as before ADR-126 (its trims keep their own tolerance,
 * ADR-041(b)). A half-edge with no face may.
 * @internal
 */
export function mayBorderTolerantEdge(mesh: HalfEdgeMesh, h: HalfEdge): boolean {
    const face = h.face;
    if (!face) return true;
    const s = face.surface;
    if (s.kind === 'planar' || s.kind === 'trimmed-patch') return true;
    if (hasRails(s) && (s.railA === h || s.railB === h || s.railA === h.twin || s.railB === h.twin)) return true;
    if (s.kind === 'trimmed-rail') return developedArcImplOrNull()?.liesOnTrimmedRail(face, h) ?? false;
    return isEffectivelyPlanar(mesh, face);
}

/**
 * ADR-126 D6 — how far apart two halves' curves run, as the largest
 * distance from a point on either one's polyline (chord `chord`) to the
 * other's: what a seam that keeps one curve must grow by to cover the
 * other's tube. `a` and `b` are opposite halves of one seam, each in its
 * own mesh (`ma`, `mb`).
 * @internal
 */
export function seamGap(ma: HalfEdgeMesh, a: HalfEdge, mb: HalfEdgeMesh, b: HalfEdge, chord: number): number {
    const pa = tessellateHalfEdge(a, chord, ma);
    const pb = tessellateHalfEdge(b, chord, mb);
    return Math.max(polylineReach(pa, pb), polylineReach(pb, pa));
}

/** The largest distance from a point of `from` to the polyline `to`. */
function polylineReach(from: readonly Vector3[], to: readonly Vector3[]): number {
    const seg = new Line3();
    const q = new Vector3();
    let worst = 0;
    for (const p of from) {
        let best = Infinity;
        for (let i = 0; i + 1 < to.length && best > 0; i++) {
            closestPointOnLine(seg.set(to[i], to[i + 1]), p, true, q);
            best = Math.min(best, q.distanceTo(p));
        }
        if (to.length === 1) best = to[0].distanceTo(p);
        if (best > worst) worst = best;
    }
    return worst;
}
