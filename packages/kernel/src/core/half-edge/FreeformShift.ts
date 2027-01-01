/**
 * Push of one freeform face (a NURBS face, or a trimmed region of one): the
 * face moves as it is, by the distance along its facing direction, and a
 * side wall joins each of its edges to the edge's moved copy. A translate
 * keeps every curve and surface exactly (each control point moves by the
 * same vector), and each wall is the extrusion of its edge along that
 * vector: a plane under a straight edge, else a ruled face whose rails are
 * the edge and its copy and whose rulings are all the one vector. Its
 * neighbors do not move.
 *
 * The exact offset of a NURBS surface is no NURBS surface (ADR-035), so the
 * face is moved, not offset: where it bends, its thickness along its own
 * normals is not the distance.
 *
 * Refusals are thrown before anything changes.
 */
import { Vector3 } from '../math/linear';
import type { Face, HalfEdge, HalfEdgeMesh, Vertex } from './HalfEdgeMesh';
import { edgeCurveFromJSON, edgeCurveToJSON, type EdgeCurveJSON, type RailCurveValueJSON } from './EdgeCurve';
import { railIsPoint } from '../math/RailPairSurface';
import { faceSurfaceFromJSON, faceSurfaceToJSON, makeQuadRuledSurface, type FaceSurface } from './FaceSurface';
import { setEdgeCurve } from './RadialRingCore';
import { sampleHalfEdgeUniform } from './EdgeTessellation';
import { gridControlPoints } from './TrimmedPatchCore';
import { carriedPositions, clonePatchIntersection, isCarriedCurve } from './PatchIntersectionCarry';
import { computeSignedVolume } from './MeshValidator';
import { closeBottomFromNullFaceLoop } from './CuboidBuilder';
import { reverseParamTrim, vertexTubes } from './ParametricTrim';
import { faceFillTriangles } from './FaceFillTriangles';
import { setEdgeTolerance, setVertexTolerance } from './ToleranceOps';
import { flatFaceNormal } from './FaceRegion';
import { densifiedLoop } from './FaceRegionLoop';
import { newellNormal } from './ShortCurvedLoop';
import { straightWallDirection } from './StraightWallDirection';
import { sweepsOverItself } from './SweptOverItself';
import { toleranceContext } from '../ToleranceContext';
import { collectVertexRing } from './VertexRing';
import { vertexTolerableOnFlatFaces } from './FlatFaceTolerance';
import { SHIFT_FOLD_AREA_REL, SHIFT_WALL_PLANE_ANGLE, TOLERANCE_CAP_REL } from '../math/tolerances/halfEdge';
// Registers the face builders `HalfEdgeMesh`'s facade calls (`CurvedSurfaceBuildersCore.ts`).
import './CurvedSurfaceBuilders';
import { isNurbsGridKind } from './GridCarrier';
import { scaleFor } from '../math/ScaleRelativeTolerance';
import { gridNormal, projectToGrid } from '../math/GridSurface';
import { say, sentences, type Said } from '../messages/say';

/**
 * A refused shift: why, as a catalog sentence.
 * @internal
 */
export class FreeformShiftRejection extends Error {
    /** The sentence, to render again or pass on. */
    readonly said: Said;
    constructor(said: Said) {
        super(sentences(said));
        this.said = said;
        this.name = 'FreeformShiftRejection';
    }
}

/**
 * Whether `face` is a face this shift moves: a NURBS face, a trimmed
 * region of a NURBS or Bézier surface, or a cone's tip (a rail pair with
 * a point rail: its offset is no cone at the apex).
 * @internal
 */
export function isShiftableFreeform(face: Face): boolean {
    const s = face.surface;
    if (s.kind === 'nurbs-surface-bicubic') return true;
    if (s.kind === 'trimmed-rail') return railIsPoint(s.rails.railA) || railIsPoint(s.rails.railB);
    if (s.kind !== 'trimmed-patch') return false;
    return isNurbsGridKind(s.patch.kind);
}

