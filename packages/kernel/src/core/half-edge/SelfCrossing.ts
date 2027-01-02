/**
 * ADR-108 Layer 4 — a result that crosses itself.
 *
 * Loft, Skin, the Developable Brush, Revolve and Sweep along path build their
 * result from the profiles and paths they are given, and nothing in those
 * builders asks whether the result runs through itself: a loft between
 * profiles whose corners pair up badly, a revolved wire whose turns cross
 * in the meridian plane, a sweep round a corner tighter than its profile,
 * a skin whose rulings cross. The mesh stays topologically valid, so the
 * validator passes it. This module finds those crossings and, where the
 * answer is honest, makes them topology.
 *
 * **Finding them.** {@link findSelfCrossings} takes the faces an
 * operation made:
 *
 * - **Two faces** (K3.2 `faceFaceCurves`): every pair whose bounds meet
 *   (`FaceBounds`, no face model for a pair far apart) is intersected
 *   exactly. Faces of two different CLOSED shells are skipped: two solids
 *   composite live (ADR-090, ADR-108 ruling 1(b)), they do not cross
 *   "themselves". A curve, contact or overlap is a crossing unless it lies
 *   on the boundary of BOTH faces (two faces sharing an edge meet along
 *   it; two faces sharing a corner meet there; two sheets already cut
 *   along a curve each hold a copy of it on their boundary).
 * - **One face** whose rails are curved (a skin or a brush stroke): its
 *   rulings cross when two of them meet inside both. The ruling lines
 *   `A(u) → B(u)` of two parameters meet where
 *   `T(u₁, u₂) = (A(u₂) − A(u₁)) · (d(u₁) × d(u₂))` is zero (they are
 *   coplanar) and the meeting point lies inside both segments. `T` is
 *   sampled on a grid of rulings; each sign change is bisected to the
 *   root and the meeting point solved in closed form (line × line).
 *
 * **Resolving them.** {@link resolveSelfCrossings}:
 *
 * - **Open faces** (a sheet: some loop half-edge of its shell has no face
 *   across): each crossing pair is cut along every curve where it crosses
 *   (K7 `imprint`), so each sheet keeps its own copy of the curve and the
 *   result's regions are separate faces, as two open sheets crossing are
 *   cut on commit (ADR-108 D8). A face cut is replaced by its pieces, and
 *   the pieces are tried again, until no pair crosses.
 * - **A closed shell crossing itself** is resolved as the solid its
 *   surface encloses (`SelfUnion.selfUnionShell`): its faces are cut where
 *   they cross, flat faces that overlap across an area or fold through
 *   themselves (a bow tie) are redrawn in their planes, and each piece is
 *   kept by the winding number either side of it. A shell the union
 *   refuses is reported, as before (a curved face that crosses itself,
 *   which cannot be cut against itself).
 * - **One face of an open sheet whose rulings cross** is first cut along
 *   a ruling between each pair that meet (`RulingCrossingSplit.ts`), so
 *   where it crosses itself is two faces crossing, cut as above; a face
 *   singular inside it (the rulings that meet run to one another: a
 *   pinch point, a fold, every ruling through one point) is reported, as
 *   a touch is.
 * - **A touch** (the faces meet only at a point) is reported (ADR-108 D4:
 *   the contact is returned, the result is kept).
 *
 * Nothing here refuses the operation (ADR-108 D9): the result is kept in
 * every case, and what was not resolved is named with a point on it.
 *
 * Lazy: loaded with the imprint on commit (`CommitImprintCore.ts`).
 * @internal
 */
import { Vector3 } from '../math/linear';
import type { Face, HalfEdge, HalfEdgeMesh } from './HalfEdgeMesh';
import { computeFaceBoundingSphere, type FaceBoundingSphere } from './FaceBounds';
import { faceFaceCurves, type FaceFaceIntersection } from '../math/FaceIntersection';
import { imprint, imprintCurveOfFaceCurve, type ImprintCurve } from './Imprint';
import { rulingSegment } from './MarchedRuling';
import { faceModel } from '../math/CurveSurfaceIntersection';
import { cachedFaceModel } from '../math/FaceModelCache';
import { sampleHalfEdgeUniform } from './EdgeTessellation';
import { activeWeldTolerance } from './Cutter';
import { TOLERANCES } from '../math/KernelTolerances';
import { hasRails } from './FaceSurface';
import { nearestPointOnArc } from '../math/ArcMath';
import { nearestPointOnEllipse } from '../math/EllipseMath';
import { pointOnFreeformEdgeInterior } from './CurvedEdgeOps';
import { selfUnionShell } from './SelfUnion';
import { cutRulingCrossings } from './RulingCrossingSplit';
import { traceSlack } from './TraceSlack';

