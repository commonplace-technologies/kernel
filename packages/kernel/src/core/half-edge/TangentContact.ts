/**
 * Tangent contacts in the solid imprint (ADR-118): a curve where two faces
 * meet that runs along edges one or both of them already have, read as
 * those edges (or as nothing) rather than as the solve's own chart, which
 * is ill-conditioned there. Split out of `SolidImprint.ts`.
 *
 * @module
 */
import { Vector3 } from '../math/linear';
import type { Face, HalfEdge, HalfEdgeMesh } from './HalfEdgeMesh';
import type { FaceFaceCurve } from '../math/FaceIntersection';
import { loopCurve, onImprintEdgeInterior, type ImprintCurve } from './Imprint';
import { faceModel } from '../math/CurveSurfaceIntersection';
import { cachedFaceModel } from '../math/FaceModelCache';
import { projectToSurface } from '../math/CurveSurfaceSolve';
import { sampleHalfEdgeUniform } from './EdgeTessellation';
import { isShiftableFreeform } from './FreeformShift';
import { isFlatFace } from './FlatFace';
import { edgeHolds } from './ImprintTubes';
import { paddedCurveBox } from './FaceBounds';
import { segDistance } from '../math/CurveExtent';

/**
 * Is `p` in `box` (`[minX, minY, minZ, maxX, maxY, maxZ]`)? A missing box holds every point.
 * @internal
 */
export function inBox(box: Float64Array | null, p: Vector3): boolean {
    return !box || (p.x >= box[0] && p.y >= box[1] && p.z >= box[2] && p.x <= box[3] && p.y <= box[4] && p.z <= box[5]);
}


/** Samples of a contact curve tested against a face's edges. */
const CONTACT_SAMPLES = 16;

/**
 * Samples of a contact curve with no exact form tested against both faces' insides and loops.
 * @internal
 */
export const CONTACT_RUN_SAMPLES = 64;

/**
 * A face and the mesh it is in.
 * @internal
 */
export type SolidImprintFace = { mesh: HalfEdgeMesh; face: Face };

/**
 * A face's loops' half-edges, outer first, in the order `loopCurves` (`Imprint.ts`) reads them.
 * @internal
 */
export function loopEdges(side: SolidImprintFace): HalfEdge[] {
    const { mesh, face } = side;
    return [mesh.getFaceHalfEdges(face), ...face.innerLoops.map((_, i) => mesh.getFaceHalfEdges(face, i))].flat();
}

/**
 * A face's {@link loopEdges} and each one's curve box grown by the band,
 * kept for one imprint (whose pair pass does not cut its faces).
 * @internal
 */
export type LoopBoxes = Map<Face, { loop: HalfEdge[]; boxes: Array<Float64Array | null> }>;

/**
 * The edges of `side`'s face (as indices into `loopEdges`) that a tangent
 * contact runs along: every sample of the contact on the face's boundary,
 * and the edges holding a sample in their interior. `null` when a sample
 * is off the boundary. A sample outside an edge's box is off that edge
 * (a face of an imported part has hundreds of edges, each a curve that
 * the interior test minimizes over: ABC 00069438).
 */
function carrierEdges(fc: FaceFaceCurve, side: SolidImprintFace, tol: number, cache?: LoopBoxes): number[] | null {
    let entry = cache?.get(side.face);
    if (!entry) {
        const edges = loopEdges(side);
        entry = { loop: edges, boxes: edges.map((e) => paddedCurveBox(e, tol)) };
        cache?.set(side.face, entry);
    }
    const { loop, boxes } = entry;
    const held = new Set<number>();
    for (let i = 0; i <= CONTACT_SAMPLES; i++) {
        const p = fc.point(i / CONTACT_SAMPLES);
        const k = loop.findIndex((e, j) => inBox(boxes[j], p) && onImprintEdgeInterior(side.mesh, e, p, tol));
        if (k >= 0) { held.add(k); continue; }
        if (!loop.some((e) => e.vertex.position.distanceTo(p) <= tol)) return null;
    }
    return held.size > 0 ? [...held] : null;
}