/** `curve` moved by `by`, or `null` for a kind a translate cannot carry here. */
function translatedCurve(curve: EdgeCurveJSON, by: Vector3): EdgeCurveJSON | null {
    const moved = (p: readonly number[]): [number, number, number] => [p[0] + by.x, p[1] + by.y, p[2] + by.z];
    switch (curve.type) {
        case 'line':
            return curve;
        case 'arc':
        case 'ellipse':
            return { ...curve, center: moved(curve.center) } as EdgeCurveJSON;
        case 'bezier-cubic':
        case 'rational-bezier-cubic':
        case 'bezier-general':
        case 'rational-bezier-general':
            return { ...curve, controls: curve.controls.map(moved) } as EdgeCurveJSON;
        case 'patch-intersection': {
            // Its surfaces are held by value: every position in them moves (PatchIntersectionCarry).
            const c = edgeCurveFromJSON(curve);
            if (c.type !== 'patch-intersection') return null;
            const copy = clonePatchIntersection(c);
            for (const p of carriedPositions(copy)) p.add(by);
            return edgeCurveToJSON(copy);
        }
        default:
            return null;
    }
}

/** A by-value rail moved by `by`, or `null` for a kind not moved here. */
function translatedRail(rail: RailCurveValueJSON, by: Vector3): RailCurveValueJSON | null {
    const moved = (p: readonly number[]): [number, number, number] => [p[0] + by.x, p[1] + by.y, p[2] + by.z];
    if (rail.type === 'segment') return { ...rail, a: moved(rail.a), b: moved(rail.b) };
    if (rail.type === 'trim-rim') {
        const a = translatedRail(rail.host.railA, by), b = translatedRail(rail.host.railB, by);
        return a && b ? { ...rail, host: { railA: a, railB: b } } : null;
    }
    return translatedCurve(rail as EdgeCurveJSON, by) as RailCurveValueJSON | null;
}

/** `surface` moved by `by`, a copy; `null` for a kind not shifted here. */
function translatedSurface(surface: FaceSurface, by: Vector3): FaceSurface | null {
    if (surface.kind === 'trimmed-rail') {
        const json = faceSurfaceToJSON(surface);
        if (json.kind !== 'trimmed-rail') return null;
        const railA = translatedRail(json.railA, by), railB = translatedRail(json.railB, by);
        return railA && railB ? faceSurfaceFromJSON({ ...json, railA, railB }, new Map()) : null;
    }
    const copy = faceSurfaceFromJSON(faceSurfaceToJSON(surface), new Map());
    const grid = copy.kind === 'trimmed-patch' ? copy.patch : copy;
    const points = gridControlPoints(grid, true);
    if (points.length === 0) return null;
    for (const p of points) p.add(by);
    return copy;
}

/**
 * The unit direction `face` shifts along, read from `dir`: the one way the
 * curved walls round it run, where most of them do and it is near `dir`
 * ({@link straightWallDirection}: a thread's side goes along the screw's
 * axis); then put into the
 * plane of each flat neighbor it misses by less than
 * {@link SHIFT_WALL_PLANE_ANGLE} (onto the line two such planes share), so
 * a wall the face meets along that neighbor is swept in its plane and the
 * neighbor stays one face, not a sliver wedge beside a near-coincident wall.
 * @internal
 */
export function shiftDirection(mesh: HalfEdgeMesh, face: Face, dir: Vector3): Vector3 {
    const facing = dir.clone().normalize();
    const out = straightWallDirection(mesh, face, facing) ?? facing;
    const planes: Vector3[] = [];
    for (const h of mesh.getFaceHalfEdges(face, 'outer')) {
        const wall = h.twin?.face;
        const n = wall && wall !== face ? flatFaceNormal(mesh, wall)?.normalize() : null;
        if (!n || Math.abs(n.dot(out)) >= SHIFT_WALL_PLANE_ANGLE) continue;
        if (!planes.some((p) => Math.abs(p.dot(n)) > 1 - SHIFT_WALL_PLANE_ANGLE)) planes.push(n);
    }
    if (planes.length === 0) return out;
    const line = planes.length > 1 ? planes[0].clone().cross(planes[1]).normalize() : null;
    if (line && Math.abs(line.dot(out)) > 1 - SHIFT_WALL_PLANE_ANGLE) return line.multiplyScalar(Math.sign(line.dot(out)));
    return out.addScaledVector(planes[0], -planes[0].dot(out)).normalize();
}

