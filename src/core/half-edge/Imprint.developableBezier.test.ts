/**
 * Imprint Intersections on `developable-bezier` faces (ADR-009: the face
 * Loft's Tab "Developable" reading and Make Developable build).
 *
 * Every face × face curve on such a face used to be clipped away: the
 * curved-face containment test read every point of a `developable-bezier`
 * face as outside (it accepted `ruled` only), so the verb refused with
 * `surface-kind-unsupported` while the same sheets read as `ruled` cut
 * fine. A developable-bezier face is the same bilinear ruling between its
 * two rails, located the same way.
 *
 * "On a surface" is read by closest-point projection onto the face's rail
 * pair, never by asking the solver that placed the point.
 */
import { describe, it, expect, beforeAll } from 'vitest';
import { Vector3 } from '../math/linear';
import { HalfEdgeMesh, type Face } from './HalfEdgeMesh';
import type { BezierCurve } from './EdgeCurve';
import { validateMesh } from './MeshValidator';
import { loadDevelopedArcEvaluator } from './DevelopedArcCore';
import { loadCurveIntersectionSolver } from '../math/CurveIntersection';
import { loadFaceIntersectionSolver } from '../math/FaceIntersection';
import { loadCurvedSurfaceBuilders } from './CurvedSurfaceBuildersCore';
import { intersectAndImprint } from './Imprint';
import { prepareFaceTrimmedTriState } from './PointLocation';
import { railPairOfFace } from './SurfaceIntersectionImprint';
import { projectToRailPair, railPairPoint, type RailPairValue } from '../math/RailPairSurface';
import { tessellateHalfEdge } from './EdgeTessellation';
import { developabilityCertificate } from '../analysis/DevelopabilityCertificate';

beforeAll(async () => {
    await Promise.all([
        loadDevelopedArcEvaluator(), loadCurveIntersectionSolver(), loadFaceIntersectionSolver(), loadCurvedSurfaceBuilders(),
    ]);
});

const P = (x: number, y: number, z: number): Vector3 => new Vector3(x, y, z);
/** An S-shaped cubic in plan, from (−4, 1.2) to (4, −0.8). */
const PLAN: ReadonlyArray<[number, number]> = [[-4, 1.2], [-1, -3], [1, 3], [4, -0.8]];

/**
 * A sail between two cubic rails at z = −2 and z = 2: the top rail is the
 * bottom one scaled by `top` about the sail's own vertical axis (1: a
 * general cylinder; otherwise a general cone). `turned` turns it a quarter
 * about z and moves it 2 along x, so two sails cross. `ruled` draws the
 * same sail edge by edge (a `ruled` face) instead of by Make Developable.
 */
function sail(mesh: HalfEdgeMesh, opts: { top: number; turned: boolean; ruled?: boolean }): Face {
    const place = (x: number, y: number, z: number): Vector3 => (opts.turned ? P(-y + 2, x, z) : P(x, y, z));
    const rail = (z: number, s: number): BezierCurve => ({
        type: 'bezier-cubic',
        controls: PLAN.map(([x, y]) => place(x * s, y * s, z)) as BezierCurve['controls'],
    });
    const a = rail(-2, 1), b = rail(2, opts.top);
    const railA = mesh.makeBezierEdge(mesh.addVertex(a.controls[0].clone()), mesh.addVertex(a.controls[3].clone()), a);
    // Rail B walks the other way round the loop.
    const railB = mesh.makeBezierEdge(mesh.addVertex(b.controls[3].clone()), mesh.addVertex(b.controls[0].clone()), b);
    if (opts.ruled) {
        mesh.makeFaceEdge(railA.vertex, railB.twin!.vertex);
        mesh.makeFaceEdge(railB.vertex, railA.twin!.vertex);
        return [...mesh.faces.values()].at(-1)!;
    }
    const f = mesh.makeDevelopableBezierFace(railA, railB);
    expect(f).not.toBeNull();
    expect(f!.surface.kind).toBe('developable-bezier');
    return f!;
}

const CASES: Array<{ name: string; a: number; b: number; bRuled?: boolean }> = [
    { name: 'two developable cylinders (they meet along a ruling)', a: 1, b: 1 },
    { name: 'a developable cone across a developable cylinder', a: 0.7, b: 1 },
    { name: 'two developable cones', a: 0.7, b: 0.8 },
    { name: 'a developable cone across a ruled sail', a: 0.7, b: 1, bRuled: true },
    { name: 'a developable cylinder across a ruled cone', a: 1, b: 0.8, bRuled: true },
];

describe('Imprint Intersections on developable-bezier sheets', () => {
    for (const c of CASES) {
        it(`${c.name}: both are cut along one exact seam, and stay paper`, () => {
            const mesh = new HalfEdgeMesh();
            const a = sail(mesh, { top: c.a, turned: false });
            const b = sail(mesh, { top: c.b, turned: true, ruled: c.bRuled });
            expect(validateMesh(mesh)).toEqual([]);
            const surfaces = new Map<Face, RailPairValue>(
                [a, b].map((f) => [f, structuredClone(railPairOfFace(f)!.rails)] as const),
            );
            const before = new Map([a, b].map((f) => [f, developabilityCertificate(mesh, f)] as const));
            expect(before.get(a)).toBe('constructed');

            const done = intersectAndImprint(mesh, a, b);
            expect(validateMesh(mesh)).toEqual([]);
            expect(done.notCut).toEqual([]);
            expect(done.cut.map((x) => x.pieces.length)).toEqual([2, 2]);
            for (const cut of done.cut) {
                const host = cut.faceId === a.id ? a : b;
                const wasDevelopable = host === a || !c.bRuled;
                for (const piece of cut.pieces) {
                    // A piece of a developable-bezier face stays one, by value.
                    expect(piece.surface.kind).toBe('trimmed-rail');
                    if (piece.surface.kind === 'trimmed-rail') {
                        expect(piece.surface.sourceKind).toBe(wasDevelopable ? 'developable-bezier' : 'ruled');
                    }
                    expect(developabilityCertificate(mesh, piece)).toBe(before.get(host));
                }
                // The seam lies on both sheets' surfaces.
                expect(cut.edges.length).toBeGreaterThan(0);
                for (const h of cut.edges) {
                    for (const p of tessellateHalfEdge(h, 1e-4, mesh)) {
                        for (const rails of surfaces.values()) {
                            expect(projectToRailPair(rails, p).dist).toBeLessThan(1e-7);
                        }
                    }
                }
            }
        });
    }

    it('a point of a developable-bezier face is inside it; a point off the face or past its rulings is not', () => {
        const mesh = new HalfEdgeMesh();
        const f = sail(mesh, { top: 0.7, turned: false });
        const rails = railPairOfFace(f)!.rails;
        const inFace = prepareFaceTrimmedTriState(mesh, f);
        for (const [u, v] of [[0.5, 0.5], [0.2, 0.8], [0.9, 0.1]]) {
            expect(inFace(railPairPoint(rails, u, v))).toBe('inside');
        }
        expect(inFace(railPairPoint(rails, 0.5, 0.5).add(P(0, 0.5, 0)))).toBe('outside');
        expect(inFace(P(0, 0.05, 3))).toBe('outside');
    });
});
