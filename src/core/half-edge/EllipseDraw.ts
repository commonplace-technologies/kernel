/**
 * ADR-107 slices 7 and 8 — drawing an ellipse edge: what Make Geometry does
 * with an ellipse guide, and what the Ellipse mode of the Circle tool
 * commits.
 *
 * - **A whole ellipse with no face under it** is a loose monogon, as a
 *   circle is (`makeCircleEdge`): one vertex at `P(startAngle)`, one
 *   self-loop ellipse edge, and the disc it bounds
 *   ({@link makeEllipseMonogon}).
 * - **On a face, wholly inside it and touching nothing**, it is one
 *   self-loop edge, as a circle is (`ImprintMonogon.attachMonogon`, the
 *   circle's own topology: the host gains a one-edge hole and the disc is
 *   its own face, ΔV = ΔE = ΔF = ΔH = +1).
 * - **Across the face's edges** it is imprinted by the general imprint
 *   (ADR-108 K7, `Imprint.imprint`): every edge it crosses is split at the
 *   crossing (K1, line × ellipse in closed form, curve × ellipse on the
 *   generic path) and the face is split along it. Where that draws nothing
 *   (an ellipse that only touches an edge), it is the loose monogon, so a
 *   gesture never draws nothing.
 * - **An elliptic arc** (a partial guide) is drawn between its two end
 *   vertices; on a face it is imprinted the same way, as a stretch.
 *
 * Every write is normalized by ADR-107 D5: an ellipse that is round is the
 * arc it is, and the caller draws a circle instead.
 *
 * Lazy: it imports the general imprint, so it is reached by a dynamic
 * import (the Circle tool's Ellipse mode, Make Geometry's lazy core).
 * @internal
 */
import { Vector3 } from '../math/linear';

import type { EllipseCurve } from './EdgeCurve';
import type { Face, HalfEdge, HalfEdgeMesh, Vertex } from './HalfEdgeMesh';
import { imprint, type ImprintCurve } from './Imprint';
import { attachMonogon } from './ImprintMonogon';
import { setEdgeCurve } from './RadialRingCore';
import { pointInFaceTrimmedTriState } from './PointLocation';
import { densifyLoop, newellNormal } from './ShortCurvedLoop';
import {
    ellipseCoordinates, ellipseMajorRadius, ellipseNormal, ellipseSegmentCount, isEllipseCollapsed,
    pointOnEllipse, pointOnEllipseAtAngle, tessellateEllipse,
} from '../math/EllipseMath';
import { TOLERANCES } from '../math/KernelTolerances';
import { planarityBand, relativeCoincidenceTolerance, scaleFor } from '../math/ScaleRelativeTolerance';
import { getPlanarityRel } from './useExactTopology';
import { TINY } from '../math/tolerances/basis';
import { drawFilledFromArrangement } from './FaceDetection';
import { hypot2 } from '../math/hypot';

/**
 * The same closed ellipse swept `+2π` (counter-clockwise about its own
 * normal `U × V`): when the sweep is negative, `V` is negated and the
 * start angle with it, which keeps every point and the `t = 0` point.
 * An open one is returned as it is.
 * @internal
 */
export function canonicalClosedEllipse(e: EllipseCurve): EllipseCurve {
    const closed = Math.abs(e.sweepAngle) >= 2 * Math.PI - TOLERANCES.ellipseFullSweep;
    if (!closed) return e;
    if (e.sweepAngle > 0) return { ...e, center: e.center.clone(), axisU: e.axisU.clone(), axisV: e.axisV.clone(), sweepAngle: 2 * Math.PI };
    return {
        type: 'ellipse',
        center: e.center.clone(),
        axisU: e.axisU.clone(),
        axisV: e.axisV.clone().negate(),
        startAngle: -e.startAngle,
        sweepAngle: 2 * Math.PI,
    };
}

/**
 * A whole ellipse with nothing under it: one vertex, one self-loop
 * ellipse edge and the disc it bounds, facing `U × V` (the
 * `makeCircleEdge` topology, ΔV = ΔE = ΔF = +1).
 * @internal
 */
export function makeEllipseMonogon(
    mesh: HalfEdgeMesh,
    ellipse: EllipseCurve,
): { vertex: Vertex; edge: HalfEdge; face: Face } {
    if (isEllipseCollapsed(ellipse)) throw new Error('makeEllipseMonogon: the ellipse has collapsed');
    const e = canonicalClosedEllipse(ellipse);
    const normal = ellipseNormal(e)!;
    const start = pointOnEllipse(e, 0);
    const radius = start.distanceTo(e.center);
    // The circle's topology, then the curve and the vertex made exact.
    const built = mesh.makeCircleEdge(e.center.clone(), radius, normal, start.clone().sub(e.center));
    const curve: EllipseCurve = { ...e, center: e.center.clone(), axisU: e.axisU.clone(), axisV: e.axisV.clone() };
    setEdgeCurve(built.edge, curve); // every use (ADR-110 D6)
    built.vertex.position.copy(start);
    mesh.spatialIndex.update({
        id: built.vertex.id, position: built.vertex.position, type: 'vertex',
    });
    mesh.syncCurvedEdgeIndex();
    return built;
}

/** A closed or open ellipse as the general imprint reads it. */
function imprintCurveOf(e: EllipseCurve): ImprintCurve {
    return { curve: e, start: pointOnEllipse(e, 0), end: pointOnEllipse(e, 1) };
}

