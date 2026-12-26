/**
 * The curves a curved face takes from another lying on the same surface
 * over an area (K3's `overlap`) in the exact Boolean's imprint
 * (`SolidImprint.imprintSolids`): two coaxial cylinder walls of one
 * radius, such as a cutter's wall on a hole's (DeepCAD 0058: a blind
 * hole's floor pushed up into the hole above it) or on a disc's rim
 * (DeepCAD 0008: a disc's top pushed down beside a pin).
 *
 * A coplanar overlap gives each face the other's loops as they are: the
 * cut clips a stretch that runs out of a flat face. On a wall it does
 * not: the other wall's rulings and rims run past this wall's rims, off
 * the stretch of surface the face spans, and the cut skips such a curve
 * whole (`off-face`), so the shared region kept no edge there and its
 * seam had no partner (`imprint:unpartnered`). Here each curve is
 * clipped to the face, ending where it crosses the face's boundary
 * ({@link overlapLoopOn}), and the arcs of the other operand's walls that
 * together go once round the axis are made one circle
 * ({@link joinOverlapRings}): a closed band is cut by a whole circle
 * (reseated at its seam), where an arc that ends on the seam is refused
 * (`wraps-band`).
 *
 * @internal
 */
import { Vector3 } from '../math/linear';
import type { HalfEdgeMesh, Face, HalfEdge } from './HalfEdgeMesh';
import type { ArcCurve } from './EdgeCurve';
import { clipToFacesOf, type ImprintCurve } from './Imprint';
import { imprintCurvePoint } from './ImprintCurvePoint';
import { railPairOfFace } from './RailPairOfFace';
import { pointOnArc } from '../math/ArcMath';
import { flatFaceNormal } from './FaceRegion';
import { preparedContainment } from './FaceContainment';
import { cachedFaceModel } from '../math/FaceModelCache';
import { faceModel } from '../math/CurveSurfaceIntersection';
import { projectToSurface } from '../math/CurveSurfaceSolve';
import { MAX_BOUNDARY_WALK_STEPS, paddedCurveBox } from './FaceBounds';
import { activeWeldTolerance } from './Cutter';
import { TOLERANCES } from '../math/KernelTolerances';
import { RESIDUAL_REL } from '../math/ScaleRelativeTolerance';
import { ARC_END_ANGLE_HAIR } from '../math/tolerances/halfEdge';
import { hypot3 } from '../math/hypot';
import { edgeTube, vertexTolerance } from './TouchBand';
import * as libm from '../math/fdlibm';

/**
 * `ic` with its arc put on `face`'s plane, where the arc's plane is
 * tilted from it by no more than a hair (`ARC_END_ANGLE_HAIR`): the two
 * faces were found to overlap in the imprint's band, and the other
 * face's arc, cut into this one off its plane, made edges its partners
 * on this face do not run along (ABC 0007 00073076: a cutter's rim arcs
 * 5e-10 and 3e-8 rad off the plate's top). Any other curve, as it is.
 */
function arcOntoPlaneOf(mesh: HalfEdgeMesh, face: Face, ic: ImprintCurve): ImprintCurve {
    if (ic.curve.type !== 'arc') return ic;
    const n = flatFaceNormal(mesh, face), o = face.outerLoop?.vertex.position;
    if (!n || !o) return ic;
    const a = ic.curve, dot = a.normal.dot(n);
    const off = (p: Vector3) => p.clone().sub(o).dot(n);
    if (Math.abs(dot) < libm.cos(ARC_END_ANGLE_HAIR)) return ic;
    if (Math.abs(dot) === 1 && off(a.center) === 0) return ic;
    const onto = (p: Vector3) => p.clone().addScaledVector(n, -off(p));
    const normal = n.clone().multiplyScalar(Math.sign(dot));
    const refAxis = a.refAxis.clone().addScaledVector(normal, -a.refAxis.dot(normal)).normalize();
    const curve: ArcCurve = { ...a, center: onto(a.center), normal, refAxis };
    return { ...ic, curve, start: onto(ic.start), end: onto(ic.end) };
}

