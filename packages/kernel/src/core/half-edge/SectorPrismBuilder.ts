/**
 * Sector prism — the round branch of the Cuboid gesture.
 *
 * The straight branch slides the segment of its first two picks sideways
 * into a rectangle and extrudes that (`addOrientedCuboidShell`). The round
 * branch swings the same segment about its far end: the first pick (the
 * rim point) traces an arc about the second (the center), and the region
 * it sweeps is a sector, a whole disc at a full turn. This file builds
 * the closed shell that sector makes when it is extruded along its
 * plane's normal: a cylinder, or a wedge of one.
 *
 * Topology:
 *   - a part turn: the base is `center → rim → (arc) → end → center`;
 *     the shell has the two caps, two flat walls (the radii raised) and
 *     the curved wall (the arc raised). Past {@link MAX_ARC_PIECE} the
 *     arc is laid as two or three edges, so the curved wall is that many
 *     faces;
 *   - a full turn: the base is a disc (`makeCircleEdge`), its one vertex
 *     on the rim point; the shell has two caps and one curved wall.
 *
 * Both are raised by `extrudeFace`, the bottom claimed by
 * `closeBottomFromNullFaceLoop`, as `addPolygonPrismShell` does.
 */
import { Vector3, type Matrix4 } from '../math/linear';
import type { HalfEdgeMesh, Face } from './HalfEdgeMesh';
import { closeBottomFromNullFaceLoop } from './CuboidBuilder';
import { normalizeArcBasis, type ArcCurve } from './EdgeCurve';
import { TOLERANCES } from '../math/KernelTolerances';
// Registers the face builders `HalfEdgeMesh`'s facade calls (`CurvedSurfaceBuildersCore.ts`).
import './CurvedSurfaceBuilders';
import { faceOnWireLoop } from './WireLoopFace';
import * as libm from '../math/fdlibm';

/**
 * A swept sector: the region the segment `center → rim` covers as it
 * turns by `sweep` radians about `normal` (right-handed). `sweep` is in
 * `(0, 2π]`; `2π` is the whole disc. `normal` is a unit vector, and is
 * also the direction a positive extrusion goes.
 * @internal
 */
export interface BaseSector {
    center: Vector3;
    rim: Vector3;
    normal: Vector3;
    sweep: number;
}

/**
 * The most one arc edge of a part-turn base turns. A sector past this is
 * laid as several arc edges (see {@link addSectorPrismShell}).
 * @internal
 */
export const MAX_ARC_PIECE = 0.75 * Math.PI;

/**
 * A full turn, to within this many radians, is a disc.
 * @internal
 */
export const FULL_TURN_TOLERANCE = TOLERANCES.retagFullCircleSweep;

/** @internal */
export function sectorRadius(sector: BaseSector): number {
    return sector.rim.distanceTo(sector.center);
}

/** @internal */
export function isFullTurn(sector: BaseSector): boolean {
    return sector.sweep >= 2 * Math.PI - FULL_TURN_TOLERANCE;
}

/**
 * The point at angle `t` radians along the sector's arc from its rim
 * point.
 * @internal
 */
export function sectorArcPoint(sector: BaseSector, t: number): Vector3 {
    const u = sector.rim.clone().sub(sector.center);
    const v = new Vector3().crossVectors(sector.normal, u);
    return sector.center.clone()
        .addScaledVector(u, libm.cos(t))
        .addScaledVector(v, libm.sin(t));
}

/**
 * The far end of the sector's arc.
 * @internal
 */
export function sectorEnd(sector: BaseSector): Vector3 {
    return sectorArcPoint(sector, sector.sweep);
}

/**
 * The sector's outline as a polyline for a preview: the arc in `segments`
 * steps, closed through the center for a part turn.
 * @internal
 */
export function sectorOutline(sector: BaseSector, segments = 48): Vector3[] {
    const steps = Math.max(2, Math.ceil(segments * sector.sweep / (2 * Math.PI)));
    const arc: Vector3[] = [];
    for (let i = 0; i <= steps; i++) arc.push(sectorArcPoint(sector, (sector.sweep * i) / steps));
    return isFullTurn(sector) ? arc : [sector.center.clone(), ...arc, sector.center.clone()];
}

/**
 * The signed distance of `point` from the sector's plane, along its
 * normal.
 * @internal
 */
export function sectorExtrusionDistance(sector: BaseSector, point: Vector3): number {
    return point.clone().sub(sector.center).dot(sector.normal);
}

/**
 * `sector` mapped through `m` (world → the active Context's frame). As
 * the straight branch maps its corners, the frame is taken to be rigid
 * (with a uniform scale at most): the normal is the image of the plane's
 * direction, and an extrusion distance is passed through unchanged.
 * @internal
 */
export function sectorToLocal(sector: BaseSector, m: Matrix4): BaseSector {
    const center = sector.center.clone().applyMatrix4(m);
    const rim = sector.rim.clone().applyMatrix4(m);
    const tip = sector.center.clone().add(sector.normal).applyMatrix4(m);
    return { center, rim, normal: tip.sub(center).normalize(), sweep: sector.sweep };
}

/**
 * Add the closed shell of `sector` extruded by `distance` along its
 * normal (signed: negative goes along `−normal`) to `mesh`. `apex` (a
 * part of a circle only): the corner the two straight edges run from, in
 * place of the center (the inside of a wedge's walls, {@link insetSector}).
 *
 * @returns the new faces.
 * @throws on a degenerate sector (zero radius or sweep) or distance.
 * @internal
 */
