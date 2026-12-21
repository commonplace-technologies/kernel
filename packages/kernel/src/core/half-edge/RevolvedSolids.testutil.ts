/**
 * Closed solids of revolution built the way the Revolve tool builds them
 * (faceted ring, then `exactRevolutionWalls`, then the shell turned
 * outward): a cylinder, a sphere, a torus and a dome about the z axis. The
 * sphere's, torus's and dome's walls are exact rational patches (ADR-028
 * R4); the cylinder's is a ruled wall on arc rails. Shared by the ADR-118
 * classifier tests. Not shipped (`*.testutil.ts`).
 *
 * The profile helpers follow `RevolveOffset.test.ts`, about the z axis
 * only. Patch walls need `loadDevelopedArcEvaluator` and
 * `loadHostPatchImpl` loaded first.
 * @internal
 */
import { Matrix4, Vector3 } from '../math/linear';
import { HalfEdgeMesh } from './HalfEdgeMesh';
import { revolveOpenProfile, revolveProfileFaceted } from './Revolve';
import { exactRevolutionWalls, revolveStations, splitFaceProfile } from './RevolveExact';
import { splitProfileSegments, type ProfileCurve, type ProfileSegment } from './RevolvePatch';
import { normalizeArcBasis, type ArcCurve } from './EdgeCurve';
import { normalizeShellOrientation } from '../commands/ShellOrientationNormalizer';
import { carryGeometryWithVertices } from './CarryTransform';

/**
 * A point of the profile plane: radius from the z axis, height.
 * @internal
 */
export type RZ = readonly [number, number];
/**
 * A profile step: straight to `to`, or along the circle about `center` (counter-clockwise in `(r, z)` when `ccw`).
 * @internal
 */
export type Step = { to: RZ; center?: RZ; ccw?: boolean };

const AXIS = { origin: new Vector3(0, 0, 0), direction: new Vector3(0, 0, 1) };
const E = new Vector3(1, 0, 0);
const D = new Vector3(0, 0, 1);

const at = ([r, z]: RZ): Vector3 => new Vector3(r, 0, z);

function curveOf(from: RZ, s: Step): ProfileCurve | null {
    if (!s.center) return null;
    const [cr, cz] = s.center;
    const t0 = Math.atan2(from[1] - cz, from[0] - cr);
    const t1 = Math.atan2(s.to[1] - cz, s.to[0] - cr);
    let sweep = t1 - t0;
    if (s.ccw) { while (sweep <= 0) sweep += 2 * Math.PI; } else { while (sweep >= 0) sweep -= 2 * Math.PI; }
    const radius = Math.hypot(from[0] - cr, from[1] - cz);
    return normalizeArcBasis({
        type: 'arc', center: at(s.center), normal: E.clone().cross(D), radius, startAngle: t0, sweepAngle: sweep, refAxis: E.clone(),
    } satisfies ArcCurve);
}

function chain(start: RZ, steps: readonly Step[]) {
    const points = [at(start)];
    const curves: (ProfileCurve | null)[] = [];
    let from = start;
    for (const s of steps) {
        curves.push(curveOf(from, s));
        points.push(at(s.to));
        from = s.to;
    }
    return { points, curves };
}

const segmentsOf = (points: Vector3[], curves: (ProfileCurve | null)[]): ProfileSegment[] =>
    curves.map((curve, k) => ({ a: points[k], b: points[(k + 1) % points.length], curve }));

/**
 * An open profile from the axis back to the axis, revolved a full turn.
 * @internal
 */
export function revolveOpen(start: RZ, steps: readonly Step[]): HalfEdgeMesh {
    const mesh = new HalfEdgeMesh();
    const c = chain(start, steps);
    const sp = splitProfileSegments(c.points, c.curves, false, Math.PI / 2);
    const verts = sp.points.map((p) => mesh.addVertex(p.clone()));
    const sweep = 2 * Math.PI;
    const stations = revolveStations(sweep);
    const { sideFaces } = revolveOpenProfile(mesh, verts, AXIS, stations, sweep);
    exactRevolutionWalls(mesh, sideFaces, AXIS, sweep / stations, segmentsOf(sp.points, sp.curves));
    normalizeShellOrientation(mesh);
    return mesh;
}

