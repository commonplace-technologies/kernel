/**
 * ADR-124 Q1 (decision 2026-10-29) — a flat face tilted on a cylinder
 * holds the cylinder.
 *
 * A Rotate or Scale that turns a flat face out of its plane, where the
 * face meets right circular cylinders along its arcs, keeps every face
 * beside it where it is: the face takes its new plane, and its rim is
 * where that plane cuts them. On a cylinder that is an ellipse, written
 * exactly: the lift of the rim arc along the axis onto the new plane,
 * which keeps the arc's own parameter (`EllipseCurve`'s `θ` is the
 * source circle's), so the wall's rulings stay straight up the axis and
 * the wall stays the cylinder it was. Each corner of the face slides
 * along its one other edge to the new plane, so a flat face beside it
 * (the back of a half cylinder) keeps its plane too.
 *
 * Moving the cylinder with the face instead (the rim stays a circle, the
 * wall becomes ruled) is the plain transform, and `Tab` offers it.
 *
 * What this does not answer returns `null`, and the plain transform
 * stands: a cone, a sphere or a torus beside the face (a plane cuts a
 * cone in a conic whose parameter is not the circle's; ADR-124 leaves
 * them to the plain transform), an arc whose other side is flat, a face
 * with a hole, a corner with more than one other edge or a curved one, a
 * corner whose edge does not reach the new plane before its far end, and
 * a gesture that does not tilt the face.
 *
 * Pure kernel: reads the mesh and changes nothing.
 */
import { Matrix3, Vector3, type Matrix4 } from '../math/linear';
import type { Face, HalfEdge, HalfEdgeMesh, Vertex } from './HalfEdgeMesh';
import { isArc, type EdgeCurve, type EllipseCurve } from './EdgeCurve';
import type { FaceSurface } from './FaceSurface';
import { collectVertexRing } from './VertexRing';
import { ellipseFromArc, ellipseNormal, normalizeConic } from '../math/EllipseMath';
import { setEdgeCurve } from './RadialRingCore';
import { TOLERANCES } from '../math/KernelTolerances';
import * as libm from '../math/fdlibm';

/** Two directions closer than this (`1 − |cos|`) are one direction. */
const SAME_DIRECTION = TOLERANCES.planeResolveAgreement;
/** A corner may not slide within this fraction of its edge's far end. */
const COLLAPSED_EDGE = TOLERANCES.planeResolveCollapse;
/** A slid corner this far (relative to the face's size) off its lifted rim is off it. */
const ON_RIM = TOLERANCES.facePlanarity;

/**
 * An edge's new curve, by one of its half-edges' ids on the mesh it was
 * planned on.
 * @internal
 */
export interface HeldCurve {
    halfEdgeId: string;
    curve: EdgeCurve;
    /** The wall the curve's rim lies on, held by value (a cone: `BendConeHold`). Absent when the wall keeps its surface. */
    wall?: { faceId: string; surface: FaceSurface };
}

/**
 * What holding the cylinders does: where each corner of the tilted face
 * goes, and the ellipses its rim becomes.
 * @internal
 */
export interface CylinderHoldPlan {
    /** The tilted face. */
    faceId: string;
    /** The cylinder walls held. */
    wallIds: readonly string[];
    /** Where every corner of the face goes (fresh vectors, by vertex id). */
    positions: Map<string, Vector3>;
    /** The rim's new curves, written after the corners move ({@link applyHeldCurves}). */
    curves: readonly HeldCurve[];
}

/** The one face whose corners are exactly `moved`, or null. */
function movedFace(mesh: HalfEdgeMesh, moved: ReadonlySet<Vertex>): Face | null {
    let found: Face | null = null;
    const seen = new Set<Face>();
    for (const v of moved) {
        for (const h of collectVertexRing(v, mesh.halfEdges.size + 1, 'CylinderHold.movedFace')) {
            for (const face of [h.face, h.twin?.face]) {
                if (!face || seen.has(face)) continue;
                seen.add(face);
                const corners = new Set(mesh.getFaceVertices(face, 'outer'));
                if (corners.size !== moved.size || [...moved].some((u) => !corners.has(u))) continue;
                if (found) return null;
                found = face;
            }
        }
    }
    return found;
}