/**
 * Every sample of the curve within `tol` of its start: a point contact the
 * face × face march reported as a curve.
 * @internal
 */
export function isPointContact(fc: FaceFaceCurve, tol: number): boolean {
    const p0 = fc.point(0);
    for (let i = 1; i <= CONTACT_SAMPLES; i++) if (fc.point(i / CONTACT_SAMPLES).distanceTo(p0) > tol) return false;
    return true;
}

/**
 * An open curve that runs out and back along itself, each sample within
 * `tol` of its mirror (`s` and `1 − s`) and not all within `tol` of its
 * start (a short cut is not one): a tangent contact the march read as a
 * curve leaving an edge and coming back, which cuts nothing.
 * @internal
 */
export function retracesItself(fc: FaceFaceCurve, tol: number): boolean {
    if (fc.closed || isPointContact(fc, tol)) return false;
    // (Halved by a product: a minifier may name the constant `of`, and Vite's
    // import scan reads `of/2` as the start of a regular expression.)
    for (let i = 0; i < 0.5 * CONTACT_SAMPLES; i++) if (fc.point(i / CONTACT_SAMPLES).distanceTo(fc.point(1 - i / CONTACT_SAMPLES)) > tol) return false;
    return true;
}

/**
 * Does the edge lie on `side`'s surface (within `tol`)?
 * @internal
 */
export function edgeOnSurfaceOf(mesh: HalfEdgeMesh, h: HalfEdge, side: SolidImprintFace, faces: ReadonlyMap<string, Face>, tol: number): boolean {
    const m = cachedFaceModel(side.face, { faces }, faceModel);
    if (typeof m === 'string') return false;
    return sampleHalfEdgeUniform(h, 9, mesh).every((p) => {
        if (m.plane) return Math.abs(m.plane.n.dot(p) - m.plane.d) <= tol;
        return !!m.surf && projectToSurface(m.surf, p).dist <= tol;
    });
}

/**
 * A tangent contact of two faces that runs along edges of one of them, as
 * those edges to imprint on the other (an empty list where both faces have
 * it as edges already). The face × face solve marches a tangent contact
 * badly (the surfaces do not cross, so its chart does not close), but the
 * contact is the edge, exactly. `null` when the contact is not along edges
 * of either face, or an edge leaves the other face's surface.
 * @internal
 */
export function tangentContactAlongEdges(
    fc: FaceFaceCurve, A: SolidImprintFace, B: SolidImprintFace, faces: ReadonlyMap<string, Face>, tol: number, cache?: LoopBoxes,
): Array<{ curve: ImprintCurve; onto: SolidImprintFace }> | null {
    const onA = carrierEdges(fc, A, tol, cache), onB = carrierEdges(fc, B, tol, cache);
    if (onA && onB) return [];
    const [from, onto, edges] = onA ? [A, B, onA] : onB ? [B, A, onB] : [null, null, null];
    if (!from || !onto || !edges) return null;
    const loop = loopEdges(from);
    if (loop.some((h) => h.curve.type === 'surface-trim')) return null;
    const out: Array<{ curve: ImprintCurve; onto: SolidImprintFace }> = [];
    for (const k of edges) {
        if (!edgeOnSurfaceOf(from.mesh, loop[k], onto, faces, tol)) return null;
        out.push({ curve: loopCurve(from.mesh, loop[k]), onto });
    }
    return out;
}