// ─── Public types ────────────────────────────────────────────────────

/**
 * What kind of crossing it is.
 *
 * - `crossing`: two faces cross along a curve.
 * - `overlap`: two faces lie on one surface over an area.
 * - `touch`: two faces touch at a point (ADR-108 D4).
 * - `rulings`: two rulings of one face meet inside it.
 * @internal
 */
export type SelfCrossingKind = 'crossing' | 'overlap' | 'touch' | 'rulings';

/**
 * One place where a result crosses itself.
 * @internal
 */
export interface SelfCrossing {
    kind: SelfCrossingKind;
    /** The two faces (one, for `rulings`). */
    faceIds: string[];
    /** A point where it crosses (on a crossing curve, the curve's middle). */
    at: Vector3;
    /** The faces are in one closed shell (so it is reported, not cut). */
    closed: boolean;
}

/**
 * What {@link resolveSelfCrossings} did.
 * @internal
 */
export interface SelfCrossingResult {
    /** Every crossing found before anything was cut. */
    found: SelfCrossing[];
    /** Faces cut along a curve where an open result crosses itself. */
    cutFaces: number;
    /** The new edges (one half of each). */
    edges: HalfEdge[];
    /** Crossings left as they are: closed shells, touches, one-face rulings, a cut the imprint could not make. */
    reported: SelfCrossing[];
    /** The faces now standing where the given faces stood (pieces of cut faces included). */
    faces: Face[];
    /** Closed shells that crossed themselves, now the union of what they wound round (`SelfUnion.ts`). */
    resolvedShells: number;
}

// ─── Shells ──────────────────────────────────────────────────────────

/** Every loop half-edge of a face: the outer loop, then each inner loop. */
function loopEdges(mesh: HalfEdgeMesh, face: Face): HalfEdge[] {
    const out = mesh.getFaceHalfEdges(face, 'outer');
    for (let i = 0; i < face.innerLoops.length; i++) out.push(...mesh.getFaceHalfEdges(face, i));
    return out;
}

interface Shell { id: number; closed: boolean }

/** The shell of each face (faces joined across shared edges), and whether it is closed. */
function shells(mesh: HalfEdgeMesh): (f: Face) => Shell {
    const memo = new Map<Face, Shell>();
    let next = 0;
    return (start: Face): Shell => {
        const hit = memo.get(start);
        if (hit) return hit;
        const shell: Shell = { id: next++, closed: true };
        const stack = [start];
        memo.set(start, shell);
        while (stack.length > 0) {
            const f = stack.pop()!;
            for (const h of loopEdges(mesh, f)) {
                const other = h.twin?.face ?? null;
                if (!other) { shell.closed = false; continue; }
                if (!memo.has(other)) { memo.set(other, shell); stack.push(other); }
            }
        }
        return shell;
    };
}

// ─── Bounds and the plane test ───────────────────────────────────────

/**
 * A face read once for the broadphase: a box round it and, when its
 * corners bound it, a slab. A face with only straight edges that is flat
 * or a bilinear (ruled) quad lies in the convex hull of its corners, so its
 * corners box it, and the slab between its corners' least and greatest
 * offsets along its Newell normal holds it (a flat face's slab is its
 * plane). Any other face is boxed by its bounding sphere (`FaceBounds`,
 * which bounds curved edges and the kinds that bulge past them) or its
 * face model, and has no slab.
 */
interface Prepared {
    lo: Vector3;
    hi: Vector3;
    /** The corners, when they bound the face (`slab` is then set). */
    corners: Array<{ id: string; p: Vector3 }>;
    vertexIds: Set<string>;
    slab: { n: Vector3; min: number; max: number } | null;
}