/**
 * Lift `w` (a vector in the rim circle's plane) along `axis` onto the
 * plane of unit normal `n`.
 */
function lift(w: Vector3, axis: Vector3, n: Vector3): Vector3 {
    return w.clone().addScaledVector(axis, -n.dot(w) / n.dot(axis));
}

/**
 * An arc or an ellipse as an ellipse (an arc exactly, on its own parameter), or null.
 * @internal
 */
export function conicOf(curve: EdgeCurve | undefined): EllipseCurve | null {
    if (!curve) return null;
    if (isArc(curve)) return ellipseFromArc(curve);
    return curve.type === 'ellipse' ? curve : null;
}

/** `w` with its component along the unit `axis` removed. */
const across = (w: Vector3, axis: Vector3): Vector3 => w.clone().addScaledVector(axis, -w.dot(axis));

/**
 * The right circular cylinder a wall is: a ruled face between two rails,
 * each a circle or a plane section of one cylinder (an arc, or an ellipse
 * a hold left), its rulings straight and along the axis. `null` for any
 * other face (a cone, a twisted or slid wall, a patch).
 * @internal
 */
export function cylinderOf(mesh: HalfEdgeMesh, wall: Face): { axis: Vector3; radius: number } | null {
    if (wall.surface.kind !== 'ruled' || wall.innerLoops.length > 0) return null;
    const { railA, railB } = wall.surface;
    const a = conicOf(railA.curve), b = conicOf(railB.curve);
    if (!a || !b) return null;
    const axis = b.center.clone().sub(a.center);
    const height = axis.length();
    if (!(height > 0)) return null;
    axis.divideScalar(height);
    let radius = -1;
    for (const e of [a, b]) {
        const u = across(e.axisU, axis), v = across(e.axisV, axis);
        const ru = u.length(), rv = v.length();
        if (radius < 0) radius = ru;
        const tol = ON_RIM * Math.max(radius, height);
        if (Math.abs(ru - radius) > tol || Math.abs(rv - radius) > tol || Math.abs(u.dot(v)) > tol * radius) return null;
    }
    if (!(radius > 0)) return null;
    // Every ruling runs along the axis.
    const loop = mesh.getFaceHalfEdges(wall, 'outer');
    for (const he of loop) {
        if (he === railA || he === railB) continue;
        if (he.curve && he.curve.type !== 'line') return null;
        const d = he.vertex.position.clone().sub(he.twin!.vertex.position);
        const len = d.length();
        if (!(len > 0) || 1 - Math.abs(d.dot(axis)) / len > SAME_DIRECTION) return null;
    }
    return { axis, radius };
}

/**
 * The plane of a flat face whose edges are straight, arcs or ellipses,
 * or null. Its unit normal faces the way the face does.
 */
function facePlane(mesh: HalfEdgeMesh, face: Face, loop: readonly HalfEdge[]): Vector3 | null {
    if (face.surface.kind !== 'planar') return null;
    let n: Vector3 | null = null;
    for (const he of loop) {
        if (!he.curve || he.curve.type === 'line') continue;
        const e = conicOf(he.curve);
        if (!e) return null;
        const m = ellipseNormal(e);
        if (!m) return null;
        if (!n) n = m;
        else if (1 - Math.abs(n.dot(m)) > SAME_DIRECTION) return null;
    }
    const corners = loop.map((he) => he.vertex.position);
    const newell = mesh.computePathNormal(mesh.getFaceVertices(face, 'outer'));
    if (!n) {
        if (corners.length < 3 || !(newell.lengthSq() > 0)) return null;
        n = newell.clone().normalize();
    } else if (newell.lengthSq() > 0 && newell.dot(n) < 0) {
        n = n.clone().negate();
    }
    const c = n.dot(corners[0]);
    let size = 0;
    for (const p of corners) size = Math.max(size, p.distanceTo(corners[0]));
    for (const p of corners) if (Math.abs(n.dot(p) - c) > ON_RIM * Math.max(size, 1)) return null;
    return n;
}

