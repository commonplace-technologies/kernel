/**
 * The sealed hollow of a solid of revolution whose
 * corners the plane solve cannot keep, built as the full turn of its
 * offset profile. Ground truth: the copy's corner circle where the
 * offset surfaces meet, every copied patch on the offset sphere or torus,
 * and the wall's volume in closed form (on the tessellation, to 1 %).
 */
import { describe, it, expect, beforeAll } from 'vitest';
import { Vector3 } from '../math/linear';
import { HalfEdgeMesh, type Face } from './HalfEdgeMesh';
import { validateMesh } from './MeshValidator';
import { revolveOpenProfile, revolveProfileFaceted } from './Revolve';
import { exactRevolutionWalls, revolveStations, splitFaceProfile } from './RevolveExact';
import { splitProfileSegments } from './RevolvePatch';
import { halfEdgeToMeshGL } from './MeshGLConverter';
import { normalizeArcBasis, type ArcCurve } from './EdgeCurve';
import { pointOnRationalBezierBicubic } from '../math/RationalBezierSurfaceMath';
import { loadDevelopedArcEvaluator } from './DevelopedArcCore';
import { loadHostPatchImpl } from './HostPatchCore';
import { normalizeShellOrientation } from '../commands/ShellOrientationNormalizer';
import { offsetWall, planOffsetWall } from './OffsetWall';
// (Loads the arrangement: a loop the edge closes is filled from it, ADR-080 W23.)
import '../arrangement/ArrangementFaceSync';

beforeAll(async () => {
    await loadDevelopedArcEvaluator();
    await loadHostPatchImpl();
});

const AXIS = { origin: new Vector3(), direction: new Vector3(0, 0, 1) };
const R = 2;

/** A hemisphere of radius 2 on a flat disc. */
function dome(sweep = 2 * Math.PI): HalfEdgeMesh {
    const mesh = new HalfEdgeMesh();
    const sp = splitProfileSegments(
        [new Vector3(0, 0, R), new Vector3(R, 0, 0), new Vector3(0, 0, 0)],
        [normalizeArcBasis({ type: 'arc', center: new Vector3(), normal: new Vector3(0, -1, 0), radius: R, startAngle: Math.PI / 2, sweepAngle: -Math.PI / 2, refAxis: new Vector3(1, 0, 0) }), null],
        false,
        Math.PI / 2,
    );
    const verts = sp.points.map((p) => mesh.addVertex(p.clone()));
    const stations = revolveStations(sweep);
    const { sideFaces } = revolveOpenProfile(mesh, verts, AXIS, stations, sweep);
    exactRevolutionWalls(mesh, sideFaces, AXIS, sweep / stations, sp.curves.map((curve, k) => ({ a: sp.points[k], b: sp.points[k + 1], curve })));
    normalizeShellOrientation(mesh);
    return mesh;
}

/** A ring whose section is a D: the cylinder r = 3 between z = ±1, rounded outward by the half circle of radius 1 about (3, 0), as two quarters. */
function dRing(): HalfEdgeMesh {
    const mesh = new HalfEdgeMesh();
    const p = (r: number, z: number) => new Vector3(r, 0, z);
    const pts = [p(3, -1), p(3, 1), p(4, 0)];
    const v0 = mesh.addVertex(pts[0]);
    const v1 = mesh.makeEdgeVertex(v0, pts[1]).vertex;
    const v2 = mesh.makeEdgeVertex(v1, pts[2]).vertex;
    const face = mesh.makeFaceEdge(v2, v0).face!;
    // The two quarter circles about (3, 0): (3, 1) to (4, 0), and (4, 0) to (3, −1).
    const quarter = (from: Vector3, to: Vector3): ArcCurve => {
        const c = p(3, 0);
        const ref = from.clone().sub(c).normalize();
        const turn = Math.sign(ref.clone().cross(to.clone().sub(c)).dot(new Vector3(0, 1, 0))) || 1;
        return normalizeArcBasis({ type: 'arc', center: c, normal: new Vector3(0, turn, 0), radius: 1, startAngle: 0, sweepAngle: Math.PI / 2, refAxis: ref });
    };
    for (const [a, b] of [[pts[1], pts[2]], [pts[2], pts[0]]]) {
        const h = mesh.getFaceHalfEdges(face, 'outer').find((x) =>
            (x.twin!.vertex.position.distanceTo(a) < 1e-12 && x.vertex.position.distanceTo(b) < 1e-12)
            || (x.twin!.vertex.position.distanceTo(b) < 1e-12 && x.vertex.position.distanceTo(a) < 1e-12))!;
        h.curve = quarter(a, b);
        h.twin!.curve = h.curve;
    }
    const segs = splitFaceProfile(mesh, face, Math.PI / 2);
    const stations = revolveStations(2 * Math.PI);
    const { sideFaces } = revolveProfileFaceted(mesh, face, AXIS, stations, 2 * Math.PI);
    exactRevolutionWalls(mesh, sideFaces, AXIS, (2 * Math.PI) / stations, segs);
    normalizeShellOrientation(mesh);
    return mesh;
}