function prepare(mesh: HalfEdgeMesh, f: Face): Prepared | null {
    const edges = loopEdges(mesh, f);
    const corners = edges.map((h) => ({ id: h.vertex.id, p: h.vertex.position }));
    if (corners.length === 0) return null;
    const vertexIds = new Set(corners.map((c) => c.id));
    const hull = edges.every((h) => h.curve.type === 'line')
        && (f.surface.kind === 'planar' || f.surface.kind === 'ruled');
    const lo = new Vector3(Infinity, Infinity, Infinity), hi = new Vector3(-Infinity, -Infinity, -Infinity);
    if (hull) {
        for (const { p } of corners) { lo.min(p); hi.max(p); }
    } else {
        const s: FaceBoundingSphere = { cx: 0, cy: 0, cz: 0, maxRsq: 0 };
        computeFaceBoundingSphere(f, mesh.getFaceVertices(f), s);
        const r = Math.sqrt(s.maxRsq);
        if (Number.isFinite(r) && Number.isFinite(s.cx + s.cy + s.cz)) {
            lo.set(s.cx - r, s.cy - r, s.cz - r);
            hi.set(s.cx + r, s.cy + r, s.cz + r);
        } else {
            const m = cachedFaceModel(f, { faces: mesh.faces }, faceModel);
            if (typeof m === 'string') return null;
            lo.set(...m.bounds.lo);
            hi.set(...m.bounds.hi);
        }
        return { lo, hi, corners: [], vertexIds, slab: null };
    }
    const n = new Vector3();
    for (let i = 0; i < corners.length; i++) {
        const p = corners[i].p, q = corners[(i + 1) % corners.length].p;
        n.x += (p.y - q.y) * (p.z + q.z);
        n.y += (p.z - q.z) * (p.x + q.x);
        n.z += (p.x - q.x) * (p.y + q.y);
    }
    if (n.lengthSq() === 0) return { lo, hi, corners, vertexIds, slab: null };
    n.normalize();
    let min = Infinity, max = -Infinity;
    for (const { p } of corners) { const d = n.dot(p); min = Math.min(min, d); max = Math.max(max, d); }
    return { lo, hi, corners, vertexIds, slab: { n, min, max } };
}

function boxesMeet(a: Prepared, b: Prepared, pad: number): boolean {
    return a.lo.x <= b.hi.x + pad && b.lo.x <= a.hi.x + pad
        && a.lo.y <= b.hi.y + pad && b.lo.y <= a.hi.y + pad
        && a.lo.z <= b.hi.z + pad && b.lo.z <= a.hi.z + pad;
}

/**
 * Whether `a`'s slab separates `b` from `a`, so the two cannot meet, or
 * meet only at corners they share. `b`'s corners (which bound it) must lie
 * all beyond one side of the slab, except that corners the two faces share
 * may lie on a FLAT `a`'s plane: then `b` meets the plane only in the hull
 * of those shared corners (a shared corner, or a shared edge), which is no
 * crossing. Settles most pairs of a faceted result without the face × face
 * solve.
 */
function separatedBySlab(a: Prepared, b: Prepared, tol: number): boolean {
    if (!a.slab || b.corners.length === 0) return false;
    const { n, min, max } = a.slab;
    const flat = max - min <= tol;
    let above = false, below = false;
    for (const { id, p } of b.corners) {
        const d = n.dot(p);
        if (d > max + tol) above = true;
        else if (d < min - tol) below = true;
        else if (!(flat && a.vertexIds.has(id))) return false;
    }
    return above !== below;
}

/** The incidence band: the weld tolerance, or a sliver of the operands' size. */
function bandFor(scale: number): number {
    return Math.max(activeWeldTolerance(), TOLERANCES.railSurfaceIncidenceRel * scale);
}

// ─── The boundary of a face ──────────────────────────────────────────

/** Samples per edge for the boundary test of an edge with no nearest-point solve. */
const BOUNDARY_SAMPLES = 65;

/**
 * A test "is `p` on this face's boundary, within `tol`": near a loop
 * vertex, or near a loop edge (exactly for lines, arcs, ellipses and the
 * freeform kinds; for a trim or an intersection curve, against a dense
 * sample of it with its sag allowed for).
 */