/**
 * The other face's loop curves to imprint on `face`. On a flat face (a
 * plane, or a ruled face whose rails lie in one: NIST FTC 08's annular
 * floors), as they are, an arc a hair off the face's plane put on it
 * ({@link arcOntoPlaneOf}). On a curved face, each clipped to it, ends on its boundary; a
 * stretch lying along an edge the face already has is dropped, and a curve that is
 * one of the face's own edges is not clipped at all ({@link runsAlongOwn}). A curve within
 * `band` (the Boolean's) plus its tube of the face is read on it (ABC 66670).
 * @internal
 */
export function overlapLoopOn(
    mesh: HalfEdgeMesh, face: Face, curves: readonly ImprintCurve[], inFaces: Map<Face, InFace> = new Map(), band = 0,
): ImprintCurve[] {
    if (face.surface.kind === 'planar' || flatFaceNormal(mesh, face)) return curves.map((ic) => arcOntoPlaneOf(mesh, face, ic));
    const box = ruledFaceBox(face);
    let inFace = inFaces.get(face);
    if (!inFace) { inFace = preparedContainment(mesh, face); inFaces.set(face, inFace); }
    const inFace1 = [inFace];
    const own = ownCurvedEdges(mesh, face, curves.length);
    // Each clipped stretch keeps the tube of the edge it was read from (`ImprintCurve.tube`).
    return curves.flatMap((c) => {
        if ((box && missesFace(c, box)) || runsAlongOwn(mesh, own, c, band)) return [];
        const reach = band + (c.tube ?? 0);
        const inside = reach > 0 ? [withinTubeOf(mesh, face, inFace1[0], reach)] : inFace1;
        return clipToFacesOf(mesh, c, [{ mesh, face }], { sharpEnds: true, inFace: inside })
            .map((x) => (c.tube === undefined ? x : { ...x, tube: c.tube }));
    });
}

/** Points of a curve compared with an edge's in {@link runsAlongOwn}. */
const OWN_EDGE_SAMPLES = 8;

/**
 * The face's own edges {@link runsAlongOwn} reads a curve against: all but
 * its lines and arcs (arcs may be joined into a ring,
 * {@link joinOverlapRings}, and clip fast) and a closed band's seam (the
 * face on both sides), along which a piece is cut. None for a single curve
 * to clip.
 */
function ownCurvedEdges(mesh: HalfEdgeMesh, face: Face, curves: number): HalfEdge[] {
    if (curves < 2) return [];
    return mesh.getFaceHalfEdges(face, 'all').filter((h) => h.twin && h.twin.face !== face && h.curve.type !== 'line' && h.curve.type !== 'arc');
}

/**
 * Is `c` one of the face's own edges (`own`): the same ends, and the same
 * curve, within `band` at every sample? The imprint would drop every
 * stretch of it (`dropPiecesAlongBoundary`), so it is not clipped. The
 * solid a pushed face sweeps starts with a copy of that face, its corners
 * a rounding off (shifted out and back), and clipping each of its edges
 * against it, point by point, was nearly all of the union's time (ABC 0007
 * 00076995: 865 edges, 192 s; ABC 00069097: 53 s).
 */
function runsAlongOwn(mesh: HalfEdgeMesh, own: readonly HalfEdge[], c: ImprintCurve, band: number): boolean {
    let at: ((t: number) => Vector3) | null | undefined;
    return own.some((h) => {
        if (h.curve.type !== c.curve.type) return false;
        const p = h.vertex.position, q = h.twin!.vertex.position;
        const near = (x: Vector3, y: Vector3): boolean => x.distanceTo(y) <= band;
        if (!(near(p, c.start) && near(q, c.end)) && !(near(q, c.start) && near(p, c.end))) return false;
        if (at === undefined) at = imprintCurvePoint(c, mesh);
        const edge = imprintCurvePoint({ curve: h.curve, start: c.start, end: c.end }, mesh);
        if (!at || !edge) return false;
        for (let i = 0; i <= OWN_EDGE_SAMPLES; i++) {
            if (!near(at(i / OWN_EDGE_SAMPLES), edge(i / OWN_EDGE_SAMPLES))) return false;
        }
        return true;
    });
}

