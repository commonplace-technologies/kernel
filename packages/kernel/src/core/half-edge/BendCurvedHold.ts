/**
 * ADR-100 D5 / ADR-124 plan step 1, for flat faces: a flat face with a
 * curved edge (a cap with an arc side, a floor with a semicircular bay)
 * beside a kept-flat re-solve holds its plane, as a straight-edged face
 * does. It is held rigid, never fitted to a new plane, so it holds only
 * while every corner the bend moves on it stays in its plane and is the
 * end of straight edges only: its curves then stay where they are, and
 * only its straight sides lean. Anything else is still `curved-neighbor`.
 *
 * Pure: reads the mesh, writes nothing.
 */
import { Vector3 } from '../math/linear';
import type { Face, HalfEdge, HalfEdgeMesh, Vertex } from './HalfEdgeMesh';
import type { PlaneRate } from './PlaneResolve';
import { coneOf, coneRulingPlanes, recutCone } from './BendConeHold';
import { conicOf, cylinderOf, keepsLength, liftConic, liftPoint, type HeldCurve } from './CylinderHold';
import { isFaceOuterLoopPlanar } from './PointLocation';
import { sampleHalfEdgeUniform } from './EdgeTessellation';
import { newellNormal } from './ShortCurvedLoop';
import { TOLERANCES } from '../math/KernelTolerances';

/** Points taken along a curved edge for a flat face's plane and area, ends included. */
const CURVE_POINTS = 9;

const isCurved = (he: HalfEdge): boolean => !!he.curve && he.curve.type !== 'line';

/**
 * The unit normal of a `planar` or `ruled` face that has a curved edge on any loop
 * and lies flat (its corners and its curves in one plane), from its
 * outline with the curves sampled; `null` for any other face.
 * @internal
 */
export function flatCurvedNormal(mesh: HalfEdgeMesh, face: Face): Vector3 | null {
    // A quad is `ruled` (ADR-003) even when flat: a cap with an arc side.
    if (face.surface.kind !== 'planar' && face.surface.kind !== 'ruled') return null;
    if (!mesh.getFaceHalfEdges(face, 'all').some(isCurved)) return null;
    if (!isFaceOuterLoopPlanar(mesh, face, TOLERANCES.facePlanarity)) return null;
    const outline: Vector3[] = [];
    for (const he of mesh.getFaceHalfEdges(face, 'outer')) {
        const start = he.twin?.vertex ?? he.prev?.vertex;
        if (start) outline.push(start.position);
        outline.push(...curveInterior(mesh, he));
    }
    const n = newellNormal(outline);
    return n.lengthSq() > 0 ? n.normalize() : null;
}

/**
 * Points strictly inside a curved half-edge, in its direction; none for
 * a straight one.
 * @internal
 */
export function curveInterior(mesh: HalfEdgeMesh, he: HalfEdge): Vector3[] {
    return isCurved(he) ? sampleHalfEdgeUniform(he, CURVE_POINTS, mesh).slice(1, -1) : [];
}

/**
 * Does the flat curved face `face` (normal `n`) hold rigid where `at`
 * puts its corners? Every corner that moves more than `tol` must stay
 * within `tol` of the face's plane and be the end of no curved edge.
 * A corner in `split` (it becomes two) moves, wherever it goes.
 * @internal
 */
export function flatCurvedHolds(
    mesh: HalfEdgeMesh,
    face: Face,
    n: Vector3,
    at: (v: Vertex) => Vector3 | undefined,
    tol: number,
    split: ReadonlySet<Vertex> = new Set(),
): boolean {
    const outer = mesh.getFaceVertices(face, 'outer');
    if (outer.length === 0) return false;
    const c = n.dot(outer[0].position);
    for (const he of mesh.getFaceHalfEdges(face, 'all')) {
        for (const v of [he.vertex, he.twin?.vertex]) {
            if (!v) continue;
            const p = at(v);
            const moves = split.has(v) || (!!p && p.distanceTo(v.position) > tol);
            if (!moves) continue;
            if (isCurved(he)) return false;
            if (p && !split.has(v) && Math.abs(n.dot(p) - c) > tol) return false;
        }
    }
    return true;
}

/**
 * Does `at` take a corner of `face` (normal `n`) off its plane, past the
 * planarity band?
 * @internal
 */
export function leavesPlane(mesh: HalfEdgeMesh, face: Face, n: Vector3, at: (v: Vertex) => Vector3 | undefined): boolean {
    const outer = mesh.getFaceVertices(face, 'outer');
    if (outer.length === 0) return false;
    const c = n.dot(outer[0].position);
    for (const he of mesh.getFaceHalfEdges(face, 'all')) {
        const p = at(he.vertex);
        if (p && Math.abs(n.dot(p) - c) > TOLERANCES.facePlanarity) return true;
    }
    return false;
}

// ── ADR-124 plan step 1, cylinders: a corner slides along its ruling ──
//
// A flat face with a curved edge whose curves all border right circular
// cylinders may change plane in a kept-flat re-solve: each cylinder holds,
// a corner on it slides along its straight ruling (the wall stays the
// cylinder it was, so it stays developable), and each curve of the face
// becomes the section of its cylinder by the face's new plane: the rim
// lifted along the axis, an ellipse on the same parameter (as
// `CylinderHold` writes it). A cone, sphere, torus or patch beside the
// face is still refused: a plane cuts a cone in a conic whose parameter
// is not the circle's, so its rulings would not stay straight lines
// through the apex.