function onBoundaryOf(mesh: HalfEdgeMesh, face: Face): (p: Vector3, tol: number) => boolean {
    const edges = loopEdges(mesh, face);
    const polylines = new Map<HalfEdge, { pts: Vector3[]; pad: number }>();
    const polylineOf = (h: HalfEdge): { pts: Vector3[]; pad: number } => {
        let pl = polylines.get(h);
        if (!pl) {
            const pts = sampleHalfEdgeUniform(h, BOUNDARY_SAMPLES, mesh);
            let step = 0;
            for (let i = 1; i < pts.length; i++) step = Math.max(step, pts[i].distanceTo(pts[i - 1]));
            // A chord's sag over a step `s` on a curve of bounded turn is
            // well under `s / 4`.
            pl = { pts, pad: step / 4 };
            polylines.set(h, pl);
        }
        return pl;
    };
    const seg = new Vector3();
    const segDist = (p: Vector3, a: Vector3, b: Vector3): number => {
        seg.subVectors(b, a);
        const len = seg.lengthSq();
        const t = len > 0 ? Math.max(0, Math.min(1, p.clone().sub(a).dot(seg) / len)) : 0;
        return p.distanceTo(a.clone().addScaledVector(seg, t));
    };
    return (p: Vector3, tol: number): boolean => {
        for (const h of edges) {
            const a = h.twin ? h.twin.vertex.position : h.vertex.position;
            const b = h.vertex.position;
            if (a.distanceTo(p) <= tol || b.distanceTo(p) <= tol) return true;
            const c = h.curve;
            if (c.type === 'line') { if (segDist(p, a, b) <= tol) return true; continue; }
            if (c.type === 'arc') { if (nearestPointOnArc(c, p).distance <= tol) return true; continue; }
            if (c.type === 'ellipse') { if (nearestPointOnEllipse(c, p).distance <= tol) return true; continue; }
            if (c.type !== 'surface-trim' && c.type !== 'surface-intersection') {
                const hit = pointOnFreeformEdgeInterior(h, p, tol, mesh);
                if (hit) return true;
                if (hit === false) continue;
            }
            const pl = polylineOf(h);
            for (let i = 1; i < pl.pts.length; i++) {
                if (segDist(p, pl.pts[i - 1], pl.pts[i]) <= tol + pl.pad) return true;
            }
        }
        return false;
    };
}

// ─── Two faces ───────────────────────────────────────────────────────

/** Samples along a curve for the "on both boundaries" test. */
const CURVE_SAMPLES = 9;

interface PairCrossing {
    kind: 'crossing' | 'overlap' | 'touch';
    at: Vector3;
    /** The curves to imprint (crossings only). */
    curves: ImprintCurve[];
}

/**
 * Where faces `a` and `b` cross, leaving out what lies on both boundaries.
 * `null` when they do not cross (or a face cannot be read).
 */
function crossingOf(
    mesh: HalfEdgeMesh, a: Face, b: Face,
    boundary: (f: Face) => (p: Vector3, tol: number) => boolean,
    tol: number,
): PairCrossing | null {
    const r = faceFaceCurves(a, b, { faces: mesh.faces }) as FaceFaceIntersection | { kind: 'not-loaded' };
    if (r.kind !== 'intersection') return null;
    const onA = boundary(a), onB = boundary(b);
    const onBoth = (p: Vector3): boolean => onA(p, tol) && onB(p, tol);
    let at: Vector3 | null = null;
    const curves: ImprintCurve[] = [];
    for (const fc of r.curves) {
        // Inside samples only: a trace clipped where a face's corner closes
        // may stop a little past it (two pieces of a self-union sharing the
        // edge into a corner where four meet ended 5e-3 past it).
        // A sample off both boundaries by less than the trace's own rounding (`TraceSlack.ts`) is on them.
        let off: Vector3 | null = null;
        for (let i = 1; i < CURVE_SAMPLES - 1 && !off; i++) {
            const s = i / (CURVE_SAMPLES - 1), p = fc.point(s);
            if (onBoth(p)) continue;
            const wide = tol + traceSlack(mesh, a, b, fc, s);
            if (!(onA(p, wide) && onB(p, wide))) off = p;
        }
        if (!off) continue;
        at ??= fc.point(0.5);
        const ic = rulingSegment(fc, a, b, mesh.faces) ?? imprintCurveOfFaceCurve(fc, a, b, mesh.faces);
        if (ic) curves.push(ic);
    }
    if (at) return { kind: 'crossing', at, curves };
    if (r.overlap) {
        for (const piece of r.overlap.boundary) {
            for (let i = 0; i < CURVE_SAMPLES; i++) {
                const p = piece.point(i / (CURVE_SAMPLES - 1));
                if (!onBoth(p)) return { kind: 'overlap', at: p, curves: [] };
            }
        }
    }
    for (const c of r.contacts) {
        if (!onBoth(c.point)) return { kind: 'touch', at: c.point.clone(), curves: [] };
    }
    return null;
}