/**
 * Whether `face` is one a shift sweeps: a freeform face, a ruled quad
 * (a curved wall that is no extrusion along the push: carved under by the
 * solid its shift sweeps, as a freeform face is), or a rational patch (a
 * piece of a swept Bézier; the planner sends a sphere or torus piece to
 * `PatchPush` first).
 */
function sweepable(face: Face): boolean {
    return isShiftableFreeform(face) || face.surface.kind === 'ruled' || face.surface.kind === 'rational-bezier-bicubic-patch';
}

/**
 * Whether `face` turns back on itself seen along `dir`: some part of it
 * faces along `dir` and some against, so the solid its shift sweeps would
 * overlap itself (a wall past a half turn). Read off the face's fill.
 * @internal
 */
export function foldsAlong(mesh: HalfEdgeMesh, face: Face, dir: Vector3): boolean {
    const fill = faceFillTriangles(mesh, face);
    if (!fill) return true;
    // The area facing each way, seen along `dir`: a fill's slivers at a
    // tangent rim may lean either way by a sliver of the area.
    const facing = surfaceFacing(face, dir);
    let along = 0, against = 0;
    const a = new Vector3(), b = new Vector3(), c = new Vector3(), m = new Vector3();
    for (let i = 0; i + 8 < fill.length; i += 9) {
        a.set(fill[i], fill[i + 1], fill[i + 2]);
        b.set(fill[i + 3], fill[i + 4], fill[i + 5]).sub(a);
        c.set(fill[i + 6], fill[i + 7], fill[i + 8]).sub(a);
        const n = b.cross(c);
        let t = n.dot(dir);
        // A fill triangle facing against is asked of the surface under it:
        // a trimmed patch's fill turns slivers over where it meets a rim
        // (ABC 0007-00072291's thread run-out at its end plane) and folds
        // whole strips on a patch winding many thread turns (ABC 00067941,
        // 00069097), where the surface itself faces along everywhere.
        if (t < 0 && facing) {
            m.set(fill[i] + fill[i + 3] + fill[i + 6], fill[i + 1] + fill[i + 4] + fill[i + 7], fill[i + 2] + fill[i + 5] + fill[i + 8]).divideScalar(3);
            const cos = facing(m);
            if (cos !== null) t = n.length() * cos;
        }
        if (t > 0) along += t; else against -= t;
    }
    return Math.min(along, against) > SHIFT_FOLD_AREA_REL * (along + against);
}

/**
 * For a trimmed patch: the cosine between `dir` and the face's front normal
 * on its exact surface at the foot of a point (`S_u × S_v`, turned over
 * where the patch is `reversed`); `null` where the surface has no normal.
 * `null` for any other face, whose fill is read as it is.
 */
function surfaceFacing(face: Face, dir: Vector3): ((p: Vector3) => number | null) | null {
    const s = face.surface;
    if (s.kind !== 'trimmed-patch') return null;
    const sign = s.reversed ? -1 : 1;
    let seed: { u: number; v: number } | undefined;
    return (p) => {
        const foot = projectToGrid(s.patch, p, seed);
        if (!Number.isFinite(foot.u) || !Number.isFinite(foot.v)) return null;
        seed = { u: foot.u, v: foot.v };
        const n = gridNormal(s.patch, foot.u, foot.v);
        return n.lengthSq() > 0 ? sign * n.dot(dir) : null;
    };
}

/**
 * Shift freeform `face` by `by` (any vector off its edges' planes: the
 * caller's facing direction times the distance), a wall along each edge, its
 * holes' too.
 * Returns the moved face and the walls.
 * @throws {FreeformShiftRejection} when the face is not one this moves, or
 *   an edge cannot be carried; the mesh is then untouched.
 * @internal
 */
export function shiftFreeformFace(mesh: HalfEdgeMesh, face: Face, by: Vector3): { face: Face; walls: readonly Face[] } {
    const live = beginFreeformShift(mesh, face, by.clone().normalize(), by.length());
    return { face: live.face, walls: live.walls };
}

