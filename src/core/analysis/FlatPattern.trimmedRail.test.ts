/**
 * ADR-106 Phase 4 — the flat pattern of a cut developable face.
 *
 * A `trimmed-rail` face carries its surface by value and used to have no
 * pattern. It is now developed through its rail view, so a sheet cut
 * along the curve it shares with another unrolls with the cut in it, and
 * so does a wall a Boolean cut.
 *
 * A development is an isometry: the flat piece has the face's own area.
 * The 3D area is read independently, by the kernel's surface quadrature.
 */
import { describe, it, expect, beforeAll } from 'vitest';
import { Vector2, Vector3 } from '../math/linear';
import { HalfEdgeMesh, type Face } from '../half-edge/HalfEdgeMesh';
import type { ArcCurve } from '../half-edge/EdgeCurve';
import { loadDevelopedArcEvaluator } from '../half-edge/DevelopedArcCore';
import { loadCurveIntersectionSolver } from '../math/CurveIntersection';
import { loadFaceIntersectionSolver } from '../math/FaceIntersection';
import { imprintIntersections } from '../half-edge/SurfaceIntersectionImprint';
import { TRIMMED_RAIL_IMPL } from '../half-edge/TrimmedRail';
import { IDENTITY_PLACE, tiltedPlace, type Place } from '../half-edge/SurfaceIntersectionEdge.testutil';
import { emptyRefitReport } from '../bsp/TrimmedRailRefit';
import { meshDifference } from '../bsp/MeshBoolean';
import { localBox, monogonHost } from '../bsp/TrimmedRailRefit.testutil';
import { flatPieceOfFace, modelStrain } from './FlatPattern';

beforeAll(async () => {
    await Promise.all([loadDevelopedArcEvaluator(), loadCurveIntersectionSolver(), loadFaceIntersectionSolver()]);
});

/** A four-sided face through four corners, drawn edge by edge. */
function quad(mesh: HalfEdgeMesh, pts: Vector3[]): Face {
    const vs = pts.map((p) => mesh.addVertex(p));
    for (let i = 0; i < 4; i++) mesh.makeFaceEdge(vs[i], vs[(i + 1) % 4]);
    return [...mesh.faces.values()].at(-1)!;
}

const polygonArea = (loop: readonly Vector2[]): number => {
    let a = 0;
    for (let i = 0; i < loop.length; i++) {
        const p = loop[i], q = loop[(i + 1) % loop.length];
        a += p.x * q.y - q.x * p.y;
    }
    return Math.abs(a / 2);
};

const PLACES: Array<{ name: string; P: Place; k: number }> = [
    { name: 'axis-aligned', P: IDENTITY_PLACE, k: 1 },
    { name: 'rotated, off-origin', P: tiltedPlace(1, 0.7, new Vector3(40, -25, 12)), k: 1 },
    { name: 'building scale, rotated, off-origin', P: tiltedPlace(25, 1.9, new Vector3(300, -200, 40)), k: 25 },
];