export function addSectorPrismShell(mesh: HalfEdgeMesh, sector: BaseSector, distance: number, apex?: Vector3): Face[] {
    const radius = sectorRadius(sector);
    if (!(radius > TOLERANCES.minExtrudeDistance)) throw new Error('addSectorPrismShell: zero radius');
    if (!(sector.sweep > FULL_TURN_TOLERANCE) || sector.sweep > 2 * Math.PI + FULL_TURN_TOLERANCE) {
        throw new Error(`addSectorPrismShell: sweep ${sector.sweep} is outside (0, 2π]`);
    }
    if (!(Math.abs(distance) > TOLERANCES.minExtrudeDistance)) {
        throw new Error(`addSectorPrismShell: degenerate extrusion distance ${distance}`);
    }

    // The base is wound so its own normal points the way the extrusion
    // goes, and `extrudeFace` is called with a positive distance. For a
    // negative extrusion the base is the same sector seen from the other
    // side: about `−normal` it runs from the arc's far end back to the
    // rim point.
    const n = sector.normal.clone().normalize();
    const forward = distance > 0;
    const end = sectorEnd(sector);
    const axis = forward ? n : n.clone().negate();
    const from = forward ? sector.rim : end;
    const to = forward ? end : sector.rim;

    const preExisting = new Set(mesh.faces.keys());
    let baseFace: Face;
    if (isFullTurn(sector)) {
        baseFace = mesh.makeCircleEdge(sector.center, radius, axis, sector.rim.clone().sub(sector.center)).face;
    } else {
        // The arc is laid as `pieces` edges, none turning more than
        // MAX_ARC_PIECE. `extrudeFace` and other readers take a loop's
        // direction from its corners; with one arc past a half turn the
        // corners `center, from, to` wind the other way round, and the
        // shell would be raised on the wrong side.
        const pieces = Math.ceil(sector.sweep / MAX_ARC_PIECE - FULL_TURN_TOLERANCE);
        const step = sector.sweep / pieces;
        const frame: BaseSector = { center: sector.center, rim: from, normal: axis, sweep: sector.sweep };
        // The outline is laid as loose wires and its face put on them
        // directly (`faceOnWireLoop`), as `addPolygonPrismShell` lays
        // a rectangle's: through face detection, a sector lying on a face
        // of a solid already in the mesh became a hole in that face, and
        // the face was raised in its place.
        const vCenter = mesh.addVertex((apex ?? sector.center).clone());
        let prev = mesh.makeEdgeVertex(vCenter, from.clone()).vertex;
        const corners = [vCenter, prev];
        for (let i = 1; i <= pieces; i++) {
            const arc: ArcCurve = normalizeArcBasis({
                type: 'arc',
                center: sector.center.clone(),
                normal: axis,
                radius,
                startAngle: 0,
                sweepAngle: step,
                refAxis: prev.position.clone().sub(sector.center).normalize(),
            });
            const next = mesh.addVertex(i === pieces ? to.clone() : sectorArcPoint(frame, step * i));
            mesh.makeArcEdge(prev, next, arc, /* skipFaceDetection */ true);
            corners.push(next);
            prev = next;
        }
        mesh.makeFaceEdge(prev, vCenter, /* skipFaceDetection */ true);
        baseFace = faceOnWireLoop(mesh, corners, 'addSectorPrismShell');
    }

    const twin = baseFace.outerLoop?.twin;
    if (!twin) throw new Error('addSectorPrismShell: base face has no outer-loop twin');
    mesh.extrudeFace(baseFace, Math.abs(distance));
    closeBottomFromNullFaceLoop(mesh, twin);
    return [...mesh.faces.values()].filter((f) => !preExisting.has(f.id));
}

/**
 * The inside of a wedge's walls `inset` thick: the arc `inset` in from the
 * sector's, between the two straight sides moved `inset` in, which meet
 * at `apex` (on the wedge's bisector; past a half turn, behind the
 * center). Null for a whole circle, or where the walls leave no room.
 * @internal
 */
export function insetSector(sector: BaseSector, inset: number): { sector: BaseSector; apex: Vector3 } | null {
    if (isFullTurn(sector)) return null;
    const rho = sectorRadius(sector) - inset;
    const half = sector.sweep / 2;
    // The straight sides meet `inset / sin(half)` from the center: inside the inner arc, or no room.
    if (!(rho > 0) || !(inset / libm.sin(half) < rho * (1 - FULL_TURN_TOLERANCE))) return null;
    const n = sector.normal.clone().normalize();
    const u = sector.rim.clone().sub(sector.center).normalize();
    const v = new Vector3().crossVectors(n, u);
    const start = libm.asin(inset / rho);
    const sweep = sector.sweep - 2 * start;
    if (!(sweep > FULL_TURN_TOLERANCE)) return null;
    const rim = sector.center.clone()
        .addScaledVector(u, rho * libm.cos(start))
        .addScaledVector(v, rho * libm.sin(start));
    const apex = sector.center.clone()
        .addScaledVector(u, inset / libm.tan(half))
        .addScaledVector(v, inset);
    return { sector: { center: sector.center.clone(), rim, normal: n, sweep }, apex };
}
