/**
 * A whole sphere or torus as the kernel's own revolved solid (ADR-131 D4,
 * ADR-028 R4): a circle turned about an axis, built by the Revolve's
 * exact walls, so each face is a `rational-bezier-bicubic-patch` a
 * quarter-turn wide, which Offset reads as a sphere or torus piece. A
 * sphere is a half circle from pole to pole (eight patches), a torus a
 * whole circle off the axis cut in four quarters (sixteen).
 */
import { Vector3 } from '../math/linear';
import { HalfEdgeMesh } from './HalfEdgeMesh';
import { normalizeArcBasis, type ArcCurve } from './EdgeCurve';
import { revolveOpenProfile, revolveProfileFaceted } from './Revolve';
import { exactRevolutionWalls, revolveStations, splitFaceProfile } from './RevolveExact';
import { splitProfileSegments, type ProfileSegment } from './RevolvePatch';
import { computeSignedVolume, validateMesh } from './MeshValidator';
import * as libm from '../math/fdlibm';

/**
 * The solid, in meters: a circle of `radius` whose center is `ring` from
 * `center` along `refAxis`, turned about the line through `center` along
 * `axis` (both unit, square to each other). `ring` 0 is a sphere.
 * @internal
 */
export interface RevolvedShellSpec {
    center: Vector3;
    axis: Vector3;
    refAxis: Vector3;
    ring: number;
    radius: number;
}

const QUARTER = Math.PI / 2;
const FULL = 2 * Math.PI;

/**
 * Build the solid into `mesh`, its meridian run one way or the other
 * (`reverse`), which decides which way the shell faces.
 */
function revolveInto(mesh: HalfEdgeMesh, s: RevolvedShellSpec, reverse: boolean): void {
    const e = s.refAxis, d = s.axis;
    const at = (r: number, z: number) => s.center.clone().addScaledVector(e, r).addScaledVector(d, z);
    const normal = e.clone().cross(d);
    const arc = (t0: number, sweep: number): ArcCurve => normalizeArcBasis({
        type: 'arc', center: at(s.ring, 0), normal: normal.clone(), radius: s.radius,
        startAngle: t0, sweepAngle: sweep, refAxis: e.clone(),
    });
    const axis = { origin: s.center.clone(), direction: d.clone() };
    const stations = revolveStations(FULL);
    if (s.ring === 0) {
        // A half circle from pole to pole on the `refAxis` side: an open chain that ends on the axis at both ends.
        const sign = reverse ? 1 : -1;
        const points = [at(0, -sign * s.radius), at(0, sign * s.radius)];
        const sp = splitProfileSegments(points, [arc(-sign * QUARTER, sign * Math.PI)], false, QUARTER);
        const verts = sp.points.map((p) => mesh.addVertex(p.clone()));
        const { sideFaces } = revolveOpenProfile(mesh, verts, axis, stations, FULL);
        const segs: ProfileSegment[] = sp.curves.map((curve, k) => ({ a: sp.points[k], b: sp.points[k + 1], curve }));
        exactRevolutionWalls(mesh, sideFaces, axis, FULL / stations, segs);
        return;
    }
    // The circle as four quarter arcs, a face of them, revolved.
    const sign = reverse ? -1 : 1;
    const angles = [0, 1, 2, 3].map((k) => sign * k * QUARTER);
    const points = angles.map((t) => at(s.ring + s.radius * libm.cos(t), s.radius * libm.sin(t)));
    const verts = [mesh.addVertex(points[0].clone())];
    for (let i = 1; i < points.length; i++) verts.push(mesh.makeEdgeVertex(verts[i - 1], points[i].clone()).vertex);
    const face = mesh.makeFaceEdge(verts[3], verts[0]).face;
    if (!face) throw new Error('the meridian circle did not close');
    for (let k = 0; k < 4; k++) {
        const h = mesh.findHalfEdge(verts[k], verts[(k + 1) % 4]);
        if (!h?.twin) throw new Error('the meridian circle lost an edge');
        h.curve = h.twin.curve = arc(angles[k], sign * QUARTER);
    }
    const segs = splitFaceProfile(mesh, face, QUARTER);
    const { sideFaces } = revolveProfileFaceted(mesh, face, axis, stations, FULL);
    exactRevolutionWalls(mesh, sideFaces, axis, FULL / stations, segs);
}

/**
 * Which way to run the meridian for an outward shell, found on a mesh of
 * its own, or null when it does not build valid and closed either way.
 * @internal
 */
export function trialRevolvedShell(s: RevolvedShellSpec): { reverse: boolean } | null {
    for (const reverse of [false, true]) {
        const alone = new HalfEdgeMesh();
        try { revolveInto(alone, s, reverse); } catch { return null; }
        if (computeSignedVolume(alone) < 0) continue;
        if (validateMesh(alone, '+1', { expectClosed: true }).length) return null;
        return { reverse };
    }
    return null;
}

/**
 * Build the solid into `mesh`, outward as {@link trialRevolvedShell} found.
 * @internal
 */
export function buildRevolvedShell(mesh: HalfEdgeMesh, s: RevolvedShellSpec, reverse: boolean): void {
    revolveInto(mesh, s, reverse);
}
