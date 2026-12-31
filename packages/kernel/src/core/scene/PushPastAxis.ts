/**
 * A round rod's wall pushed in to its axis (decisions 2026-12-23 and
 * 2026-12-24, kernel issue (#931)): the wall's offset toward its axis
 * shrinks the rod to nothing at its radius. A push of exactly the radius
 * stops at the axis and removes what the wall sweeps through: the whole
 * rod for a wall that runs all the way round, the wedge between the wall
 * and the axis for a wall that runs part of the way (a part whose whole
 * round side it is goes with it), as a flange pushed exactly to its back
 * is removed. A push past the axis is refused `too-far`, its one stop (`stops`)
 * the radius.
 * @module
 */
import { APPROXIMATION_REL, ANGULAR_RESOLUTION } from '../math/tolerances/basis';
import { RENDER_DEVIATION_REL } from '../math/tolerances/halfEdge';
import { Vector3 } from '../math/linear';
import * as libm from '../math/fdlibm';
import { addCurvedPolygonPrismShell } from '../half-edge/CuboidBuilder';
import { edgeDrawPolyline } from '../half-edge/CurvedEdgeGeometry';
import type { EdgeCurveJSON } from '../half-edge/EdgeCurve';
import { HalfEdgeMesh, type Face } from '../half-edge/HalfEdgeMesh';
import { computeSignedVolume } from '../half-edge/MeshValidator';
import { faceFrame } from '../half-edge/PlaneResolveFrames';
import { flatFaceNormal } from '../half-edge/FaceRegion';
import { patchOnCylinder } from '../half-edge/CylinderWallSweep';
import { densifiedLoop } from '../half-edge/FaceRegionLoop';
import { foldsAlong, shiftDirection } from '../half-edge/FreeformShift';
import { newellNormal } from '../half-edge/ShortCurvedLoop';
import { goesStraightOn } from './RoundPiecePast';

/**
 * A rod's wall: the axis of its cylinder (unit), a point on it, and the radius.
 * @internal
 */
export interface RodWall {
    readonly axis: Vector3;
    readonly origin: Vector3;
    readonly radius: number;
}

/**
 * The rod whose wall `face` is, when pushing it by `distance` (negative:
 * in) reaches its axis: `face` is a right circular cylinder's wall (a
 * `ruled` or `trimmed-rail` one, or a NURBS patch recognized as one)
 * facing away from its axis, whose sides lie on flat faces through the
 * axis or on walls of the same cylinder (not a rounded corner), or which
 * runs more than half a turn whatever its sides lie on (a knob with a
 * pointer), and the push is square to it. `atAxis` when
 * the push is the radius, within the approximation tolerance of it (the
 * push stops at the axis); else the push is past it. `null` when the push
 * stops short of the axis, or `face` is no such wall, or goes straight on
 * into its part before it gets there (a hub on a handle: `RoundPiecePast`).
 * @internal
 */
export function rodPushedToAxis(mesh: HalfEdgeMesh, face: Face, distance: number, shear?: Vector3): (RodWall & { atAxis: boolean }) | null {
    if (!(distance < 0) || (shear && shear.lengthSq() > 0)) return null;
    const rod = rodWall(mesh, face);
    if (!rod || !(endsOnItsAxis(mesh, face, rod) || pastHalfTurn(mesh, face, rod))) return null;
    const near = APPROXIMATION_REL * rod.radius;
    if (-distance < rod.radius - near) return null;
    if (!endsOnItsAxis(mesh, face, rod) && goesStraightOn(mesh, face, distance)) return null;
    return { ...rod, atAxis: -distance <= rod.radius + near };
}

/**
 * A hole's wall pushed past its axis (decision 2026-12-24, the hole's
 * sentence): `face` is a right circular cylinder's wall facing its axis that
 * runs more than half a turn but not all the way round (a groove round a
 * pin, a keyhole), and the push, square to it, goes farther toward the axis
 * than the radius. No shift moves such a wall: it is pushed by its
 * concentric offset, which closes up at the radius and goes no farther, so
 * the radius is the push's stop: the radius (positive, as such a push is),
 * else `null`. A wall of half a turn or less is shifted whole, and its push
 * has no end at the axis. A wall all the way round is read by
 * `closedBandAxisLimit`, and a push of the radius or less is left to the plan.
 * @internal
 */