/** Whether a `patch-intersection` edge ends at `v`. */
function endsPatchIntersection(mesh: HalfEdgeMesh, v: Vertex): boolean {
    return collectVertexRing(v, mesh.loopWalkBound(), 'FreeformShift.endsPatchIntersection').some((h) => h.curve.type === 'patch-intersection');
}

/** {@link TOLERANCE_CAP_REL} of the diameter of `mesh` less the copy's corners `tops` (the same in every frame): the solid's own, which any shift only widens. */
function capBeside(mesh: HalfEdgeMesh, tops: readonly Vertex[]): number {
    const moved = new Set(tops);
    const kept: Vector3[] = [];
    for (const v of mesh.vertices.values()) if (!moved.has(v)) kept.push(v.position);
    return TOLERANCE_CAP_REL * scaleFor(kept);
}

/**
 * A shift of `face` along unit `dir` built once and set to each distance
 * as a drag goes (`set`, either sign): the moved face, its walls and its
 * corners in the source loop's order. Built at `seed`.
 * @throws {FreeformShiftRejection} as {@link shiftFreeformFace}.
 * @internal
 */
export function beginFreeformShift(
    mesh: HalfEdgeMesh,
    face: Face,
    dir: Vector3,
    seed: number,
): { face: Face; walls: readonly Face[]; corners: readonly Vertex[]; set(distance: number): void } {
    if (!sweepable(face)) throw new FreeformShiftRejection(say('curved-push.not-freeform'));
    if (!(Math.abs(seed) > 0) || !(dir.lengthSq() > 0)) throw new FreeformShiftRejection(say('curved-push.zero-distance'));
    dir = shiftDirection(mesh, face, dir);
    if (foldsAlong(mesh, face, dir)) throw new FreeformShiftRejection(say('curved-push.folds-back'));
    const ruled = face.surface.kind === 'ruled';
    const loop = faceLoops(mesh, face).flat();
    const curves = loop.map((h) => edgeCurveToJSON(h.curve));
    if (curves.some((c) => !translatedCurve(c, dir))) throw new FreeformShiftRejection(say('curved-push.edge-cannot-move'));
    const source = faceSurfaceFromJSON(faceSurfaceToJSON(face.surface), new Map());
    if (!ruled && !translatedSurface(source, dir)) throw new FreeformShiftRejection(say('curved-push.surface-cannot-move'));
    const base = loop.map((h) => h.vertex.position.clone());
    const { top, tops, edges, walls } = copyLoopUp(mesh, face, seed);
    // The source's corners stay where they were, now between a wall and the
    // face beside it. The trim tube each had from the face's edges (ADR-041(b))
    // goes with the trims to the copy. Where an imported patch-intersection
    // curve ends at the corner (it ends within that tube, ABC 00062345), the
    // tube is kept as the corner's own tolerance (ADR-126 D8), up to rule 35's
    // cap, and only where the corner then lies within it of each flat face at
    // it, as rule 35 asks of a corner with a tolerance of its own (an imported
    // corner beside a wall may stand 5e-6 off: ABC 0007-00074482).
    const tubesBefore = vertexTubes(mesh);
    for (const wall of walls) for (const h of mesh.getFaceHalfEdges(wall, 'outer')) h.paramTrim = undefined;
    const tubesAfter = vertexTubes(mesh);
    const lost = loop.filter((h) => (tubesBefore.get(h.vertex) ?? 0) > Math.max(tubesAfter.get(h.vertex) ?? 0, h.vertex.tol ?? 0) && endsPatchIntersection(mesh, h.vertex));
    const cap = lost.length > 0 ? capBeside(mesh, tops) : 0;
    const set = (distance: number): void => {
        const by = dir.clone().multiplyScalar(distance);
        tops.forEach((v, i) => v.position.copy(base[i]).add(by));
        edges.forEach((e, i) => setEdgeCurve(e, edgeCurveFromJSON(translatedCurve(curves[i], by)!)));
        top.surface = ruled ? makeQuadRuledSurface(mesh.getFaceHalfEdges(top, 'outer')) : translatedSurface(source, by)!;
        for (const wall of walls) {
            const hes: HalfEdge[] = mesh.getFaceHalfEdges(wall, 'outer');
            wall.surface = hes.every((x) => x.curve.type === 'line') ? { kind: 'planar' } : carriedWall(hes) ?? makeQuadRuledSurface(hes);
        }
    };
    set(seed);
    // Judged with the walls where the shift puts them.
    for (const h of lost) {
        const keep = Math.min(tubesBefore.get(h.vertex)!, cap);
        if (vertexTolerableOnFlatFaces(mesh, h.vertex, keep)) setVertexTolerance(h.vertex, keep);
    }
    return { face: top, walls, corners: tops, set };
}