// ─── One face: rulings that cross ────────────────────────────────────

/** Rulings sampled per face for the crossing test. */
const RULING_SAMPLES = 48;
/** Bisection steps on a sign change of `T`. */
const RULING_BISECTIONS = 48;

/**
 * Where two opposite sides of a straight-edged quad (a bilinear patch)
 * cross inside both, or `null`. Two rulings of a twisted bilinear patch
 * are skew and never meet; a flat quad's do when its outline is a bow
 * tie (a loft whose corners pair the wrong way round), and then two of
 * its opposite sides cross.
 */
function straightQuadCrossing(mesh: HalfEdgeMesh, f: Face, tol: number): Vector3 | null {
    const loop = mesh.getFaceHalfEdges(f, 'outer');
    if (loop.length !== 4 || loop.some((h) => !h.twin || h.curve.type !== 'line')) return null;
    const inset = TOLERANCES.curveSplitParamInset;
    for (const [i, j] of [[0, 2], [1, 3]]) {
        const a0 = loop[i].twin!.vertex.position, d0 = loop[i].vertex.position.clone().sub(a0);
        const a1 = loop[j].twin!.vertex.position, d1 = loop[j].vertex.position.clone().sub(a1);
        const n = d0.clone().cross(d1);
        const nn = n.lengthSq();
        if (nn <= TOLERANCES.ruledIntersectionParallelSinSq * d0.lengthSq() * d1.lengthSq()) continue;
        const w = a1.clone().sub(a0);
        const s = w.clone().cross(d1).dot(n) / nn;
        const t = w.clone().cross(d0).dot(n) / nn;
        if (s <= inset || s >= 1 - inset || t <= inset || t >= 1 - inset) continue;
        const p = a0.clone().addScaledVector(d0, s), q = a1.clone().addScaledVector(d1, t);
        if (p.distanceTo(q) <= tol) return p.add(q).multiplyScalar(0.5);
    }
    return null;
}

/**
 * Where two rulings of a rail-pair face with a curved rail meet inside
 * both, or `null`. See the module doc for the test.
 */
function rulingsCrossing(mesh: HalfEdgeMesh, f: Face, tol: number): Vector3 | null {
    if (!hasRails(f.surface)) return null;
    const rails = [f.surface.railA, f.surface.railB];
    if (rails.every((h) => h.curve.type === 'line')) return straightQuadCrossing(mesh, f, tol);
    return rulingMeetings(mesh, f, tol, true)[0]?.at ?? null;
}

/** Line × line (`a + s·d`, `s ∈ [0, 1]`): the meeting point when it is inside both segments. */
function rulingsMeet(a0: Vector3, d0: Vector3, a1: Vector3, d1: Vector3, tol: number): Vector3 | null {
    const n = d0.clone().cross(d1);
    const nn = n.lengthSq();
    if (nn <= TOLERANCES.ruledIntersectionParallelSinSq * d0.lengthSq() * d1.lengthSq()) return null; // parallel rulings never cross
    const w = a1.clone().sub(a0);
    const s = w.clone().cross(d1).dot(n) / nn;
    const t = w.clone().cross(d0).dot(n) / nn;
    const inset = TOLERANCES.curveSplitParamInset;
    if (s <= inset || s >= 1 - inset || t <= inset || t >= 1 - inset) return null;
    const p = a0.clone().addScaledVector(d0, s), q = a1.clone().addScaledVector(d1, t);
    return p.distanceTo(q) <= tol ? p.add(q).multiplyScalar(0.5) : null;
}

/**
 * One place two rulings of a face meet inside both: their parameters
 * (`u1 < u2`, the face model's own) and the point.
 * @internal
 */
export interface RulingMeeting { u1: number; u2: number; at: Vector3 }

/**
 * Where the rulings of a rail-pair face with a curved rail meet inside
 * both (see the module doc for the test): from each of
 * {@link RULING_SAMPLES} rulings, every later one it meets; with `first`,
 * only the first found; with `range`, only the rulings in it.
 * @internal
 */