export function holePushedPastAxis(mesh: HalfEdgeMesh, face: Face, distance: number, shear?: Vector3): number | null {
    if (!(distance > 0) || (shear && shear.lengthSq() > 0)) return null;
    const hole = holeWall(mesh, face);
    if (!hole) {
        // A bore held as a NURBS patch (ABC 0007-00077131) runs more than half a turn where its shift folds back.
        const patch = patchOnCylinder(mesh, face);
        if (!patch || patch.outward || distance <= patch.cylinder.radius * (1 + APPROXIMATION_REL)) return null;
        const out = newellNormal(densifiedLoop(mesh, mesh.getFaceHalfEdges(face, 'outer')));
        return out.lengthSq() > 0 && foldsAlong(mesh, face, shiftDirection(mesh, face, out)) ? patch.cylinder.radius : null;
    }
    if (!mesh.getFaceHalfEdges(face, 'outer').some((h) => h.curve.type === 'line')) return null;
    if (!pastHalfTurn(mesh, face, hole)) return null;
    return distance > hole.radius * (1 + APPROXIMATION_REL) ? hole.radius : null;
}

/**
 * Is `face` a rod's round side: its sides (straight edges along the axis)
 * lie on flat faces through the axis (a boss cut along its axis) or on
 * walls of the same cylinder (a rod's wall in several pieces), or it has
 * none (a wall all the way round)? A rounded corner or a tab's round end
 * meets flat faces tangent to it instead: its axis runs inside the part,
 * and it is no rod.
 */
function endsOnItsAxis(mesh: HalfEdgeMesh, face: Face, rod: RodWall): boolean {
    const near = APPROXIMATION_REL * rod.radius;
    for (const h of mesh.getFaceHalfEdges(face, 'outer')) {
        if (h.curve.type !== 'line') continue;
        const along = h.vertex.position.clone().sub(h.twin!.vertex.position);
        if (!(along.length() > 0) || Math.abs(Math.abs(along.normalize().dot(rod.axis)) - 1) > ANGULAR_RESOLUTION) continue;
        const other = h.twin?.face;
        if (!other) return false;
        if (other === face) continue;
        const n = flatFaceNormal(mesh, other);
        if (n) {
            if (Math.abs(n.clone().normalize().dot(rod.origin.clone().sub(h.vertex.position))) > near) return false;
            continue;
        }
        const wall = rodWall(mesh, other);
        if (!wall || Math.abs(wall.radius - rod.radius) > near || Math.abs(Math.abs(wall.axis.dot(rod.axis)) - 1) > ANGULAR_RESOLUTION) return false;
        const off = wall.origin.clone().sub(rod.origin);
        if (off.addScaledVector(rod.axis, -off.dot(rod.axis)).length() > near) return false;
    }
    return true;
}

/**
 * Does the wall run more than half a turn? Then no shift moves it: it is
 * pushed in by its concentric offset (`concentricWallPrism`), which
 * shrinks to nothing at the axis. A wall of half a turn or less is shifted
 * whole, and its push has no end at the axis.
 */
function pastHalfTurn(mesh: HalfEdgeMesh, face: Face, rod: RodWall): boolean {
    let turned = 0;
    for (const { curve } of mesh.getFaceHalfEdges(face, 'outer')) {
        if (curve.type === 'arc' && Math.abs(Math.abs(curve.normal.dot(rod.axis)) - 1) <= ANGULAR_RESOLUTION) turned += Math.abs(curve.sweepAngle);
    }
    // Both rims were counted.
    return turned / 2 > Math.PI + ANGULAR_RESOLUTION;
}

/** The cylinder `face` lies on when it faces its axis (a hole's wall), else `null`. */
function holeWall(mesh: HalfEdgeMesh, face: Face): RodWall | null {
    const frame = faceFrame(mesh, face);
    if (!frame || frame.kind !== 'cone' || Math.abs(frame.slope) > APPROXIMATION_REL || frame.front !== -1 || !(frame.radius > 0)) return null;
    return { axis: frame.axis.clone().normalize(), origin: frame.base.clone(), radius: frame.radius };
}

/** The cylinder `face` lies on when it faces away from its axis, else `null`. */
function rodWall(mesh: HalfEdgeMesh, face: Face): RodWall | null {
    const frame = faceFrame(mesh, face);
    if (frame) {
        if (frame.kind !== 'cone' || Math.abs(frame.slope) > APPROXIMATION_REL || frame.front !== 1 || !(frame.radius > 0)) return null;
        return { axis: frame.axis.clone().normalize(), origin: frame.base.clone(), radius: frame.radius };
    }
    const patch = patchOnCylinder(mesh, face);
    if (!patch?.outward) return null;
    const c = patch.cylinder;
    return { axis: c.axis.clone().normalize(), origin: c.origin.clone(), radius: c.radius };
}

/**
 * What the wall sweeps through on its way to the axis, as a closed solid:
 * the cylinder of the rod's radius between the wall's two rims for a wall
 * that runs all the way round, else the wedge between the wall and the
 * axis. `null` when the wall's rims are not circles square to the axis
 * (the wedge's flat caps would not meet them).
 * @internal
 */