/** The half-edges of `face`, loop by loop: the outline, then each hole. */
function faceLoops(mesh: HalfEdgeMesh, face: Face): HalfEdge[][] {
    return [mesh.getFaceHalfEdges(face, 'outer'), ...face.innerLoops.map((_, k) => mesh.getFaceHalfEdges(face, k))];
}

/**
 * The topology of a shift of `face`: a copy of its outline and of each hole,
 * the face moved onto them, and a wall per edge, built by
 * `extrudeFace` `seed` off the face (where the caller then puts it). Each
 * copy edge carries its source's (u, v) trim and tolerance, each copy
 * corner its source's; `edges[i]` is the copy of the `i`-th edge, the
 * outline's first and then each hole's, ending at `tops[i]`.
 * @internal
 */
export function copyLoopUp(mesh: HalfEdgeMesh, face: Face, seed: number): { top: Face; tops: Vertex[]; edges: HalfEdge[]; walls: Face[] } {
    const loops = faceLoops(mesh, face), loop = loops.flat();
    // The corner each edge starts at, by index: the one before it on its own loop.
    const from = loops.flatMap((l, k) => { const first = loops.slice(0, k).reduce((n, x) => n + x.length, 0); return l.map((_, i) => first + ((i + l.length - 1) % l.length)); });
    // A trimmed patch's edges carry their (u, v) trims, which a translate keeps,
    // and an imported edge or corner its tolerance (ADR-126), which it keeps too.
    const trims = loop.map((h) => h.paramTrim);
    const tols = loop.map((h) => h.tol);
    const cornerTols = loop.map((h) => h.vertex.tol);

    // `extrudeFace` builds the topology (a copy of the loop and a wall per
    // edge); the caller then puts the copy where it goes. It takes no
    // freeform face as a source, so the face is read as its loop meanwhile.
    const made: { topFace?: Face } = {};
    const was = face.surface;
    face.surface = { kind: 'planar' };
    let tops: Vertex[];
    try {
        tops = mesh.extrudeFace(face, Math.abs(seed), made);
    } catch (err) {
        face.surface = was;
        throw err;
    }
    const top = made.topFace ?? face;
    if (tops.length !== loop.length) throw new Error('beginFreeformShift: the copy has another number of corners');
    const topLoop = faceLoops(mesh, top).flat();
    // Two edges may join the same two corners (a face of two edges): each
    // copy is the one that runs the way its source runs, from `a` to `b`
    // (the copy keeps the face's sense). The copies are still straight here,
    // so where that does not tell them apart, by lying nearer its own source.
    // Matched by nearness alone, two straight copies tie, and the copy of
    // each edge could take the other's curve: the copy's loop then ran its
    // region the other way round in (u, v) (ABC 00068663, ABC 0007 00070148).
    const mids = loop.map((h) => sampleHalfEdgeUniform(h, 3)[1]);
    const taken = new Set<HalfEdge>();
    const edges = loop.map((_, i) => {
        const a = tops[from[i]];
        const b = tops[i];
        const all = topLoop.filter((x) => !taken.has(x) && ((x.vertex === b && x.twin?.vertex === a) || (x.vertex === a && x.twin?.vertex === b)));
        const along = all.filter((x) => x.vertex === b);
        const joins = along.length > 0 ? along : all;
        const e = joins.length > 1
            ? joins.reduce((p, q) => (sampleHalfEdgeUniform(q, 3)[1].distanceTo(mids[i]) < sampleHalfEdgeUniform(p, 3)[1].distanceTo(mids[i]) ? q : p))
            : joins[0];
        if (!e) throw new Error('beginFreeformShift: an edge of the copy is missing');
        taken.add(e);
        return e;
    });
    // Each copy edge takes its source's trim (reversed if it runs the other
    // way); a wall is no trimmed patch, so its edges carry none.
    edges.forEach((e, i) => { e.paramTrim = trims[i] && (e.vertex === tops[i] ? trims[i] : reverseParamTrim(trims[i]!)); });
    edges.forEach((e, i) => setEdgeTolerance(e, tols[i]));
    tops.forEach((v, i) => setVertexTolerance(v, cornerTols[i]));
    const walls = topLoop.map((h) => h.twin?.face).filter((w): w is Face => !!w && w !== top);
    return { top, tops, edges, walls };
}