/** Distance from the origin to the segment `a`–`b` (2D). */
function originToSegment(ax: number, ay: number, bx: number, by: number): number {
    const dx = bx - ax, dy = by - ay;
    const len2 = dx * dx + dy * dy;
    const t = len2 > 0 ? Math.max(0, Math.min(1, -(ax * dx + ay * dy) / len2)) : 0;
    return hypot2(ax + t * dx, ay + t * dy);
}

/**
 * The closed ellipse `e` as a one-edge island of `face` (the circle's
 * `imprintMonogon` topology), when the face is planar, the ellipse lies in
 * its plane, wholly inside it, and no boundary of the face comes within the
 * weld band of the ellipse or inside it; else `null`, the mesh untouched.
 * The ellipse is swept counter-clockwise about the face's normal so the
 * disc faces the face's way.
 */
function islandOf(mesh: HalfEdgeMesh, face: Face, e: EllipseCurve): HalfEdge | null {
    if (!face.outerLoop) return null;
    const outerEdges = mesh.getFaceHalfEdges(face, 'outer');
    const outerRing = densifyLoop(outerEdges);
    const major = ellipseMajorRadius(e);
    const scale = Math.max(scaleFor(outerRing), 2 * major);
    const band = planarityBand(scale, getPlanarityRel());
    const weld = relativeCoincidenceTolerance(scale);
    if (!mesh.isFaceOuterLoopPlanar(face, band)) return null;
    const hostN = outerEdges.length >= 3
        ? mesh.computePathNormal(outerEdges.map((h) => h.vertex))
        : newellNormal(outerRing).normalize();
    if (hostN.lengthSq() < 0.5) return null;
    const n = ellipseNormal(e);
    if (!n) return null;
    // Counter-clockwise about the host's normal: the disc faces its way.
    const oriented: EllipseCurve = n.dot(hostN) >= 0
        ? e
        : { ...e, axisV: e.axisV.clone().negate(), startAngle: -e.startAngle };
    const ring = tessellateEllipse(oriented, Math.max(64, ellipseSegmentCount(oriented, TOLERANCES.ellipseRoomRingRel * major)));
    const anchor = outerRing[0];
    for (const p of ring) {
        if (Math.abs(p.clone().sub(anchor).dot(hostN)) > band) return null;
        if (pointInFaceTrimmedTriState(mesh, p, face) !== 'inside') return null;
    }
    // No boundary of the face inside the ellipse or within the weld band of
    // it: pulled back to the source circle, every boundary segment stays
    // clear of the unit disc by the weld band (over the minor semi-axis).
    const minor = Math.abs(oriented.axisU.clone().cross(oriented.axisV).length()) / major;
    const clear = 1 + weld / Math.max(minor, TINY);
    const loops = [outerRing, ...face.innerLoops.map((_, i) => densifyLoop(mesh.getFaceHalfEdges(face, i)))];
    for (const loop of loops) {
        for (let i = 0; i < loop.length; i++) {
            const a = ellipseCoordinates(oriented, loop[i]);
            const b = ellipseCoordinates(oriented, loop[(i + 1) % loop.length]);
            if (!a || !b) return null;
            if (originToSegment(a.x, a.y, b.x, b.y) < clear) return null;
        }
    }
    const start = pointOnEllipse(oriented, 0);
    return attachMonogon(mesh, face, start, oriented, { kind: 'planar' }, oriented.center.clone()).discEdge;
}

/**
 * Commit a whole ellipse in the mesh's own frame: on `host`, a one-edge
 * island when it lies wholly inside the face clear of every edge, else the
 * general imprint (a split where it crosses the face's edges); with no
 * host, or when the imprint draws nothing, a loose monogon. Returns the
 * produced half-edges (for lineage stamping); never empty.
 * @internal
 */
export function commitEllipse(mesh: HalfEdgeMesh, host: Face | null, ellipse: EllipseCurve): HalfEdge[] {
    const e = canonicalClosedEllipse(ellipse);
    if (host) {
        const island = islandOf(mesh, host, e);
        if (island) {
            mesh.syncCurvedEdgeIndex();
            return [island];
        }
        const result = imprint(mesh, [imprintCurveOf(e)], [host]);
        if (result.edges.length > 0) return result.edges;
    }
    return [makeEllipseMonogon(mesh, e).edge];
}

/**
 * Commit an elliptic ARC (an open ellipse edge) between its end points,
 * in the mesh's own frame: imprinted on `host` when there is one, else
 * drawn between the two end vertices (`resolveVertex` welds each to what
 * is there). Returns the produced half-edges.
 * @internal
 */
export function commitEllipticArc(
    mesh: HalfEdgeMesh,
    host: Face | null,
    ellipse: EllipseCurve,
    resolveVertex: (p: Vector3) => Vertex,
): HalfEdge[] {
    if (host) {
        const result = imprint(mesh, [imprintCurveOf(ellipse)], [host]);
        if (result.edges.length > 0) return result.edges;
    }
    const v1 = resolveVertex(pointOnEllipseAtAngle(ellipse, ellipse.startAngle));
    const v2 = resolveVertex(pointOnEllipseAtAngle(ellipse, ellipse.startAngle + ellipse.sweepAngle));
    if (v1 === v2) return [];
    return drawFilledFromArrangement(mesh, () => [mesh.makeArcEdge(v1, v2, ellipse, false, true)], true);
}