function rulingMeetings(mesh: HalfEdgeMesh, f: Face, tol: number, first = false, range: readonly [number, number] = [0, 1]): RulingMeeting[] {
    const out: RulingMeeting[] = [];
    if (!hasRails(f.surface)) return out;
    const m = cachedFaceModel(f, { faces: mesh.faces }, faceModel);
    if (typeof m === 'string' || !m.rails) return out;
    const { a: A, b: B } = m.rails;
    const [lo0, hi0] = range;
    const us = Array.from({ length: RULING_SAMPLES + 1 }, (_, i) => lo0 + ((hi0 - lo0) * i) / RULING_SAMPLES);
    const As = us.map(A), Bs = us.map(B);
    const ds = us.map((_, i) => Bs[i].clone().sub(As[i]));
    const T = (a0: Vector3, d0: Vector3, u: number): { t: number; a: Vector3; d: Vector3 } => {
        const a = A(u), d = B(u).sub(a);
        return { t: a.clone().sub(a0).dot(d0.clone().cross(d)), a, d };
    };
    for (let i = 0; i < us.length; i++) {
        const a0 = As[i], d0 = ds[i];
        let prev = T(a0, d0, us[Math.min(i + 2, us.length - 1)]);
        for (let j = i + 2; j < us.length; j++) {
            const here = j === i + 2 ? prev : T(a0, d0, us[j]);
            if (j > i + 2 && Math.sign(here.t) !== Math.sign(prev.t)) {
                let lo = us[j - 1], hi = us[j], tLo = prev.t;
                for (let k = 0; k < RULING_BISECTIONS; k++) {
                    const mid = (lo + hi) / 2;
                    const tm = T(a0, d0, mid).t;
                    if (Math.sign(tm) === Math.sign(tLo)) { lo = mid; tLo = tm; } else hi = mid;
                }
                const u2 = (lo + hi) / 2;
                const root = T(a0, d0, u2);
                const p = rulingsMeet(a0, d0, root.a, root.d, tol);
                if (p) { out.push({ u1: us[i], u2, at: p }); if (first) return out; }
            }
            if (here.t === 0) {
                const p = rulingsMeet(a0, d0, here.a, here.d, tol);
                if (p) { out.push({ u1: us[i], u2: us[j], at: p }); if (first) return out; }
            }
            prev = here;
        }
    }
    return out;
}

// ─── Finding ─────────────────────────────────────────────────────────

interface Candidate {
    a: Face;
    b: Face;
    closed: boolean;
}

/**
 * The pairs to solve: bounds that meet, not settled by the plane test, and
 * with whether they are in one closed shell. Faces of two different closed
 * shells are skipped (they composite).
 */
function candidatePairs(mesh: HalfEdgeMesh, faces: readonly Face[]): { pairs: Candidate[]; scale: number } {
    const shellOf = shells(mesh);
    let scale = 0;
    const lo = new Vector3(Infinity, Infinity, Infinity), hi = new Vector3(-Infinity, -Infinity, -Infinity);
    for (const f of faces) for (const v of mesh.getFaceVertices(f)) { lo.min(v.position); hi.max(v.position); }
    if (Number.isFinite(lo.x)) scale = lo.distanceTo(hi);
    const tol = bandFor(scale);
    const prepared = faces.map((f) => prepare(mesh, f));
    const pairs: Candidate[] = [];
    for (let i = 0; i < faces.length; i++) {
        const pi = prepared[i];
        if (!pi) continue;
        const shellI = shellOf(faces[i]);
        for (let j = i + 1; j < faces.length; j++) {
            const pj = prepared[j];
            if (!pj) continue;
            const shellJ = shellOf(faces[j]);
            if (shellI !== shellJ && shellI.closed && shellJ.closed) continue;
            if (!boxesMeet(pi, pj, tol)) continue;
            if (separatedBySlab(pi, pj, tol) || separatedBySlab(pj, pi, tol)) continue;
            pairs.push({ a: faces[i], b: faces[j], closed: shellI === shellJ && shellI.closed });
        }
    }
    return { pairs, scale };
}

function liveFaces(mesh: HalfEdgeMesh, faces: Iterable<Face>): Face[] {
    const out: Face[] = [];
    const seen = new Set<Face>();
    for (const f of faces) if (mesh.faces.get(f.id) === f && !seen.has(f)) { seen.add(f); out.push(f); }
    return out;
}

