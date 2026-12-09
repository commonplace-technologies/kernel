/**
 * Offset wall on a developable sheet: the sheet stays where it is with its
 * id, its exact offset `S + d·N` is the new copy, and the two are joined
 * into a closed slab. A sheet of several developable pieces joined along
 * edges is `OffsetWallDevelopableChain`'s (its own test).
 */
import { beforeAll, describe, expect, it } from 'vitest';
import { Vector3 } from '../math/linear';
import { HalfEdgeMesh, type Face } from './HalfEdgeMesh';
import type { BezierCurve } from './EdgeCurve';
import { loadDevelopedArcEvaluator } from './DevelopedArcCore';
import { validateMesh } from './MeshValidator';
import { computeMassProperties } from './MassProperties';
import { developableRailsOf } from './DevelopableSheetOffset';
import { offsetWall, offsetWallSegments, planOffsetWall } from './OffsetWall';
import { wallRefusal } from './OffsetRefusalText';
import { projectToRailPair, railPairNormal, railPairPoint, railPairScale, type RailPairValue } from '../math/RailPairSurface';
import { sampleHalfEdgeUniform } from './EdgeTessellation';

beforeAll(async () => { await loadDevelopedArcEvaluator(); });

const v = (x: number, y: number, z: number) => new Vector3(x, y, z);
const cubic = (p: Vector3[]): BezierCurve => ({ type: 'bezier-cubic', controls: p as BezierCurve['controls'] });
const A = [v(0, 0, 0), v(1, 2, 0), v(2, 2, 0), v(3, 0, 0)];

/** A developable Bézier sheet between `rail` and its `partner` (rail B walked back). */
function railSheet(mesh: HalfEdgeMesh, rail: Vector3[], partner: (p: Vector3) => Vector3): Face {
    const a = cubic(rail.map((p) => p.clone()));
    const b = cubic(rail.map(partner));
    const railA = mesh.makeBezierEdge(mesh.addVertex(a.controls[0].clone()), mesh.addVertex(a.controls[3].clone()), a);
    const railB = mesh.makeBezierEdge(mesh.addVertex(b.controls[3].clone()), mesh.addVertex(b.controls[0].clone()), b);
    const face = mesh.makeDevelopableBezierFace(railA!, railB!)!;
    expect(face.surface.kind).toBe('developable-bezier');
    return face;
}
const raised = (p: Vector3) => p.clone().add(v(0, 0, 1));

/** Distance of `p` from `S + d·N`, relative to the surface's size. */
function offSurface(base: RailPairValue, d: number, p: Vector3): number {
    const q = projectToRailPair(base, p);
    const want = railPairPoint(base, q.u, q.v).addScaledVector(railPairNormal(base, q.u, q.v), d);
    return p.distanceTo(want) / railPairScale(base);
}

/** Every boundary sample of `face`. */
function samples(mesh: HalfEdgeMesh, face: Face): Vector3[] {
    return mesh.getFaceHalfEdges(face, 'all').flatMap((h) => sampleHalfEdgeUniform(h, 9, mesh));
}

describe('Offset wall on a developable sheet', () => {
    for (const d of [0.2, -0.2]) {
        it(`a Bézier cylinder sheet, ${d > 0 ? 'in front' : 'behind'}: the sheet stays, its exact offset is the copy, one closed slab`, () => {
            const mesh = new HalfEdgeMesh();
            const face = railSheet(mesh, A, raised);
            const id = face.id;
            const base = developableRailsOf(mesh, face)!;
            const before = samples(mesh, face);
            const plan = planOffsetWall(mesh, [face]);
            expect(plan.developable).toBe(true);
            // The preview's corners are the exact ones: each corner moves along its normal.
            expect(offsetWallSegments(mesh, plan, d).length).toBeGreaterThan(0);

            const result = offsetWall(mesh, [face], d);
            expect(validateMesh(mesh)).toEqual([]);
            expect(mesh.faces.get(id)).toBe(face);
            // The sheet is where it was.
            for (const p of samples(mesh, face)) expect(Math.min(...before.map((q) => q.distanceTo(p)))).toBeLessThan(1e-9);
            // Its copy lies on S + d·N, on the side the distance names.
            expect(result.copies).toHaveLength(1);
            const copy = result.copies[0];
            expect(copy).not.toBe(face);
            expect(copy.surface.kind).toBe('trimmed-rail');
            for (const p of samples(mesh, copy)) expect(offSurface(base, d, p)).toBeLessThan(1e-7);
            expect(result.rims).toHaveLength(4);
            const shells = computeMassProperties(mesh).shells;
            expect(shells).toHaveLength(1);
            expect(shells[0].closed).toBe(true);
            expect(shells[0].volume!).toBeGreaterThan(0);
        });
    }

    it('two separate sheets take their walls in one go', () => {
        const mesh = new HalfEdgeMesh();
        const a = railSheet(mesh, A, raised);
        const b = railSheet(mesh, A.map((p) => p.clone().add(v(5, 0, 0))), (p) => v(6.5, 0.5, 4).lerp(p, 0.7));
        offsetWall(mesh, [a, b], 0.1);
        expect(validateMesh(mesh)).toEqual([]);
        const shells = computeMassProperties(mesh).shells;
        expect(shells.map((s) => s.closed)).toEqual([true, true]);
        expect(mesh.faces.get(a.id)).toBe(a);
        expect(mesh.faces.get(b.id)).toBe(b);
    });

    it('a tangent developable sheet takes its wall', () => {
        const mesh = new HalfEdgeMesh();
        const face = mesh.makeTangentDevelopableFace(cubic([v(0, 0, 0), v(1, 0.5, 1), v(2, 0.5, 1), v(3, 0, 0)]), [0.2, 0.8])!;
        offsetWall(mesh, [face], 0.05);
        expect(validateMesh(mesh)).toEqual([]);
        expect(computeMassProperties(mesh).shells.map((s) => s.closed)).toEqual([true]);
    });

    it('a developable sheet selected with a flat face keeps the plane solve\'s refusal, which names paper sheets', () => {
        const mesh = new HalfEdgeMesh();
        const face = railSheet(mesh, A, raised);
        const a = mesh.addVertex(v(10, 0, 0));
        const { vertex: b } = mesh.makeEdgeVertex(a, v(11, 0, 0));
        const { vertex: c } = mesh.makeEdgeVertex(b, v(11, 1, 0));
        const { vertex: e } = mesh.makeEdgeVertex(c, v(10, 1, 0));
        mesh.makeFaceEdge(e, a);
        const flat = [...mesh.faces.values()].find((f) => f !== face)!;
        let err: unknown = null;
        try { planOffsetWall(mesh, [face, flat]); } catch (e) { err = e; }
        expect(wallRefusal(err, String).detail).toMatch(/a curved paper sheet, in one piece or several joined smoothly/);
    });
});