/**
 * Whether the plane `n · x = c` stays on the side of rim `other` that the
 * plane `n0 · x = c0` was, by a length along the axis, at every ruling of
 * `rim` (an arc or ellipse on the cylinder of unit `axis`). The gap along
 * a ruling is affine in `cos θ, sin θ`, so its least value over the rim's
 * span is at an end or at the one turning point inside it.
 * @internal
 */
export function keepsLength(
    rim: EllipseCurve, other: EllipseCurve, axis: Vector3,
    n0: Vector3, c0: number, n: Vector3, c: number,
): boolean {
    const m = ellipseNormal(other);
    if (!m) return false;
    const cm = m.dot(other.center);
    // Height of a plane along the axis line through `x`.
    const height = (pn: Vector3, pc: number, x: Vector3): number => (pc - pn.dot(x)) / pn.dot(axis);
    const gap = (pn: Vector3, pc: number, x: Vector3): number => height(pn, pc, x) - height(m, cm, x);
    const at = (th: number): Vector3 => rim.center.clone()
        .addScaledVector(rim.axisU, libm.cos(th)).addScaledVector(rim.axisV, libm.sin(th));
    const side = Math.sign(gap(n0, c0, at(rim.startAngle)));
    if (side === 0) return false;
    // gap(θ) = a + b cos θ + d sin θ for the new plane.
    const a = gap(n, c, rim.center);
    const b = gap(n, c, rim.center.clone().add(rim.axisU)) - a;
    const d = gap(n, c, rim.center.clone().add(rim.axisV)) - a;
    const angles = [rim.startAngle, rim.startAngle + rim.sweepAngle];
    const low = libm.atan2(d, b) + Math.PI;
    const lo = Math.min(angles[0], angles[1]), hi = Math.max(angles[0], angles[1]);
    for (let k = Math.ceil((lo - low) / (2 * Math.PI)); low + 2 * Math.PI * k <= hi; k++) angles.push(low + 2 * Math.PI * k);
    const span = Math.abs(gap(n0, c0, at(rim.startAngle)));
    for (const th of angles) {
        if (!(side * (a + b * libm.cos(th) + d * libm.sin(th)) > COLLAPSED_EDGE * Math.max(span, rim.axisU.length()))) return false;
    }
    return true;
}

/**
 * Plan the hold for a gesture taking each vertex of `targets` where it
 * says by the affine `matrix`. `null` when the gesture is not a tilt of
 * one flat face on a cylinder, or holding the cylinder cannot answer it.
 * @internal
 */
