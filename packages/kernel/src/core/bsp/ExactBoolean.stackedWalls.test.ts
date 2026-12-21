/**
 * Two coaxial walls meeting end to end in a union: the circle where they
 * meet is a rail of a band on both sides of the seam (OCCT's Boolean
 * tests bopfuse_simple ZD4, two cylinders stacked; bfuse_simple L2, two
 * cylinders overlapping along their length; bopfuse_simple ZL6, a cone
 * on a cone). A closed seam whose two rails are two curve objects was
 * refused (`sew:seam-rail-conflict`): a full turn has no ends to read its
 * sense by. Where the two are one circle, started at one point and walked
 * one way, either serves, and the union is exact.
 */
import { describe, it, expect, beforeAll } from 'vitest';
import { HalfEdgeMesh } from '../half-edge/HalfEdgeMesh';
import { meshFromJSON } from '../half-edge/HalfEdgeMeshIO';
import { computeMassProperties } from '../half-edge/MassProperties';
import { validateMesh } from '../half-edge/MeshValidator';
import { loadDevelopedArcEvaluator } from '../half-edge/DevelopedArcCore';
import { loadHostPatchImpl } from '../half-edge/HostPatchCore';
import { loadCurveIntersectionSolver } from '../math/CurveIntersection';
import { loadFaceIntersectionSolver } from '../math/FaceIntersection';
import { withOperandWeld } from './BooleanScale';
import { exactBoolean } from './ExactBoolean';
import fixture from './ExactBoolean.stackedWalls.fixture.json';

beforeAll(async () => {
    await Promise.all([loadDevelopedArcEvaluator(), loadHostPatchImpl(), loadCurveIntersectionSolver(), loadFaceIntersectionSolver()]);
});

function load(json: unknown): HalfEdgeMesh {
    const m = new HalfEdgeMesh();
    meshFromJSON(m, json as never);
    return m;
}

const volumeOf = (m: HalfEdgeMesh) => computeMassProperties(m).volume ?? NaN;

describe('exact union of coaxial walls meeting end to end', () => {
    it.each([
        // Stacked: the union is both solids; overlapping (L2: z 0–100 and 50–150): the overlap counted once.
        ['ZD4, two cylinders stacked', fixture.bopfuseZD4, (a: number, b: number) => a + b],
        ['L2, two cylinders overlapping', fixture.bfuseL2, (a: number) => 1.5 * a],
        ['ZL6, a cone on a cone', fixture.bopfuseZL6, (a: number, b: number) => a + b],
    ])('%s: exact, valid, volume as the operands give it', (_name, pair, expected) => {
        const a = load(pair.a), b = load(pair.b);
        const r = withOperandWeld([a, b], () => exactBoolean(a, b, 'union'));
        expect(r.kind === 'refused' ? `${r.stage}:${r.reason}` : r.kind).toBe('exact');
        if (r.kind === 'refused') return;
        expect(validateMesh(r.mesh, '+1', { expectClosed: true })).toEqual([]);
        const want = expected(volumeOf(a), volumeOf(b));
        expect(Math.abs(volumeOf(r.mesh) - want) / want).toBeLessThan(1e-9);
    });
});
