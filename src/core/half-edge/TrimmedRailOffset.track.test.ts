/**
 * ADR-106 Phase 5 — Offset of a curved wall whose edge is shared with
 * another curved wall EXTENDS that neighbor (decision, 2026-10-04).
 * The wall moves to its offset surface; the neighbor keeps its surface,
 * and the edge between them becomes the curve the moved wall and the
 * neighbor share. No face is added.
 *
 * The solid: a cylinder (R 5) with a thinner one (r 1.5) subtracted
 * through its wall, both walls kept curved (Phase 3). Offsetting the big
 * wall by `d` puts it on radius `R + d` and lengthens or shortens the
 * tunnel; offsetting the tunnel's wall (outward from the solid, i.e. into
 * the hole) shrinks the hole. Ground truth is the two cylinders'
 * equations: distance from each axis, in three frames.
 */
import { beforeAll, describe, expect, it } from 'vitest';
import { Matrix4, Vector3 } from '../math/linear';
import type { Face, HalfEdge, HalfEdgeMesh } from './HalfEdgeMesh';
import { validateMesh } from './MeshValidator';
import { loadDevelopedArcEvaluator } from './DevelopedArcCore';
import { tessellateHalfEdge } from './EdgeTessellation';
import { trimmedRailImplOrNull } from './TrimmedRailCore';
import { monogonHost, type RefitHost } from '../bsp/TrimmedRailRefit.testutil';
import { meshDifference } from '../bsp/MeshBoolean';
import { emptyRefitReport } from '../bsp/TrimmedRailRefit';

beforeAll(async () => { await loadDevelopedArcEvaluator(); });

const T = 120_000;
const offsetOp = () => trimmedRailImplOrNull()!.offset;

interface Frame { name: string; k: number; tilt: number; origin: Vector3 }
const FRAMES: Frame[] = [
    { name: 'axis-aligned', k: 1, tilt: 0, origin: new Vector3() },
    { name: 'rotated, off-origin', k: 1, tilt: 0.7, origin: new Vector3(40, -25, 12) },
    { name: 'building scale, rotated, off-origin', k: 25, tilt: 1.9, origin: new Vector3(300, -200, 40) },
];

const curveEdges = (mesh: HalfEdgeMesh): HalfEdge[] => {
    const seen = new Set<HalfEdge>();
    const out: HalfEdge[] = [];
    for (const h of mesh.halfEdges.values()) {
        if (h.curve.type !== 'surface-intersection' || seen.has(h) || !h.twin) continue;
        seen.add(h);
        seen.add(h.twin);
        out.push(h);
    }
    return out;
};

/** Distance of a world point from a host's axis, less `radius`. */
function offCylinder(host: RefitHost, p: Vector3, radius: number): number {
    const q = p.clone().applyMatrix4(new Matrix4().copy(host.frame).invert());
    return Math.hypot(q.x, q.y) - radius;
}

