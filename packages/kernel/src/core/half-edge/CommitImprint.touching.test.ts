/**
 * Two finds of the drawing tools' fuzz run (1 January 2027), each a line or
 * a circle drawn beside solids, whose imprint left a model that is not
 * valid: a wall two solids stand against was there twice once a face joined
 * them, and a line on which two walls meet a face was cut into it twice,
 * one wall having it in two pieces.
 */
import { beforeAll, beforeEach, afterEach, describe, expect, it } from 'vitest';
import { loadKernel } from '../kernelLoad';
import { meshVerbContext } from '../commands/MeshHistory';
import { setMeshPostconditionGate } from '../commands/MeshPostconditionGate';
import { loadCurveIntersectionSolver } from '../math/CurveIntersection';
import { activeMesh } from '../verbs/VerbCore';
import { drawArc } from '../verbs/arcVerb';
import { drawPolyline } from '../verbs/lineVerb';
import { Vector3 } from '../math/linear';
import twoWalls from './CommitImprint.touching.fixture.json';
import { HalfEdgeMesh, type HalfEdgeMeshJSON } from './HalfEdgeMesh';
import { validateMesh } from './MeshValidator';
import { wireLiesIn } from './StraightCopy';

type P = [number, number, number];

// (Off, so that the imprint's result is read, not what is left once the gate has undone it.)
beforeAll(async () => { await loadKernel(); await loadCurveIntersectionSolver(); }, 60_000);
beforeEach(() => { setMeshPostconditionGate(false); });
afterEach(() => { setMeshPostconditionGate(true); });

describe('the imprint beside solids that touch', () => {
    it('keeps one wall where a line joins two solids standing wall to wall', async () => {
        const mesh = new HalfEdgeMesh();
        mesh.fromJSON(JSON.parse(JSON.stringify(twoWalls)) as HalfEdgeMeshJSON);
        expect(validateMesh(mesh, '+1')).toEqual([]);
        const ctx = meshVerbContext(mesh);
        const drawn = await drawPolyline(ctx, { points: [[4.887055057887615, 4.750924019750097, 0], [5.25, 6.116379310344832, 0]] });
        expect(drawn.ok).toBe(true);
        expect(validateMesh(activeMesh(ctx), '+1')).toEqual([]);
    });

    it('lays a line once where one wall has it in two pieces', async () => {
        // A solid standing on its edge from A to B: one wall runs along all of it, two others along half each.
        const A: P = [-2, 0, 0], M: P = [0, 0, 0], B: P = [2, 0, 0];
        const C: P = [-2, 0, 2], D: P = [2, 0, 2], E: P = [-1, 2, 2], F: P = [1, 1, 2];
        const ctx = meshVerbContext(new HalfEdgeMesh());
        for (const points of [[A, M, B, D, C], [A, M, E], [M, F, E], [M, B, F], [A, E, C], [B, D, F], [C, E, F, D]]) {
            expect((await drawPolyline(ctx, { points, closed: true })).ok).toBe(true);
        }
        const faces = activeMesh(ctx).faces.size;
        // A circle on the ground round it, in three arcs.
        const on = (k: number): P => [6 * Math.cos(k * Math.PI / 3), 6 * Math.sin(k * Math.PI / 3), 0];
        for (const k of [0, 2, 4]) expect((await drawArc(ctx, { start: on(k), through: on(k + 1), end: on((k + 2) % 6) })).ok).toBe(true);
        const mesh = activeMesh(ctx);
        expect(mesh.faces.size).toBe(faces + 1);
        expect(validateMesh(mesh, '+1')).toEqual([]);
    });

    it('takes a free wire to lie in a plane only where all of its curve does', async () => {
        const ctx = meshVerbContext(new HalfEdgeMesh());
        for (const through of [[0, 1, 0], [10, 0, 1]] as P[]) {
            expect((await drawArc(ctx, { start: [through[0] - 1, 0, 0], through, end: [through[0] + 1, 0, 0] })).ok).toBe(true);
        }
        const mesh = activeMesh(ctx);
        const ground = { n: new Vector3(0, 0, 1), d: 0 };
        const wires = [...mesh.halfEdges.values()];
        expect(wires).toHaveLength(4);
        for (const h of wires) expect(wireLiesIn(mesh, h, [], ground, 1e-6)).toBe(h.vertex.position.x < 5);
    });
});
