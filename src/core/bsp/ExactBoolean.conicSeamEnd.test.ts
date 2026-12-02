/**
 * A box face cutting a cylinder wall next to a straight edge of the wall
 * that lies on it only to the solid's band (the verb fuzzer, seed 2: a
 * union of a box with an earlier union of a 270° cylinder wedge, a pushed
 * box and a loft; the wall's edge is 1.5e-8 off the wall). The plane ×
 * cylinder ellipse ends on the cylinder; the vertex where it meets the
 * line from the plane × plane cut is on the line, 1.48e-8 away, past
 * validator rule 26's band (6e-9), and the exact Union was refused
 * `imprint:invalid`; the BSP fallback's soup could not close, and Bake
 * Union refused `numerical-failure`.
 *
 * `conicSeamEndsOntoVertices` moves such a vertex, where every other edge
 * at it is straight, onto the conic's end in both operands.
 */
import { beforeAll, describe, expect, it } from 'vitest';
import { HalfEdgeMesh } from '../half-edge/HalfEdgeMesh';
import { meshFromJSON } from '../half-edge/HalfEdgeMeshIO';
import { computeSignedVolume, validateMesh } from '../half-edge/MeshValidator';
import { loadDevelopedArcEvaluator } from '../half-edge/DevelopedArcCore';
import { loadHostPatchImpl } from '../half-edge/HostPatchCore';
import { loadCurveIntersectionSolver } from '../math/CurveIntersection';
import { loadFaceIntersectionSolver } from '../math/FaceIntersection';
import { loadFaceArea } from '../half-edge/FaceAreaCore';
import { withOperandWeld } from './BooleanScale';
import { exactBoolean } from './ExactBoolean';
import fixture from './ExactBoolean.conicSeamEnd.fixture.json';

beforeAll(async () => {
    await Promise.all([loadDevelopedArcEvaluator(), loadHostPatchImpl(), loadCurveIntersectionSolver(), loadFaceIntersectionSolver(), loadFaceArea()]);
}, 120_000);

function load(json: unknown): HalfEdgeMesh {
    const m = new HalfEdgeMesh();
    meshFromJSON(m, json as never);
    return m;
}

describe('exact Boolean: an ellipse seam ending beside a line off the wall', () => {
    it('the union is exact and valid', () => {
        const a = load(fixture.a);
        const b = load(fixture.b);
        const va = computeSignedVolume(a), vb = computeSignedVolume(b);
        const res = withOperandWeld([a, b], () => exactBoolean(a, b, 'union'));
        if (res.kind !== 'exact') throw new Error(`refused at ${res.stage}: ${res.reason} — ${res.message}`);
        expect(validateMesh(res.mesh, '+1', { expectClosed: true })).toEqual([]);
        expect(res.volume).toBeGreaterThan(Math.max(va, vb));
        expect(res.volume).toBeLessThan(va + vb);
    }, 120_000);
});
