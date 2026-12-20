/**
 * A facet-free BSP answer must be a valid solid at the caller's own
 * linear tolerance, not only at the operands' weld the engines ran at
 * (`ExactRefusalAnswer.ts`).
 *
 * Thingi10K 103283 (a compound of polyhedra: two closed shells that pass
 * through each other) cut by a box: the exact engine refuses
 * (`classify:seams-do-not-divide`), and the BSP engine's answer, made at
 * the operands' weld of 5.5e-5, left two corners 6e-5 apart on one face
 * whose outline crossed itself between them. It passed every check at the
 * weld and failed the validator at the caller's 1e-6, so the Boolean
 * handed back a solid its caller rejected.
 */
import { beforeAll, describe, expect, it } from 'vitest';
import { Vector3 } from 'three';
import { addCuboidShell } from '../half-edge/CuboidBuilder';
import { loadDevelopedArcEvaluator } from '../half-edge/DevelopedArcCore';
import { HalfEdgeMesh } from '../half-edge/HalfEdgeMesh';
import { validateMesh } from '../half-edge/MeshValidator';
import { loadCurveIntersectionSolver } from '../math/CurveIntersection';
import { loadFaceIntersectionSolver } from '../math/FaceIntersection';
import { loadExactBooleanEngine, meshDifference } from './MeshBoolean';
import fixture from './ExactRefusalAnswer.callerTolerance.fixture.json';

beforeAll(async () => {
    await Promise.all([loadExactBooleanEngine(), loadFaceIntersectionSolver(), loadCurveIntersectionSolver(), loadDevelopedArcEvaluator()]);
});

describe('a fallback answer is checked at the caller\'s tolerance', () => {
    it('refuses a cut of two crossing shells whose BSP answer crosses itself at 1e-6 (Thingi10K 103283)', () => {
        const host = new HalfEdgeMesh();
        host.fromJSON(fixture.host as never);
        const cutter = new HalfEdgeMesh();
        addCuboidShell(cutter, { min: new Vector3(...fixture.box.min), max: new Vector3(...fixture.box.max) });
        const r = meshDifference(host, cutter, { exactFirst: true });
        // Either answer is right but one: a result the caller's validator rejects.
        if (r.ok) expect(validateMesh(r.mesh, '+1', { expectClosed: true })).toEqual([]);
        else expect(r.reason).toBe('exact-refused');
    });
});