/**
 * A curve solved near a tangency, read as the edges it stands for: on one
 * face, its loop edges lying on the other face's surface within `tol`;
 * every sample of the curve within `band` of one of them; the ones taken
 * those holding a sample between the curve's ends, or whose middle the
 * curve passes within `band` of. Both faces with
 * such edges: `[]`. The band covers what the solve cannot: two surfaces
 * tangent along an edge, a band apart, meet anywhere up to about
 * √(2·band·radius) off it (ABC 00067529: a fillet's rim on the push's
 * prism wall to 1e-10, the marched curve 1e-6 off the rim). Each edge
 * taken lies on the other surface within `tol`, so what is imprinted is
 * exact; an edge on that surface the curve does not reach is left. Two
 * flat faces have no tangency to misplace: their band is the narrower
 * {@link flatCrossingBand}, to the side of a straight edge only
 * ({@link besideLine}).
 * `null` where the curve strays past `band` of every such edge, or,
 * unless both faces have the edges or both are freeform, runs along edges
 * of either face within `tol` (the curve is then placed as it stands).
 * @internal
 */
export function contactNearSurfaceEdges(
    fc: FaceFaceCurve, A: SolidImprintFace, B: SolidImprintFace, faces: ReadonlyMap<string, Face>, tol: number, tangentBand: number,
    cache?: LoopBoxes,
): Array<{ curve: ImprintCurve; onto: SolidImprintFace }> | null {
    const flatBand = flatCrossingBand(A.face, B.face, faces, tol), band = Math.min(tangentBand, flatBand);
    const pts = Array.from({ length: CONTACT_SAMPLES + 1 }, (_, i) => fc.point(i / CONTACT_SAMPLES));
    const nearCurve = (p: Vector3): boolean => {
        for (let i = 1; i < pts.length; i++) if (segDistance(p, pts[i - 1], pts[i]) <= band) return true;
        return false;
    };
    const read = (from: SolidImprintFace, onto: SolidImprintFace): number[] | null => {
        const loop = loopEdges(from);
        const boxes = loop.map((e) => paddedCurveBox(e, band));
        // The edges holding each sample, the first sample off them all ending the read.
        const holders: number[][] = [];
        for (const p of pts) {
            const ks = loop.flatMap((e, k) => {
                return inBox(boxes[k], p) && (flatBand < Infinity && e.curve.type === 'line' ? besideLine(e, p, band, tol) : edgeHolds(from.mesh, e, p, band)) ? [k] : [];
            });
            if (ks.length === 0) return null;
            holders.push(ks);
        }
        const onSurface = new Set([...new Set(holders.flat())].filter((k) => edgeOnSurfaceOf(from.mesh, loop[k], onto, faces, tol)));
        if (!holders.every((ks) => ks.some((k) => onSurface.has(k)))) return null;
        // The band is a tangency's: where the faces cross at an angle, the curve lies to an edge's side, not past its end.
        const crossing = flatBand === Infinity ? crossingBandOf(A.face, B.face, faces, tol) : null;
        if (crossing && !pts.every((p, i) => {
            const ks = holders[i].filter((k) => onSurface.has(k));
            if (ks.some((k) => edgeHolds(from.mesh, loop[k], p, tol))) return true;
            return crossing(p) >= band || ks.some((k) => !pastEnd(from.mesh, loop[k], p, tol));
        })) return null;
        // Taken: an edge holding a sample between the curve's ends, or whose
        // middle is near the curve. An edge the curve runs along for only
        // part of its length (a torus's bottom circle, 30° to 60°, on a flat
        // side that ends at 35°: fuzz hunt 02ea598b43) is the contact as
        // much as one it covers; read only by its middle, it was left two
        // crossings beside the contact its neighbor piece was read as.
        const inside = new Set(holders.slice(1, -1).flat());
        const taken = [...onSurface].filter((k) => inside.has(k) || nearCurve(sampleHalfEdgeUniform(loop[k], 3, from.mesh)[1])).sort((x, y) => x - y);
        return taken.length > 0 ? taken : null;
    };
    // Edges the curve crosses apart from (its own crossing beside them) are not its contact.
    const own = (side: SolidImprintFace, ks: number[] | null): number[] | null => {
        if (!ks) return null;
        const loop = loopEdges(side);
        return crossesApart(pts, ks.map((k) => loop[k]), side, side === A ? B : A, faces, tol) ? null : ks;
    };
    const onA = own(A, read(A, B)), onB = own(B, read(B, A));
    // Along edges both faces have: nothing to cut, however the solve placed
    // the curve (ABC 00068453: certified, along the edge to `tol` but 3e-6
    // off it at one end).
    if (onA && onB) return [];
    // A curve along edges within `tol` is the solve's own to place, but on two freeform faces: a push's wall along
    // the edge two patches share crosses each on a chart of its own, and the two end apart (ABC 0007 00071608).
    const freeform = [A, B].every(({ mesh, face }) => isShiftableFreeform(face) || (face.surface.kind === 'ruled' && !isFlatFace(mesh, face)));
    if (!freeform && (carrierEdges(fc, A, tol, cache) || carrierEdges(fc, B, tol, cache))) return null;
    const [from, onto, edges] = onA ? [A, B, onA] : onB ? [B, A, onB] : [null, null, null];
    if (!from || !onto || !edges) return null;
    const loop = loopEdges(from);
    if (loop.some((h) => h.curve.type === 'surface-trim')) return null;
    return edges.map((k) => ({ curve: loopCurve(from.mesh, loop[k]), onto }));
}