describe.each(PLACES)('flat pattern of a cut developable face — $name', ({ P, k }) => {
    it('a cylinder patch cut by a slanted sheet: each piece unrolls exactly, with the cut in its outline', () => {
        const mesh = new HalfEdgeMesh();
        const R = 3, H = 4;
        const dir = (x: number, y: number, z: number) => P(x, y, z).sub(P(0, 0, 0)).normalize();
        const arc = (z: number, start: number, sweep: number): ArcCurve => ({
            type: 'arc', center: P(0, 0, z), radius: R * k, normal: dir(0, 0, 1), refAxis: dir(1, 0, 0),
            startAngle: start, sweepAngle: sweep,
        });
        const a0 = mesh.addVertex(P(R, 0, 0)), a1 = mesh.addVertex(P(0, R, 0));
        const b1 = mesh.addVertex(P(0, R, H)), b0 = mesh.addVertex(P(R, 0, H));
        mesh.makeArcEdge(a0, a1, arc(0, 0, Math.PI / 2));
        mesh.makeFaceEdge(a1, b1);
        mesh.makeArcEdge(b1, b0, arc(H, Math.PI / 2, -Math.PI / 2));
        mesh.makeFaceEdge(b0, a0);
        const patch = [...mesh.faces.values()].at(-1)!;
        const whole = (Math.PI / 2) * R * H * k * k;

        const s = Math.SQRT1_2;
        const c = new Vector3(R * s, R * s, H / 2);
        const d1 = new Vector3(s, s, 0).multiplyScalar(2);
        const d2 = new Vector3(-s * 0.6, s * 0.6, 1).normalize().multiplyScalar(3);
        const at = (i: number, j: number) => {
            const q = c.clone().addScaledVector(d1, i).addScaledVector(d2, j);
            return P(q.x, q.y, q.z);
        };
        // The sheet is a face of the mesh too; Imprint Intersections cuts both.
        const sheet = quad(mesh, [at(-1, -1), at(1, -1), at(1, 1), at(-1, 1)]);
        const done = imprintIntersections(mesh, patch, sheet);
        const pieces = done.cut.find((c) => c.faceId === patch.id)!.pieces;
        expect(pieces).toHaveLength(2);
        let sum = 0;
        for (const piece of pieces) {
            const flat = flatPieceOfFace(mesh, piece);
            expect(typeof flat).toBe('object');
            if (typeof flat === 'string') return;
            expect(flat.kind).toBe('unrolled');
            expect(flat.exact).toBe(true);
            // The cut is a curve on the page too: many points, not four corners.
            expect(flat.loops[0].length).toBeGreaterThan(8);
            const area = polygonArea(flat.loops[0]);
            const onSurface = TRIMMED_RAIL_IMPL.area(mesh, piece)!;
            expect(Math.abs(area - onSurface)).toBeLessThan(2e-3 * onSurface);
            sum += area;
        }
        expect(Math.abs(sum - whole)).toBeLessThan(2e-3 * whole);
    });
});

describe('flat pattern of a wall a Boolean cut', () => {
    it('a cylinder notched through its rim now has a pattern, of the wall\'s own area', () => {
        const host = monogonHost('cylinder', { radius: 5, height: 8 });
        const box = localBox(host, new Vector3(3, -1.5, 4.8), new Vector3(7, 1.5, 10.4));
        const report = emptyRefitReport();
        const r = meshDifference(host.mesh, box, { refitCurvedFaces: true, refitReport: report });
        if (!r.ok) throw new Error('Boolean failed');
        const walls: Face[] = [...r.mesh.faces.values()].filter((f) => f.surface.kind === 'trimmed-rail');
        expect(walls).toHaveLength(1);
        const flat = flatPieceOfFace(r.mesh, walls[0]);
        expect(typeof flat).toBe('object');
        if (typeof flat === 'string') return;
        expect(flat.exact).toBe(true);
        const onSurface = TRIMMED_RAIL_IMPL.area(r.mesh, walls[0])!;
        const area = polygonArea(flat.loops[0]) - flat.loops.slice(1).reduce((x, l) => x + polygonArea(l), 0);
        expect(Math.abs(area - onSurface)).toBeLessThan(2e-3 * onSurface);
    });

    it('a twisted piece is still not developable, and says so', () => {
        const mesh = new HalfEdgeMesh();
        const a = quad(mesh, [new Vector3(-2, -2, 0), new Vector3(2, -2, 1.2), new Vector3(2, 2, -0.6), new Vector3(-2, 2, 1)]);
        const b = quad(mesh, [new Vector3(-3, 0.3, -3), new Vector3(3, -0.4, -3), new Vector3(3, 1.0, 3), new Vector3(-3, -0.8, 3)]);
        const pieces = imprintIntersections(mesh, a, b).cut.find((c) => c.faceId === a.id)!.pieces;
        expect(pieces).toHaveLength(2);
        for (const piece of pieces) expect(flatPieceOfFace(mesh, piece)).toBe('not-developable');
        // The strain overlay lists them refused, so it can mark them.
        const strain = modelStrain(mesh, {});
        for (const piece of pieces) {
            expect(strain.refused.has(piece.id)).toBe(true);
            expect(strain.exact.has(piece.id) || strain.fields.has(piece.id)).toBe(false);
        }
    });
});