/** The signed volume of the tessellation. */
function volume(mesh: HalfEdgeMesh): number {
    const g = halfEdgeToMeshGL(mesh, 1);
    const p = g.vertProperties, np = g.numProp, t = g.triVerts;
    let v = 0;
    for (let i = 0; i < t.length; i += 3) {
        const a = t[i] * np, b = t[i + 1] * np, c = t[i + 2] * np;
        v += (p[a] * (p[b + 1] * p[c + 2] - p[b + 2] * p[c + 1])
            - p[a + 1] * (p[b] * p[c + 2] - p[b + 2] * p[c])
            + p[a + 2] * (p[b] * p[c + 1] - p[b + 1] * p[c])) / 6;
    }
    return v;
}
const relErr = (got: number, want: number) => Math.abs(got - want) / Math.abs(want);
/** The hemisphere's volume. */
const DOME = (2 / 3) * Math.PI * R ** 3;
/** The cap of the ball of radius `r` above the plane `h` below its top: `π h² (3r − h) / 3`. */
const cap = (r: number, h: number) => (Math.PI * h * h * (3 * r - h)) / 3;

function expectOnSphere(faces: readonly Face[], r: number): void {
    let n = 0;
    for (const f of faces) {
        if (f.surface.kind !== 'rational-bezier-bicubic-patch') continue;
        const s = { type: 'rational-bezier-bicubic' as const, controls: f.surface.controls, weights: f.surface.weights };
        for (const u of [0, 0.3, 1]) for (const v of [0, 0.6, 1]) {
            expect(Math.abs(pointOnRationalBezierBicubic(s, u, v).length() - r)).toBeLessThan(1e-9);
            n++;
        }
    }
    expect(n).toBeGreaterThan(0);
}

describe('the sealed hollow of a solid of revolution', () => {
    it('a dome takes a wall inside: the sphere of radius 1.8 meets the base raised 0.2 on its circle', () => {
        const mesh = dome();
        const plan = planOffsetWall(mesh, [...mesh.faces.values()]);
        expect(plan.revolved).toBeDefined();
        expect(plan.min!.t).toBeCloseTo(-R / 2, 6);
        const { copies } = offsetWall(mesh, [...mesh.faces.values()], -0.2);
        expect(validateMesh(mesh, '+1', { expectClosed: true })).toEqual([]);
        expectOnSphere(copies, R - 0.2);
        const rim = Math.sqrt((R - 0.2) ** 2 - 0.2 ** 2);
        expect(copies.some((f) => mesh.getFaceVertices(f).some((v) => Math.abs(Math.hypot(v.position.x, v.position.y) - rim) < 1e-9 && Math.abs(v.position.z - 0.2) < 1e-9))).toBe(true);
        // The cavity faces it: the wall is the dome less the cap above z = 0.2.
        expect(relErr(volume(mesh), DOME - cap(R - 0.2, R - 0.4))).toBeLessThan(1e-2);
    });

    it('a dome takes a wall outside: the originals face the hollow', () => {
        const mesh = dome();
        const { copies } = offsetWall(mesh, [...mesh.faces.values()], 0.2);
        expect(validateMesh(mesh, '+1', { expectClosed: true })).toEqual([]);
        expectOnSphere(copies, R + 0.2);
        expect(relErr(volume(mesh), cap(R + 0.2, R + 0.4) - DOME)).toBeLessThan(1e-2);
    });

    it('a ring with a round side: its section shrinks to the segment of the circle beyond the moved wall', () => {
        const mesh = dRing();
        const { copies } = offsetWall(mesh, [...mesh.faces.values()], -0.2);
        expect(validateMesh(mesh, '+1', { expectClosed: true })).toEqual([]);
        expect(copies.length).toBeGreaterThan(0);
        // The segment of the circle of radius 0.8 beyond the chord 0.2 from its center, turned about the axis.
        const rr = 0.8, a = 0.2;
        const th = 2 * Math.acos(a / rr);
        const area = (rr * rr / 2) * (th - Math.sin(th));
        const centroid = (4 * rr * Math.sin(th / 2) ** 3) / (3 * (th - Math.sin(th)));
        // Pappus for the D: a half disc whose centroid is 4/(3π) out from (3, 0).
        const ring = (Math.PI / 2) * 2 * Math.PI * (3 + 4 / (3 * Math.PI));
        expect(relErr(volume(mesh), ring - area * 2 * Math.PI * (3 + centroid))).toBeLessThan(1e-2);
    });

    // Until 2026-12-27 a half turn kept the refusal. Its end caps are
    // read now, and its copy is the full turn cut at them (built and
    // measured in the revolved sphere-or-torus limitation's regression).
    it('a half turn plans with its end caps: one plane through the axis, the solid behind it', () => {
        const mesh = dome(Math.PI);
        const plan = planOffsetWall(mesh, [...mesh.faces.values()]);
        expect(plan.revolved?.ends?.within).toBe('both');
        expect(plan.revolved?.ends?.planes.length).toBe(1);
    });
});