/**
 * The wall between a curve carried on surfaces (a `patch-intersection`, …)
 * and its copy: the ruled face between them, as `extrudeFace` builds it.
 * `makeQuadRuledSurface` keeps such a quad flat (the seam of a cut), which
 * a wall swept out of the curve's plane is not: read as a plane, its
 * volume and its mesh disagree (fuzz hunt bucket d288001ffe, sixth cause).
 * `null` for any other quad, and for a flat one.
 * @internal
 */
export function carriedWall(hes: readonly HalfEdge[]): FaceSurface | null {
    if (hes.length !== 4) return null;
    for (const k of [0, 1]) {
        if (!isCarriedCurve(hes[k].curve) || !isCarriedCurve(hes[k + 2].curve)) continue;
        // A curve whose plane holds the push's direction sweeps a flat wall: `makeQuadRuledSurface`
        // keeps it planar, as before, which the exact carve reads (ABC 00062345's inward push).
        return wallIsFlat([...sampleHalfEdgeUniform(hes[k], 9), ...sampleHalfEdgeUniform(hes[k + 2], 9)]) ? null : { kind: 'ruled', railA: hes[k], railB: hes[k + 2] };
    }
    return null;
}

/** Whether the closed polyline `pts` lies within the linear tolerance of its (Newell) plane. */
function wallIsFlat(pts: readonly Vector3[]): boolean {
    const n = newellNormal(pts);
    const len = n.length();
    if (!(len > 0)) return false;
    n.divideScalar(len);
    const c = pts[0];
    return pts.every((p) => Math.abs(n.x * (p.x - c.x) + n.y * (p.y - c.y) + n.z * (p.z - c.z)) <= toleranceContext.linear);
}

/**
 * Whether {@link freeformSweep} has no sweep for `face` shifted along `by`
 * whatever its length: the face folds back over itself along the shift
 * (some of it faces along, some against), so the solid it sweeps would
 * overlap itself. Read before anything the sweep's length needs is measured.
 * @internal
 */
export function freeformSweepFolds(host: HalfEdgeMesh, face: Face, by: Vector3): boolean {
    return sweepable(face) && by.lengthSq() > 0 && foldsAlong(host, face, shiftDirection(host, face, by));
}

/**
 * The solid `face` sweeps when shifted by `by` into its solid (the pocket
 * an inward push carves): the face, its copy moved by `by`, and a wall
 * along each edge, as a closed shell of its own, faces outward; `null`
 * when the face cannot be shifted, or runs into itself on the way.
 * @internal
 */