/**
 * How far off the line two flat faces cross in an edge may lie that both
 * planes hold within `tol`: `2·tol / sin θ`, for planes at an angle θ.
 * `Infinity` where either face is not flat, or the two are parallel. Read
 * with a tangency's √(2·tol·size) instead (6 mm on a part of 195 mm), a
 * line running 4 mm past the end of an edge was taken for that edge, and
 * the face was left uncut there (DeepCAD 0069-00696927: the slanted end of
 * a cutter in the plane of a step's slanted floor, across the step's wall).
 */
function flatCrossingBand(a: Face, b: Face, faces: ReadonlyMap<string, Face>, tol: number): number {
    const [p, q] = [a, b].map((f) => {
        const m = cachedFaceModel(f, { faces }, faceModel);
        return typeof m === 'string' ? undefined : m.plane;
    });
    if (!p || !q) return Infinity;
    const sin = p.n.clone().cross(q.n).length() / (p.n.length() * q.n.length());
    return sin > 0 ? (2 * tol) / sin : Infinity;
}

/**
 * {@link flatCrossingBand} at a point of the curve, for any two faces: `2·tol / sin θ`, θ the angle of
 * their normals there. Read with a tangency's band, a crossing whose last
 * stretch runs along an edge of one face was taken for that edge alone and
 * its first 1.3e-4 left uncut (ABC-0007 00075934: a wall's plane from inside
 * a cutter's freeform end to the end's rim, and on along it, a band of
 * 1.8e-4). `null` where a face has no normal to read.
 */
function crossingBandOf(a: Face, b: Face, faces: ReadonlyMap<string, Face>, tol: number): ((p: Vector3) => number) | null {
    const [na, nb] = [a, b].map((f) => {
        const m = cachedFaceModel(f, { faces }, faceModel);
        if (typeof m === 'string') return null;
        const { plane, surf } = m;
        if (plane) return () => plane.n;
        if (!surf) return null;
        return (p: Vector3) => {
            const at = projectToSurface(surf, p), d = surf.partials(at.u, at.v);
            return new Vector3().crossVectors(d.su, d.sv);
        };
    });
    return na && nb && ((p) => {
        const [m, n] = [na(p), nb(p)], sin = m.clone().cross(n).length() / (m.length() * n.length());
        return sin > 0 ? (2 * tol) / sin : Infinity;
    });
}

/** Does `p` lie more than `tol` past an end of the edge of `h`, the way the edge runs there? */
function pastEnd(mesh: HalfEdgeMesh, h: HalfEdge, p: Vector3, tol: number): boolean {
    const pts = sampleHalfEdgeUniform(h, APART_EDGE_SAMPLES, mesh), n = pts.length;
    return ([[0, 1], [n - 1, n - 2]] as const).some(([end, next]) => {
        const out = pts[end].clone().sub(pts[next]).normalize(), off = p.clone().sub(pts[end]);
        return off.dot(out) > tol && off.length() < pts[end].distanceTo(pts[(n - 1) - end]) / 2;
    });
}

