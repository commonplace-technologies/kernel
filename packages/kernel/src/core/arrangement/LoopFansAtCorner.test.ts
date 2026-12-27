/**
 * A loop closed at a corner where other sheets meet the plane: its two
 * edges there stood in two fans of the vertex (the loose line drawn last
 * in the fan on one side of the plane, the arc it closes with in the fan
 * on the other), so the loop could not run on from one to the other and
 * the region stayed open. Drawing 450 of the filled-area record.
 */
import { beforeAll, describe, expect, it } from 'vitest';
import { loadKernel } from '../kernelLoad';
import { loadCurveIntersectionSolver } from '../math/CurveIntersection';
import { HalfEdgeMesh } from '../half-edge/HalfEdgeMesh';
import { Vector3 } from '../math/linear';
import { validateMesh } from '../half-edge/MeshValidator';
import { meshVerbContext } from '../commands/MeshHistory';
import { drawPolyline } from '../verbs/lineVerb';
import { drawArc } from '../verbs/arcVerb';
import { activeMesh } from '../verbs/VerbCore';

describe('a loop whose edges at a corner stand in two fans', () => {
    beforeAll(async () => { await loadKernel(); await loadCurveIntersectionSolver(); });

    it('closes beside a disc drawn on the foot of one of two sheets', async () => {
        const ctx = meshVerbContext(new HalfEdgeMesh());
        expect((await drawPolyline(ctx, { points: [[0, 2, 0], [3, 3.5, 0], [-1.2, 0.4, -4]], closed: true })).ok).toBe(true);
        expect((await drawPolyline(ctx, { points: [[0, 2, 0], [2, 2, 0], [2, 6, 4]], closed: true })).ok).toBe(true);
        expect((await drawArc(ctx, { start: [0, 2, 0], through: [0.5, 2.5, 0], end: [1, 2, 0] })).ok).toBe(true);
        expect((await drawArc(ctx, { start: [1, 2, 0], through: [0.5, 1.5, 0], end: [0, 2, 0] })).ok).toBe(true);
        const rectangle: [number, number, number][] = [[0, 2, 0], [1.7552, 2.9588, 0], [-0.1624, 6.4692, 0], [-1.9176, 5.5104, 0]];
        expect((await drawPolyline(ctx, { points: rectangle, closed: true })).ok).toBe(true);
        const mesh = activeMesh(ctx);
        expect(validateMesh(mesh)).toEqual([]);
        const corner = new Vector3(-0.1624, 6.4692, 0);
        const far = [...mesh.faces.values()].filter((f) => mesh.getFaceVertices(f).some((v) => v.position.distanceTo(corner) < 1e-6));
        expect(far).toHaveLength(1);
        expect(mesh.getFaceVertices(far[0]).every((v) => Math.abs(v.position.z) < 1e-9)).toBe(true);
    });
});