export function freeformSweep(host: HalfEdgeMesh, face: Face, by: Vector3): HalfEdgeMesh | null {
    if (!sweepable(face) || !(by.lengthSq() > 0)) return null;
    by = shiftDirection(host, face, by).multiplyScalar(by.length());
    if (sweepsOverItself(host, face, by)) return null;
    const sheet = loneFace(host, face);
    const copy = sheet?.faces.get(face.id);
    if (!sheet || !copy) return null;
    // The sheet moved to the far end of the sweep, then shifted back to
    // where the face is: the shift's copy is the face, facing as it does,
    // and the open loop it leaves is the far end's.
    // A ruled face is read off its edges (its rails), which move with them.
    const far = copy.surface.kind === 'ruled' ? copy.surface : translatedSurface(copy.surface, by);
    if (!far) return null;
    const seen = new Set<unknown>();
    for (const h of sheet.getFaceHalfEdges(copy, 'all')) {
        if (seen.has(h.curve)) continue;
        const moved = translatedCurve(edgeCurveToJSON(h.curve), by);
        if (!moved) return null;
        setEdgeCurve(h, edgeCurveFromJSON(moved));
        seen.add(h.curve);
    }
    for (const v of sheet.vertices.values()) v.position.add(by);
    copy.surface = far;
    // The far cap runs the face's loop backward on the same vertices: each edge's trim, reversed.
    const capTrims = new Map<string, ReturnType<typeof reverseParamTrim>>();
    for (const h of sheet.getFaceHalfEdges(copy, 'all')) {
        if (h.paramTrim && h.twin) capTrims.set(`${h.vertex.id}>${h.twin.vertex.id}`, reverseParamTrim(h.paramTrim));
    }
    try {
        const [open, ...holes] = faceLoops(sheet, copy).map((l) => l[0].twin!);
        shiftFreeformFace(sheet, copy, by.clone().negate());
        if (open.face) return null;
        closeBottomFromNullFaceLoop(sheet, open, undefined, holes);
        const cap = open.face as Face | null; // the loop closed just above
        if (!cap) return null;
        cap.surface = far.kind === 'ruled' ? makeQuadRuledSurface(sheet.getFaceHalfEdges(cap, 'outer')) : flippedSurface(far);
        for (const h of sheet.getFaceHalfEdges(cap, 'all')) h.paramTrim = h.twin ? capTrims.get(`${h.twin.vertex.id}>${h.vertex.id}`) : undefined;
    } catch {
        return null;
    }
    return sweptVolumeIsPositive(sheet, host, face, by) ? sheet : null;
}

/**
 * Whether `sweep`, the solid `host`'s `face` swept by `by`, is wound outward.
 * A face carried along a straight shift sweeps the volume `-by · A`, `A` its vector area
 * (each point's side is outward, against the shift into the solid), and `A`
 * is its outline's alone (Stokes' theorem): read off the outline, no
 * surface is measured (37 s on ABC 00069097's thread face). Near zero, where
 * the outline's chords could tell it wrong, the shell's volume is measured.
 */
function sweptVolumeIsPositive(sweep: HalfEdgeMesh, host: HalfEdgeMesh, face: Face, by: Vector3): boolean {
    if (face.innerLoops.length > 0) return computeSignedVolume(sweep) > 0;
    const area = newellNormal(densifiedLoop(host, host.getFaceHalfEdges(face, 'outer')));
    const along = -area.dot(by);
    return Math.abs(along) > SHIFT_WALL_PLANE_ANGLE * area.length() * by.length() ? along > 0 : computeSignedVolume(sweep) > 0;
}

/**
 * Whether `face` is a freeform face a loose sheet push makes a slab of
 * ({@link freeformSheetSlab}): one {@link isShiftableFreeform} moves, or a
 * drawn rational bicubic patch (read as the untrimmed patch of itself).
 * @internal
 */
export function isLooseFreeformSheet(face: Face): boolean {
    return isShiftableFreeform(face) || face.surface.kind === 'rational-bezier-bicubic-patch';
}

/**
 * Push a loose freeform sheet `face` (no face across any of its edges)
 * into a slab: its back is closed by a copy of it facing the other way,
 * and the side `by` points to (the front, or the back) is shifted by `by`
 * as {@link shiftFreeformFace} shifts it, a wall along each edge. The
 * slab's thickness is `by`'s length along `by` (a rigid shift, decision 2026-11-18),
 * not along the face's own normals. Returns the face that stands for
 * `face` afterwards: the moved front, or `face` itself where the back
 * moved.
 * @throws {FreeformShiftRejection} as {@link shiftFreeformFace}; the mesh
 *   is then as it was.
 * @internal
 */