/**
 * Every place where `faces` (what an operation made) cross themselves.
 * See the module doc. The face × face solver and the curve evaluators
 * must have loaded (`loadCommitImprint` loads them).
 * @internal
 */
export function findSelfCrossings(mesh: HalfEdgeMesh, faces: Iterable<Face>): SelfCrossing[] {
    const fs = liveFaces(mesh, faces);
    const { pairs, scale } = candidatePairs(mesh, fs);
    const tol = bandFor(scale);
    const boundaries = new Map<Face, (p: Vector3, tol: number) => boolean>();
    const boundary = (f: Face) => {
        let b = boundaries.get(f);
        if (!b) { b = onBoundaryOf(mesh, f); boundaries.set(f, b); }
        return b;
    };
    const out: SelfCrossing[] = [];
    for (const { a, b, closed } of pairs) {
        const c = crossingOf(mesh, a, b, boundary, tol);
        if (c) out.push({ kind: c.kind, faceIds: [a.id, b.id], at: c.at, closed });
    }
    const shellOf = shells(mesh);
    for (const f of fs) {
        const p = rulingsCrossing(mesh, f, tol);
        if (p) out.push({ kind: 'rulings', faceIds: [f.id], at: p, closed: shellOf(f).closed });
    }
    return out;
}

/**
 * Find where `faces` cross themselves and cut the open ones along the
 * curves (see the module doc). Every crossing is found, and every curve's
 * exact form fixed, before any face changes; each face is then imprinted
 * once with the curves that cross it (K7 `imprint`, whose plans hold
 * points, so cutting one face does not disturb another's plan). A face
 * the imprint cannot cut is reported with the rest.
 * @internal
 */
export function resolveSelfCrossings(mesh: HalfEdgeMesh, faces: Iterable<Face>): SelfCrossingResult {
    const given = liveFaces(mesh, faces);
    // An open face whose rulings meet is cut along rulings first, so
    // where it crosses itself is two faces crossing (`RulingCrossingSplit.ts`).
    const rulingsCut: SelfCrossing[] = [];
    let start = given;
    if (given.some((f) => hasRails(f.surface))) {
        const shellOf0 = shells(mesh);
        const tol0 = bandFor(candidatePairs(mesh, given).scale);
        start = given.flatMap((f) => {
            if (shellOf0(f).closed || !hasRails(f.surface)) return [f];
            const at = rulingsCrossing(mesh, f, tol0);
            const pieces = at ? cutRulingCrossings(mesh, f, tol0, rulingMeetings) : null;
            if (!pieces) return [f];
            rulingsCut.push({ kind: 'rulings', faceIds: [f.id], at: at!, closed: false });
            return pieces;
        });
    }
    const { pairs, scale } = candidatePairs(mesh, start);
    const tol = bandFor(scale);
    const boundaries = new Map<Face, (p: Vector3, tol: number) => boolean>();
    const boundary = (f: Face) => {
        let b = boundaries.get(f);
        if (!b) { b = onBoundaryOf(mesh, f); boundaries.set(f, b); }
        return b;
    };
    const found: SelfCrossing[] = [...rulingsCut];
    const curvesOf = new Map<Face, ImprintCurve[]>();
    const crossingsOf = new Map<Face, SelfCrossing[]>();
    const closedCurvesOf = new Map<Face, ImprintCurve[]>();
    // Faces of a closed shell that overlap another in its plane, or fold
    // through themselves: the self-union resolves them in their plane.
    const flatSeeds = new Set<Face>();
    for (const { a, b, closed } of pairs) {
        const c = crossingOf(mesh, a, b, boundary, tol);
        if (!c) continue;
        const sc: SelfCrossing = { kind: c.kind, faceIds: [a.id, b.id], at: c.at, closed };
        found.push(sc);
        if (closed && c.kind === 'overlap') { flatSeeds.add(a); flatSeeds.add(b); }
        if (c.kind !== 'crossing' || c.curves.length === 0) continue;
        if (closed) {
            for (const f of [a, b]) {
                if (!closedCurvesOf.has(f)) closedCurvesOf.set(f, []);
                closedCurvesOf.get(f)!.push(...c.curves);
            }
            continue;
        }
        for (const f of [a, b]) {
            if (!curvesOf.has(f)) { curvesOf.set(f, []); crossingsOf.set(f, []); }
            curvesOf.get(f)!.push(...c.curves);
            crossingsOf.get(f)!.push(sc);
        }
    }
    const shellOf = shells(mesh);
    for (const f of start) {
        const p = rulingsCrossing(mesh, f, tol);
        if (!p) continue;
        found.push({ kind: 'rulings', faceIds: [f.id], at: p, closed: shellOf(f).closed });
        if (shellOf(f).closed) flatSeeds.add(f);
    }
    const result: SelfCrossingResult = { found, cutFaces: 0, edges: [], reported: [], faces: start, resolvedShells: 0 };
    for (const c of found) if ((c.kind !== 'crossing' || c.closed) && !rulingsCut.includes(c)) result.reported.push(c);

    const replaced = new Map<Face, Face[]>();
    const uncut = new Set<SelfCrossing>();
    for (const [f, curves] of curvesOf) {
        const done = imprint(mesh, curves, [f]).faces[0];
        if (done.edges.length === 0) {
            for (const c of crossingsOf.get(f)!) uncut.add(c);
            continue;
        }
        result.cutFaces++;
        result.edges.push(...done.edges);
        replaced.set(f, done.pieces);
    }
    result.reported.push(...uncut);
    result.faces = liveFaces(mesh, start.flatMap((f) => replaced.get(f) ?? [f]));
    if (closedCurvesOf.size > 0 || flatSeeds.size > 0) unionClosedShells(mesh, closedCurvesOf, flatSeeds, result);
    return result;
}