/**
 * A closed profile face (off the axis) revolved a full turn.
 * @internal
 */
export function revolveClosed(start: RZ, steps: readonly Step[]): HalfEdgeMesh {
    const mesh = new HalfEdgeMesh();
    const c = chain(start, steps);
    c.points.pop();
    const v0 = mesh.addVertex(c.points[0].clone());
    let prev = v0;
    for (let i = 1; i < c.points.length; i++) prev = mesh.makeEdgeVertex(prev, c.points[i].clone()).vertex;
    const face = mesh.makeFaceEdge(prev, v0).face!;
    for (let k = 0; k < c.curves.length; k++) {
        const curve = c.curves[k];
        if (!curve) continue;
        const a = c.points[k], b = c.points[(k + 1) % c.points.length];
        // The vertices are clones of the chain's points: equal exactly.
        const h = mesh.getFaceHalfEdges(face, 'outer').find((x) =>
            (x.twin!.vertex.position.equals(a) && x.vertex.position.equals(b))
            || (x.twin!.vertex.position.equals(b) && x.vertex.position.equals(a)))!;
        h.curve = curve;
        h.twin!.curve = curve;
    }
    const segs = splitFaceProfile(mesh, face, Math.PI / 2);
    const sweep = 2 * Math.PI;
    const stations = revolveStations(sweep);
    const { sideFaces } = revolveProfileFaceted(mesh, face, AXIS, stations, sweep);
    exactRevolutionWalls(mesh, sideFaces, AXIS, sweep / stations, segs);
    normalizeShellOrientation(mesh);
    return mesh;
}

/**
 * A cylinder of radius `r` from `z = 0` to `h`.
 * @internal
 */
export const cylinder = (r: number, h: number): HalfEdgeMesh =>
    revolveOpen([0, 0], [{ to: [r, 0] }, { to: [r, h] }, { to: [0, h] }]);

/**
 * A sphere of radius `r` about the origin.
 * @internal
 */
export const sphere = (r: number): HalfEdgeMesh => revolveOpen([0, r], [{ to: [0, -r], center: [0, 0] }]);

/**
 * A hemisphere of radius `r` on the plane `z = 0` (a dome on its base disc).
 * @internal
 */
export const dome = (r: number): HalfEdgeMesh =>
    revolveOpen([0, 0], [{ to: [r, 0] }, { to: [0, r], center: [0, 0], ccw: true }]);

/**
 * A torus: tube radius `r` about the circle of radius `R` in `z = 0`.
 * @internal
 */
export const torus = (R: number, r: number): HalfEdgeMesh => revolveClosed([R + r, 0], [
    { to: [R, r], center: [R, 0], ccw: true },
    { to: [R - r, 0], center: [R, 0], ccw: true },
    { to: [R, -r], center: [R, 0], ccw: true },
    { to: [R + r, 0], center: [R, 0], ccw: true },
]);

/**
 * `mesh` turned about the y axis by `rotateY` (radians), then moved by
 * `translate`, its curves and surfaces carried with its vertices (as an
 * instance placement carries them). Changes and returns `mesh`.
 * @internal
 */
export function placed(mesh: HalfEdgeMesh, opts: { rotateY?: number; translate?: Vector3 }): HalfEdgeMesh {
    const m = new Matrix4().makeRotationY(opts.rotateY ?? 0);
    if (opts.translate) m.premultiply(new Matrix4().makeTranslation(opts.translate.x, opts.translate.y, opts.translate.z));
    for (const v of mesh.vertices.values()) v.position.applyMatrix4(m);
    carryGeometryWithVertices(mesh, new Set(mesh.vertices.keys()), m);
    return mesh;
}