describe.each(FRAMES)('Offset extends a curved neighbor — $name', (frame) => {
    const spin = new Vector3(1, 2, 3).normalize();
    const D = (x: number, y: number, z: number) => new Vector3(x, y, z).applyAxisAngle(spin, frame.tilt);
    const P = (x: number, y: number, z: number) => D(x, y, z).multiplyScalar(frame.k).add(frame.origin);
    const scale = 16 * frame.k + frame.origin.length();
    const exact = 1e-9 * scale;
    const R = 5 * frame.k, r = 1.5 * frame.k;

    function solid(): { mesh: HalfEdgeMesh; big: RefitHost; small: RefitHost; wall: Face; tunnel: Face } {
        const big = monogonHost('big', { radius: R, height: 8 * frame.k, center: P(0, 0, 0), axis: D(0, 0, 1) });
        const small = monogonHost('small', { radius: r, height: 16 * frame.k, center: P(-8, 0.4, 4.2), axis: D(1, 0, 0) });
        const res = meshDifference(big.mesh, small.mesh, { refitCurvedFaces: true, refitReport: emptyRefitReport() });
        if (!res.ok) throw new Error(`Boolean failed: ${res.reason}`);
        const mesh = res.mesh;
        const curved = [...mesh.faces.values()].filter((f) => f.surface.kind === 'trimmed-rail');
        expect(curved).toHaveLength(2);
        // The big wall carries the two mouths as holes.
        const wall = curved.find((f) => f.innerLoops.length === 2)!;
        const tunnel = curved.find((f) => f !== wall)!;
        return { mesh, big, small, wall, tunnel };
    }

    /** Every point of every shared curve is on the big wall at `bigR` and on the tunnel at `smallR`. */
    function expectCurvesOn(mesh: HalfEdgeMesh, big: RefitHost, small: RefitHost, bigR: number, smallR: number): void {
        const edges = curveEdges(mesh);
        expect(edges.length).toBeGreaterThanOrEqual(4);
        for (const h of edges) {
            for (const p of [h.vertex.position, ...tessellateHalfEdge(h, 1e-4 * frame.k, mesh)]) {
                expect(Math.abs(offCylinder(big, p, bigR))).toBeLessThan(exact);
                expect(Math.abs(offCylinder(small, p, smallR))).toBeLessThan(exact);
            }
        }
    }

    it.each([0.3, -0.3])('the big wall by %f: on radius R + d, the tunnel follows on its own surface, no face added', (f) => {
        const { mesh, big, small, wall } = solid();
        const faces = mesh.faces.size;
        const d = f * frame.k;
        offsetOp().offset(mesh, wall, d);
        expect(mesh.faces.size).toBe(faces);
        expect(validateMesh(mesh, '+1', { expectClosed: true })).toEqual([]);
        expectCurvesOn(mesh, big, small, R + d, r);
        // The wall's whole boundary is on the new radius.
        for (const h of mesh.getFaceHalfEdges(wall, 'all')) {
            expect(Math.abs(offCylinder(big, h.vertex.position, R + d))).toBeLessThan(exact);
        }
    }, T);

    it('the big wall pushed out past where the tunnel ends: the tunnel grows along its rulings (2026-10-05)', () => {
        // The tunnel is 16 long, so on radius R + 4 = 9 its mouths are past
        // its own rails: its surface reaches along its rulings to meet them.
        const { mesh, big, small, wall, tunnel } = solid();
        const faces = mesh.faces.size;
        const d = 4 * frame.k;
        expect(offsetOp().plan(mesh, wall, d).kind).toBe('offset');
        offsetOp().offset(mesh, wall, d);
        expect(mesh.faces.size).toBe(faces);
        expect(validateMesh(mesh, '+1', { expectClosed: true })).toEqual([]);
        expectCurvesOn(mesh, big, small, R + d, r);
        for (const h of mesh.getFaceHalfEdges(tunnel, 'all')) {
            for (const p of tessellateHalfEdge(h, 1e-4 * frame.k, mesh)) expect(Math.abs(offCylinder(small, p, r))).toBeLessThan(exact);
        }
    }, T);

    it('the big wall pushed in stops before the tunnel pinches apart (radius R − d = 0.4 + r)', () => {
        // The tunnel's axis is 0.4 from the wall's: pushed in by d, the wall
        // meets the tunnel's side tangentially at d = R − 0.4 − r, and past
        // it each mouth splits in two. A chart that spans the split there
        // was taken on a check at its middle and moved the limit past it.
        const { mesh, wall } = solid();
        const pinch = R - 0.4 * frame.k - r;
        const limits = offsetOp().dragLimits(mesh, wall);
        expect(limits.toBack).toBeLessThanOrEqual(pinch * (1 + 1e-9));
        expect(limits.toBack).toBeGreaterThan(0.99 * pinch);
    }, T);

    it('the tunnel wall by 0.2, outward (into the hole): the holes shrink to radius r − 0.2', () => {
        const { mesh, big, small, tunnel } = solid();
        const faces = mesh.faces.size;
        // The tunnel's front normal points into the hole (out of the solid):
        // a positive offset makes the hole narrower.
        const d = 0.2 * frame.k;
        offsetOp().offset(mesh, tunnel, d);
        expect(mesh.faces.size).toBe(faces);
        expect(validateMesh(mesh, '+1', { expectClosed: true })).toEqual([]);
        expectCurvesOn(mesh, big, small, R, r - d);
    }, T);

    it('the live drag: setOffset moves the cap and the curves to any distance, and back', () => {
        const { mesh, big, small, wall } = solid();
        offsetOp().offset(mesh, wall, 0, undefined, { check: false });
        for (const f of [0.15, 0.4, -0.2, 0]) {
            expect(offsetOp().setOffset(wall, f * frame.k)).toBe(true);
            expect(validateMesh(mesh, '+1', { expectClosed: true })).toEqual([]);
            expectCurvesOn(mesh, big, small, R + f * frame.k, r);
        }
    }, T);
});