/**
 * Each closed shell that crosses itself, resolved as the union of what it
 * winds round (`SelfUnion.ts`). A shell resolved is no longer reported;
 * one the union refuses is reported as before.
 *
 * Resolving a shell rebuilds the whole mesh from its JSON
 * (`replaceShell`), so every `Face` and `HalfEdge` object read before it
 * is dead afterwards, though its id lives on in the new mesh unless it
 * was in the shell replaced. Everything carried across a resolution is
 * therefore held by id and read back from `mesh` (the shells are grouped
 * by face id up front: a resolution leaves every other shell's ids as
 * they were).
 */
function unionClosedShells(
    mesh: HalfEdgeMesh, curvesOf: ReadonlyMap<Face, ImprintCurve[]>, flatSeeds: ReadonlySet<Face>, result: SelfCrossingResult,
): void {
    const shellOf = shells(mesh);
    const byShell = new Map<Shell, { faceIds: string[]; curves: Map<string, ImprintCurve[]>; seeds: Set<string> }>();
    const entry = (f: Face) => {
        const s = shellOf(f);
        if (!byShell.has(s)) byShell.set(s, { faceIds: [], curves: new Map(), seeds: new Set() });
        return byShell.get(s)!;
    };
    for (const [f, curves] of curvesOf) entry(f).curves.set(f.id, curves);
    for (const f of flatSeeds) entry(f).seeds.add(f.id);
    for (const f of mesh.faces.values()) byShell.get(shellOf(f))?.faceIds.push(f.id);
    let faceIds = result.faces.map((f) => f.id);
    let edgeIds = result.edges.map((h) => h.id);
    for (const { faceIds: shellIds, curves: curvesById, seeds: seedIds } of byShell.values()) {
        const faces = shellIds.map((id) => mesh.faces.get(id)).filter((f): f is Face => f !== undefined);
        const curves = new Map<Face, ImprintCurve[]>();
        for (const f of faces) { const c = curvesById.get(f.id); if (c) curves.set(f, c); }
        const seeds = new Set(faces.filter((f) => seedIds.has(f.id)));
        const r = selfUnionShell(mesh, faces, curves, seeds);
        if (r.kind !== 'resolved') continue;
        result.resolvedShells++;
        const ids = new Set(shellIds);
        result.reported = result.reported.filter((c) => !(c.closed && c.faceIds.some((id) => ids.has(id))));
        faceIds = [...faceIds.filter((id) => !ids.has(id)), ...r.faces.map((f) => f.id)];
        edgeIds = edgeIds.filter((id) => mesh.halfEdges.has(id));
    }
    result.faces = liveFaces(mesh, faceIds.map((id) => mesh.faces.get(id)).filter((f): f is Face => f !== undefined));
    result.edges = edgeIds.map((id) => mesh.halfEdges.get(id)).filter((h): h is HalfEdge => h !== undefined);
}