/**
 * Could the flat curved face `face` change plane by holding the cylinders
 * across its curves? Every curved edge is on its outer loop, is an arc or
 * an ellipse, and borders a right circular cylinder wall that `carried`
 * does not hold; the face has no holes.
 * @internal
 */
export function recutsOnCylinders(mesh: HalfEdgeMesh, face: Face, carried: ReadonlySet<Face>): boolean {
    if (face.innerLoops.length > 0) return false;
    let any = false;
    for (const he of mesh.getFaceHalfEdges(face, 'all')) {
        if (!isCurved(he)) continue;
        const wall = he.twin?.face;
        if (!wall || wall === face || carried.has(wall) || !conicOf(he.curve) || !(cylinderOf(mesh, wall) || coneOf(wall))) return false;
        any = true;
    }
    return any;
}

/**
 * The ruling through `v` on the cylinder wall `wall`, as two planes that
 * hold (rate 0): the wall's tangent plane at `v` and the plane through
 * its axis. `null` when `wall` is not a right circular cylinder or `v` is
 * not an end of one of its rims.
 * @internal
 */
export function rulingPlanes(mesh: HalfEdgeMesh, wall: Face, v: Vertex): PlaneRate[] | null {
    const cylinder = cylinderOf(mesh, wall);
    if (!cylinder) {
        const cone = coneOf(wall);
        return cone ? coneRulingPlanes(cone, v) : null;
    }
    if (wall.surface.kind !== 'ruled') return null;
    const { railA, railB } = wall.surface;
    const rail = [railA, railB].find((r) => r.vertex === v || r.twin?.vertex === v);
    const conic = rail ? conicOf(rail.curve) : null;
    if (!conic) return null;
    const { axis } = cylinder;
    const out = v.position.clone().sub(conic.center);
    out.addScaledVector(axis, -out.dot(axis));
    if (!(out.lengthSq() > 0)) return null;
    out.normalize();
    return [{ normal: out, rate: 0 }, { normal: new Vector3().crossVectors(axis, out).normalize(), rate: 0 }];
}

/**
 * A face's curves re-cut on their cylinders, and the walls that hold.
 * @internal
 */
export interface CylinderRecut {
    curves: HeldCurve[];
    walls: Set<Face>;
    /** Points inside each re-cut half-edge of the face, on its new curve. */
    interior: Map<HalfEdge, Vector3[]>;
}

/**
 * Re-cut the curves of the free flat face `face` on the plane
 * `n · x = c`, where `at` puts its corners (each must be where its
 * rim's lift puts it, within `tol`, and the plane must not reach the
 * wall's other rim). `null` when the cylinders cannot answer.
 * @internal
 */
export function recutRims(
    mesh: HalfEdgeMesh,
    face: Face,
    old: { n: Vector3; c: number },
    plane: { n: Vector3; c: number },
    at: (v: Vertex) => Vector3,
    tol: number,
): CylinderRecut | null {
    const out: CylinderRecut = { curves: [], walls: new Set(), interior: new Map() };
    for (const he of mesh.getFaceHalfEdges(face, 'outer')) {
        if (!isCurved(he)) continue;
        const wall = he.twin?.face;
        const conic = conicOf(he.curve);
        const cylinder = wall ? cylinderOf(mesh, wall) : null;
        const cone = wall && !cylinder ? coneOf(wall) : null;
        if (wall && conic && cone) {
            const cut = recutCone(mesh, he, cone, plane, at, tol);
            if (!cut) return null;
            out.curves.push({ halfEdgeId: he.id, curve: cut.curve, wall: cut.wall });
            out.walls.add(wall);
            out.interior.set(he, cut.interior);
            continue;
        }
        if (!wall || !conic || !cylinder || wall.surface.kind !== 'ruled') return null;
        const { axis } = cylinder;
        if (!(Math.abs(plane.n.dot(axis)) > Math.sqrt(TOLERANCES.planeResolveMinSinSq))) return null;
        const { railA, railB } = wall.surface;
        const other = conicOf((railA === he.twin ? railB : railA).curve);
        if (!other || !keepsLength(conic, other, axis, old.n, old.c, plane.n, plane.c)) return null;
        for (const v of [he.vertex, he.twin!.vertex]) {
            if (liftPoint(v.position, axis, plane.n, plane.c).distanceTo(at(v)) > tol) return null;
        }
        out.curves.push({ halfEdgeId: he.id, curve: liftConic(conic, axis, plane.n, plane.c) });
        out.walls.add(wall);
        out.interior.set(he, curveInterior(mesh, he).map((p) => liftPoint(p, axis, plane.n, plane.c)));
    }
    return out.curves.length > 0 ? out : null;
}

/**
 * Does a held cylinder wall follow its rims: every corner of it that
 * `at` moves (past `tol`) is an end of a half-edge `isRim` names?
 * @internal
 */
export function wallMovesOnlyRimEnds(
    mesh: HalfEdgeMesh,
    wall: Face,
    isRim: (he: HalfEdge) => boolean,
    at: (v: Vertex) => Vector3 | undefined,
    tol: number,
): boolean {
    const ends = new Set<Vertex>();
    for (const he of mesh.getFaceHalfEdges(wall, 'all')) {
        if (isRim(he) || (he.twin && isRim(he.twin))) { ends.add(he.vertex); if (he.twin) ends.add(he.twin.vertex); }
    }
    for (const v of mesh.getFaceVertices(wall, 'outer')) {
        const p = at(v);
        if (p && p.distanceTo(v.position) > tol && !ends.has(v)) return false;
    }
    return true;
}