export function rodSweepToAxis(mesh: HalfEdgeMesh, face: Face, rod: RodWall): HalfEdgeMesh | null {
    const { axis, origin, radius } = rod;
    const ref = new Vector3(1, 0, 0);
    if (Math.abs(ref.dot(axis)) > 0.9) ref.set(0, 1, 0);
    ref.addScaledVector(axis, -ref.dot(axis)).normalize();
    const side = new Vector3().crossVectors(axis, ref);
    const angleOf = (p: Vector3): number => {
        const q = p.clone().sub(origin);
        return libm.atan2(q.dot(side), q.dot(ref));
    };
    const near = APPROXIMATION_REL * radius;

    // The boundary sampled; the sides (straight runs along the axis to another face) bound a partial wall.
    const points: Vector3[] = [];
    const sides: number[] = [];
    for (const h of mesh.getFaceHalfEdges(face, 'outer')) {
        const run = edgeDrawPolyline(h, mesh);
        points.push(...run);
        if (h.curve.type !== 'line' || h.twin?.face === face) continue;
        const along = h.vertex.position.clone().sub(h.twin!.vertex.position);
        if (along.length() > 0 && Math.abs(Math.abs(along.normalize().dot(axis)) - 1) <= ANGULAR_RESOLUTION) sides.push(angleOf(h.vertex.position));
    }
    if (points.length < 3) return null;
    const heights = points.map((p) => p.clone().sub(origin).dot(axis));
    const low = Math.min(...heights);
    const high = Math.max(...heights);
    const height = high - low;
    if (!(height > near)) return null;
    // Rims square to the axis: every point on the wall lies on the cylinder, and on a rim or a side.
    for (let i = 0; i < points.length; i++) {
        const q = points[i].clone().sub(origin);
        const rho = q.addScaledVector(axis, -q.dot(axis)).length();
        if (Math.abs(rho - radius) > near) return null;
    }

    let start = 0;
    let sweep = 2 * Math.PI;
    if (sides.length > 0) {
        // The span is the way round from one side to the other that the rims run along.
        const angles = points.map(angleOf);
        const lo = Math.min(...sides);
        const hi = Math.max(...sides);
        if (hi - lo < ANGULAR_RESOLUTION) return null;
        const inside = angles.filter((a) => a > lo + ANGULAR_RESOLUTION && a < hi - ANGULAR_RESOLUTION).length;
        const outside = angles.filter((a) => a < lo - ANGULAR_RESOLUTION || a > hi + ANGULAR_RESOLUTION).length;
        if (inside > 0 && outside > 0) return null;
        [start, sweep] = outside > 0 ? [hi, 2 * Math.PI - (hi - lo)] : [lo, hi - lo];
        for (let i = 0; i < points.length; i++) {
            const h = heights[i];
            const a = angles[i];
            const onRim = Math.abs(h - low) <= near || Math.abs(h - high) <= near;
            const onSide = sides.some((s) => Math.min(Math.abs(a - s), 2 * Math.PI - Math.abs(a - s)) <= ANGULAR_RESOLUTION);
            if (!onRim && !onSide) return null;
        }
    } else if (!heights.every((h) => Math.abs(h - low) <= near || Math.abs(h - high) <= near)) return null;

    // The outline in the low rim's plane: the arc in pieces of at most a quarter turn (the builder
    // orients its outline by the polygon of its corners), then the axis for a wedge.
    const center = origin.clone().addScaledVector(axis, low);
    const pieces = Math.max(2, Math.ceil(sweep / (Math.PI / 2) - ANGULAR_RESOLUTION));
    const full = sweep >= 2 * Math.PI - ANGULAR_RESOLUTION;
    const at = (t: number): Vector3 => center.clone()
        .addScaledVector(ref, radius * libm.cos(t))
        .addScaledVector(side, radius * libm.sin(t));
    const corners: Vector3[] = [];
    const curves: EdgeCurveJSON[] = [];
    for (let k = 0; k < pieces; k++) {
        corners.push(at(start + (k * sweep) / pieces));
        curves.push({
            type: 'arc', center: center.toArray(), normal: axis.toArray(), radius,
            startAngle: start + (k * sweep) / pieces, sweepAngle: sweep / pieces, refAxis: ref.toArray(),
        });
    }
    if (!full) {
        corners.push(at(start + sweep));
        curves.push({ type: 'line' });
        corners.push(center);
        curves.push({ type: 'line' });
    }
    const expected = (sweep / 2) * radius * radius * height;
    for (const reverseWinding of [false, true]) {
        for (const signed of [height, -height]) {
            try {
                const m = new HalfEdgeMesh();
                addCurvedPolygonPrismShell(m, corners, curves, signed, { reverseWinding });
                const reach = Math.max(...[...m.vertices.values()].map((v) => v.position.clone().sub(center).dot(axis)));
                if (reach < height / 2) continue;
                // The volume is read off its chords: within their sag of the sweep.
                if (Math.abs(computeSignedVolume(m) / expected - 1) <= RENDER_DEVIATION_REL) return m;
            } catch {
                // That orientation does not close: try the next.
            }
        }
    }
    return null;
}