/**
 * `inFace` for a curve read off the other operand's edge: a point the face's
 * test puts off its surface, but within `reach` of it (the Boolean's band
 * plus the edge's tube, ADR-309 D2; ADR-126), is asked again at its foot on
 * the surface. An imported part's wall overlapped by a
 * cutter swept from the part's own face (ABC 0007 00072680's push in) has
 * edges 2e-7 off the cutter's wall, inside their tubes, where the wall's
 * test holds a point to a few 1e-9: the wall's copies of those edges were
 * clipped to stubs at their ends, and the stretches between had no cut on
 * the wall to partner (`unpartnered`).
 */
function withinTubeOf(mesh: HalfEdgeMesh, face: Face, inFace: InFace, reach: number): InFace {
    const m = cachedFaceModel(face, { faces: mesh.faces }, faceModel);
    if (typeof m === 'string' || !m.surf) return inFace;
    const surf = m.surf;
    return (p) => {
        const r = inFace(p);
        if (r !== 'outside') return r;
        const foot = projectToSurface(surf, p);
        return foot.dist <= reach ? inFace(surf.point(foot.u, foot.v)) : r;
    };
}

/**
 * A face's containment prepared once ({@link preparedContainment}), kept by
 * the caller of {@link overlapLoopOn} for as long as no face changes: one
 * side patch is clipped against for every cutter wall lying on it (ABC
 * 00060833: 2,880), and its rings are keyed by all of its edges.
 * @internal
 */
export type InFace = (p: Vector3) => 'inside' | 'outside' | 'indeterminate';

/**
 * Widening of the boxes compared in {@link missesFace}, in multiples of
 * the largest band the clip reads a point on the face within.
 */
const MISS_BAND = 16;

/**
 * A box holding a ruled face: its surface lies between its two rails, and
 * its loops (each edge grown by its own tolerance) hold every point the
 * clip reads as on one. `null` when the face is not ruled or an edge has
 * no bound. A wall lying on a large patch (ABC 00060833: 2,880 cutter
 * walls on side patches of 162 edges) is tested against the few patch
 * edges near it, not every one.
 */
function ruledFaceBox(face: Face): { box: Float64Array; diag: number } | null {
    const s = face.surface;
    if (s.kind !== 'ruled') return null;
    const box = new Float64Array([Infinity, Infinity, Infinity, -Infinity, -Infinity, -Infinity]);
    const edges: HalfEdge[] = [s.railA, s.railB];
    for (const root of [face.outerLoop, ...face.innerLoops]) {
        let h: HalfEdge | null = root;
        for (let n = 0; h; n++) {
            if (n > MAX_BOUNDARY_WALK_STEPS) return null;
            edges.push(h);
            h = h.next;
            if (h === root) break;
        }
    }
    for (const h of edges) {
        const own = Math.max(edgeTube(h), vertexTolerance(h.vertex), h.twin ? vertexTolerance(h.twin.vertex) : 0);
        const b = paddedCurveBox(h, own);
        if (!b) return null;
        for (let k = 0; k < 3; k++) { box[k] = Math.min(box[k], b[k]); box[k + 3] = Math.max(box[k + 3], b[k + 3]); }
    }
    return { box, diag: hypot3(box[3] - box[0], box[4] - box[1], box[5] - box[2]) };
}

/**
 * Does curve `c` keep clear of the face boxed in `f`, by more than any
 * band the clip reads a point on the face within (the weld, the curve's
 * own relative band, the ruled containment's residual band)? Then no
 * point of it is on the face, and the clip would keep none of it.
 */
function missesFace(c: ImprintCurve, f: { box: Float64Array; diag: number }): boolean {
    const ends = { vertex: { position: c.end }, twin: { vertex: { position: c.start } }, curve: c.curve } as unknown as HalfEdge;
    const cb = paddedCurveBox(ends, c.tube ?? 0);
    if (!cb) return false;
    const diag = hypot3(cb[3] - cb[0], cb[4] - cb[1], cb[5] - cb[2]);
    const band = MISS_BAND * (activeWeldTolerance() + TOLERANCES.railSurfaceIncidenceRel * diag + RESIDUAL_REL * f.diag);
    for (let k = 0; k < 3; k++) if (cb[k] > f.box[k + 3] + band || f.box[k] > cb[k + 3] + band) return true;
    return false;
}