export function freeformSheetSlab(mesh: HalfEdgeMesh, face: Face, by: Vector3): Face {
    if (!isLooseFreeformSheet(face)) throw new FreeformShiftRejection(say('curved-push.not-freeform'));
    if (!(by.lengthSq() > 0)) throw new FreeformShiftRejection(say('curved-push.zero-distance'));
    const loop = mesh.getFaceHalfEdges(face, 'outer');
    if (mesh.getFaceHalfEdges(face, 'all').length !== loop.length) throw new FreeformShiftRejection(say('curved-push.has-holes'));
    const open = loop[0]?.twin;
    if (!open || open.face) throw new FreeformShiftRejection(say('curved-push.not-freeform'));
    const before = mesh.toJSON();
    try {
        // A drawn patch is the untrimmed patch of itself: as a trimmed patch it can face either way.
        if (face.surface.kind === 'rational-bezier-bicubic-patch') face.surface = { kind: 'trimmed-patch', patch: face.surface, reversed: false };
        // The back runs the face's loop backward on the same corners: each edge's trim, reversed.
        const backTrims = new Map<string, ReturnType<typeof reverseParamTrim>>();
        for (const h of loop) if (h.paramTrim && h.twin) backTrims.set(`${h.vertex.id}>${h.twin.vertex.id}`, reverseParamTrim(h.paramTrim));
        closeBottomFromNullFaceLoop(mesh, open);
        const back = open.face as Face | null; // the loop closed just above
        if (!back) throw new FreeformShiftRejection(say('curved-push.not-freeform'));
        back.surface = flippedSurface(faceSurfaceFromJSON(faceSurfaceToJSON(face.surface), new Map()));
        for (const h of mesh.getFaceHalfEdges(back, 'outer')) h.paramTrim = h.twin ? backTrims.get(`${h.twin.vertex.id}>${h.vertex.id}`) : undefined;
        // The side `by` points to moves; the other stays where the sheet was.
        // Each side faces out of the slab as it moves along its own front, so the shell is wound outward.
        const front = sheetFacing(mesh, face, by) >= 0;
        const moved = shiftFreeformFace(mesh, front ? face : back, by).face;
        return front ? moved : face;
    } catch (err) {
        mesh.fromJSON(before);
        throw err;
    }
}

/** The area-weighted cosine of `face`'s fill normals with `by` (its facing along `by`). */
function sheetFacing(mesh: HalfEdgeMesh, face: Face, by: Vector3): number {
    const fill = faceFillTriangles(mesh, face);
    if (!fill) return 0;
    let sum = 0;
    const a = new Vector3(), b = new Vector3(), c = new Vector3();
    for (let i = 0; i + 8 < fill.length; i += 9) {
        a.set(fill[i], fill[i + 1], fill[i + 2]);
        b.set(fill[i + 3], fill[i + 4], fill[i + 5]).sub(a);
        c.set(fill[i + 6], fill[i + 7], fill[i + 8]).sub(a);
        sum += b.cross(c).dot(by);
    }
    return sum;
}

/**
 * A copy of `host` holding `face` alone, its edges open; `null` if the face is lost.
 * @internal
 */
export function loneFace(host: HalfEdgeMesh, face: Face): HalfEdgeMesh | null {
    const sheet = new (host.constructor as new () => HalfEdgeMesh)();
    sheet.fromJSON(host.toJSON());
    sheet.deleteEntities(new Set([...sheet.faces.keys()].filter((id) => id !== face.id)));
    const kept = sheet.faces.get(face.id);
    if (!kept) return null;
    const keep = new Set<string>();
    for (const h of sheet.getFaceHalfEdges(kept, 'all')) {
        keep.add(h.id);
        if (h.twin) keep.add(h.twin.id);
        keep.add(h.vertex.id);
    }
    const loose = new Set<string>();
    for (const h of sheet.halfEdges.values()) if (!keep.has(h.id)) loose.add(h.id);
    for (const v of sheet.vertices.values()) if (!keep.has(v.id)) loose.add(v.id);
    if (loose.size > 0) sheet.deleteEntities(loose);
    return sheet;
}

/**
 * `surface` facing the other way: a trimmed patch with its side turned.
 * @internal
 */
export function flippedSurface(surface: FaceSurface): FaceSurface {
    if (surface.kind === 'trimmed-patch') return { ...surface, reversed: !surface.reversed };
    if (surface.kind === 'nurbs-surface-bicubic') return { kind: 'trimmed-patch', patch: surface, reversed: true };
    // A rail pair's side is read off which rail is first: swapped, it faces the other way.
    if (surface.kind === 'trimmed-rail') return { ...surface, rails: { railA: surface.rails.railB, railB: surface.rails.railA } };
    return surface;
}