/** Is `p` within `band` of the straight edge of `h` to its side, and no more than `tol` past either of its ends? */
function besideLine(h: HalfEdge, p: Vector3, band: number, tol: number): boolean {
    const a = h.twin!.vertex.position, along = h.vertex.position.clone().sub(a), length = along.length();
    if (!(length > 0)) return a.distanceTo(p) <= tol;
    const s = p.clone().sub(a).dot(along.divideScalar(length));
    return s >= -tol && s <= length + tol && along.multiplyScalar(s).add(a).distanceTo(p) <= band;
}

/** Samples of an edge read for the point of it nearest a curve's sample ({@link crossesApart}). */
const APART_EDGE_SAMPLES = 64;
/** How far apart (in `tol`) the faces may stand between a curve and the edge it is read as, and still be one contact. */
const APART_GAP_TOLS = 2;

/**
 * Is the curve a crossing of its own beside the edges, not their contact
 * misplaced: halfway from a sample of the curve to the edges, the face
 * holding the edges stands off the other face's surface by more than
 * {@link APART_GAP_TOLS} `tol` beyond the mean of its standoffs at the
 * curve and at the edge. An edge that lies off the other surface (a
 * loosely made import, ABC 00067966 and 0007-00074548: 3e-6 off at a
 * tolerance of 1.4e-7) opens a straight wedge, the standoff halfway
 * being the mean of the two ends; only a bulge above that line is a
 * gap between two contacts (the
 * point halfway is carried onto `from`'s surface and measured off the
 * other's, so an edge bowing off its own flat face does not read as a
 * gap, ABC 0007-00078566). A tangent contact the solve placed within the
 * band of an edge has the faces together all the way to the edge; two
 * crossings, the curve and the edge (a plane through two rulings of a
 * fillet, ABC 00066093: 1.1e-4 apart, inside a band of 1.3e-4), have the
 * faces a sagitta apart between them (7e-7 there).
 */
function crossesApart(
    pts: readonly Vector3[], edges: readonly HalfEdge[], from: SolidImprintFace, other: SolidImprintFace,
    faces: ReadonlyMap<string, Face>, tol: number,
): boolean {
    const own = cachedFaceModel(from.face, { faces }, faceModel);
    const far = cachedFaceModel(other.face, { faces }, faceModel);
    if (typeof own === 'string' || typeof far === 'string') return false;
    const foot = (x: Vector3): Vector3 => {
        if (own.plane) return x.clone().addScaledVector(own.plane.n, own.plane.d - own.plane.n.dot(x));
        if (!own.surf) return x;
        const pr = projectToSurface(own.surf, x);
        return own.surf.point(pr.u, pr.v);
    };
    const gap = (x: Vector3): number => {
        const f = foot(x);
        return far.plane ? Math.abs(far.plane.n.dot(f) - far.plane.d) : far.surf ? projectToSurface(far.surf, f).dist : 0;
    };
    const samples = edges.map((e) => sampleHalfEdgeUniform(e, APART_EDGE_SAMPLES, from.mesh));
    for (const p of pts.slice(1, -1)) {
        let q: Vector3 | null = null, best = Infinity;
        for (const ss of samples) for (const x of ss) { const d = x.distanceToSquared(p); if (d < best) { best = d; q = x; } }
        if (!q) continue;
        // Measured above the straight line from the standoff at the curve to
        // the standoff at the edge: an edge lying off the other surface
        // opens a straight wedge, not a gap between two contacts.
        if (gap(p.clone().add(q).multiplyScalar(0.5)) > APART_GAP_TOLS * tol + (gap(p) + gap(q)) / 2) return true;
    }
    return false;
}