const TWO_PI = 2 * Math.PI;

/** Two arcs on one circle (center, axis and radius within `tol`). */
function sameCircle(x: ArcCurve, y: ArcCurve, tol: number): boolean {
    return x.center.distanceTo(y.center) <= tol
        && Math.abs(x.radius - y.radius) <= tol
        && new Vector3().crossVectors(x.normal, y.normal).length() * Math.max(x.radius, y.radius) <= tol;
}

/**
 * The face's own rail on the circle's axis, when it is a band between two
 * arcs: the circle is laid the way it runs, from the same angle (its
 * seam), so the band divided along it keeps its rulings (a circle started
 * elsewhere, or run the other way, pairs each point of one rail with
 * another's and twists the piece off the surface).
 */
function bandRail(face: Face, c: ArcCurve, tol: number): ArcCurve | null {
    const pair = railPairOfFace(face);
    const r = pair?.rails.railA;
    if (!r || r.type !== 'arc') return null;
    const axisOff = r.center.clone().sub(c.center);
    axisOff.addScaledVector(c.normal, -axisOff.dot(c.normal));
    if (axisOff.length() > tol || new Vector3().crossVectors(r.normal, c.normal).length() * c.radius > tol) return null;
    return r;
}

/**
 * A curved face's curves, with the overlap arcs (`fromOverlap`) that lie on
 * one circle and go once round it, end to end, made one closed circle in
 * the place of the first of them. The rest stay as they are, in their
 * order.
 * @internal
 */
export function joinOverlapRings(
    face: Face, curves: readonly ImprintCurve[], fromOverlap: ReadonlySet<ImprintCurve>, tol: number,
): ImprintCurve[] {
    const used = new Set<ImprintCurve>();
    const ringAt = new Map<ImprintCurve, ImprintCurve>();
    const arcs = curves.filter((c): c is ImprintCurve & { curve: ArcCurve } => fromOverlap.has(c) && c.curve.type === 'arc'
        && c.start.distanceTo(c.end) > tol);
    for (const seed of arcs) {
        if (used.has(seed)) continue;
        const group = arcs.filter((c) => !used.has(c) && sameCircle(seed.curve, c.curve, tol));
        const sweep = group.reduce((s, c) => s + Math.abs(c.curve.sweepAngle), 0);
        if (Math.abs(sweep - TWO_PI) * seed.curve.radius > tol * group.length) continue;
        // End to end: every end meets the other end of another arc.
        const ends = group.flatMap((c) => [c.start, c.end]);
        const met = ends.every((p, i) => ends.some((q, j) => (j >> 1) !== (i >> 1) && p.distanceTo(q) <= tol));
        if (!met) continue;
        for (const c of group) used.add(c);
        const s = seed.curve;
        const rail = bandRail(face, s, tol);
        let ring: ArcCurve;
        if (rail) {
            ring = {
                type: 'arc', center: s.center.clone(), normal: rail.normal.clone(), radius: s.radius,
                startAngle: rail.startAngle, sweepAngle: Math.sign(rail.sweepAngle || 1) * TWO_PI, refAxis: rail.refAxis.clone(),
            };
        } else {
            const refAxis = seed.start.clone().sub(s.center);
            refAxis.addScaledVector(s.normal, -refAxis.dot(s.normal)).normalize();
            ring = {
                type: 'arc', center: s.center.clone(), normal: s.normal.clone(), radius: s.radius,
                startAngle: 0, sweepAngle: Math.sign(s.sweepAngle || 1) * TWO_PI, refAxis,
            };
        }
        const start = pointOnArc(ring, 0);
        ringAt.set(seed, { curve: ring, start, end: start.clone() });
    }
    if (used.size === 0) return [...curves];
    return curves.flatMap((c) => ringAt.get(c) ?? (used.has(c) ? [] : [c]));
}