export function planCylinderHold(
    mesh: HalfEdgeMesh,
    targets: ReadonlyMap<string, Vector3>,
    matrix: Matrix4,
): CylinderHoldPlan | null {
    const moved = new Set<Vertex>();
    for (const id of targets.keys()) {
        const v = mesh.vertices.get(id);
        if (!v) return null;
        moved.add(v);
    }
    if (moved.size === 0) return null;
    const face = movedFace(mesh, moved);
    if (!face || face.innerLoops.length > 0) return null;
    // The face's plane before and after: the gesture's image of it.
    const loop = mesh.getFaceHalfEdges(face, 'outer');
    const plane = facePlane(mesh, face, loop);
    if (!plane) return null;
    const anchor = loop[0].vertex.position;
    const oldN = plane;
    const newN = oldN.clone().applyMatrix3(new Matrix3().getNormalMatrix(matrix));
    if (!(newN.lengthSq() > 0)) return null;
    newN.normalize();
    // Not a tilt: the plain transform stands (a slide or a turn makes the
    // wall ruled, a lift along the axis keeps it a cylinder).
    if (!(1 - Math.abs(newN.dot(oldN)) > SAME_DIRECTION)) return null;
    const newC = newN.dot(anchor.clone().applyMatrix4(matrix));

    // The rim: every edge straight, or an arc on a held cylinder.
    const curves: HeldCurve[] = [];
    const walls = new Set<Face>();
    const lifted = new Map<Vertex, Vector3>();
    let size = 0;
    for (const he of loop) size = Math.max(size, he.vertex.position.distanceTo(anchor));
    for (const he of loop) {
        if (!he.curve || he.curve.type === 'line') continue;
        const conic = conicOf(he.curve);
        if (!conic) return null;
        const wall = he.twin?.face;
        if (!wall) return null;
        const cylinder = cylinderOf(mesh, wall);
        if (!cylinder) return null;
        const { axis } = cylinder;
        if (!(Math.abs(newN.dot(axis)) > Math.sqrt(TOLERANCES.planeResolveMinSinSq))) return null;
        // The wall keeps a length along every ruling: the new plane does
        // not reach its other rim.
        const { railA, railB } = wall.surface as { railA: HalfEdge; railB: HalfEdge };
        const other = conicOf((railA === he.twin ? railB : railA).curve);
        if (!other || !keepsLength(conic, other, axis, oldN, oldN.dot(anchor), newN, newC)) return null;
        const ellipse = liftConic(conic, axis, newN, newC);
        curves.push({ halfEdgeId: he.id, curve: ellipse });
        walls.add(wall);
        // Where the lift puts the arc's ends (each corner must agree).
        const start = he.twin!.vertex, end = he.vertex;
        lifted.set(start, liftPoint(start.position, axis, newN, newC));
        lifted.set(end, liftPoint(end.position, axis, newN, newC));
    }
    if (walls.size === 0) return null;

    // Each corner slides along its one other edge to the new plane.
    const positions = new Map<string, Vector3>();
    const bound = mesh.halfEdges.size + 1;
    const onFace = new Set<HalfEdge>();
    for (const he of loop) { onFace.add(he); if (he.twin) onFace.add(he.twin); }
    for (const v of moved) {
        const others = collectVertexRing(v, bound, 'CylinderHold.corner').filter((h) => !onFace.has(h));
        if (others.length !== 1) return null;
        const edge = others[0];
        if (edge.curve && edge.curve.type !== 'line') return null;
        const far = edge.vertex.position;
        const d = far.clone().sub(v.position);
        const along = newN.dot(d);
        if (!(Math.abs(along) > Math.sqrt(TOLERANCES.planeResolveMinSinSq) * d.length())) return null;
        const t = (newC - newN.dot(v.position)) / along;
        if (!(t < 1 - COLLAPSED_EDGE)) return null;
        const p = v.position.clone().addScaledVector(d, t);
        const rim = lifted.get(v);
        if (rim && rim.distanceTo(p) > ON_RIM * Math.max(size, 1)) return null;
        positions.set(v.id, p);
    }
    return { faceId: face.id, wallIds: [...walls].map((w) => w.id), positions, curves };
}

/**
 * A rim lifted along `axis` onto the plane `n · x = c`: an ellipse on the
 * same parameter (a circle, written as the arc it is, when the plane is
 * square to the axis).
 * @internal
 */
export function liftConic(e: EllipseCurve, axis: Vector3, n: Vector3, c: number): EdgeCurve {
    return normalizeConic({
        type: 'ellipse',
        center: liftPoint(e.center, axis, n, c),
        axisU: lift(e.axisU, axis, n),
        axisV: lift(e.axisV, axis, n),
        startAngle: e.startAngle,
        sweepAngle: e.sweepAngle,
    });
}

/**
 * `p` lifted along `axis` onto the plane `n · x = c`.
 * @internal
 */
export function liftPoint(p: Vector3, axis: Vector3, n: Vector3, c: number): Vector3 {
    return p.clone().addScaledVector(axis, (c - n.dot(p)) / n.dot(axis));
}

/**
 * Write a hold's rim curves, after its corners have moved. A curve whose
 * half-edge is gone is skipped.
 * @internal
 */
export function applyHeldCurves(mesh: HalfEdgeMesh, curves: readonly HeldCurve[] | undefined): void {
    if (!curves) return;
    for (const { halfEdgeId, curve, wall } of curves) {
        const he = mesh.halfEdges.get(halfEdgeId);
        if (he) setEdgeCurve(he, curve);
        const face = wall ? mesh.faces.get(wall.faceId) : undefined;
        if (face && wall) {
            face.surface = wall.surface;
            face.isSimpleCache = null;
            mesh.reindexFace(face);
        }
    }
}
