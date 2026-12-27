/**
 * An arc drawn in a plane across the foot of a sheet standing on it, where
 * no face of the plane covers the crossing, divides the foot there: the
 * region the arc closes with the foot gets its face. (Over a floor the arc
 * passes the crossing, as a straight draw does: tool soak seed 23.)
 * Drawing 12193 of the random drawings.
 */
import { beforeAll, describe, expect, it } from 'vitest';
import { loadKernel } from '../kernelLoad';
import { loadCurveIntersectionSolver } from '../math/CurveIntersection';
import { HalfEdgeMesh } from '../half-edge/HalfEdgeMesh';
import { validateMesh } from '../half-edge/MeshValidator';
import { meshVerbContext } from '../commands/MeshHistory';
import { drawPolyline } from '../verbs/lineVerb';
import { drawArc } from '../verbs/arcVerb';
import { activeMesh } from '../verbs/VerbCore';

describe('an arc across the foot of a standing sheet', () => {
    beforeAll(async () => { await loadKernel(); await loadCurveIntersectionSolver(); });

    it('closes a region with the foot where no floor lies under the crossing', async () => {
        const ctx = meshVerbContext(new HalfEdgeMesh());
        expect((await drawPolyline(ctx, { points: [[3, 2, 0], [7, 4, 0], [2.1, 0.8, -3]], closed: true })).ok).toBe(true);
        expect((await drawPolyline(ctx, { points: [[3, 2, 0], [4.7552, 2.9588, 0.9588], [6.6728, -0.5516, -2.5516], [4.9176, -1.5104, -3.5104]], closed: true })).ok).toBe(true);
        expect((await drawArc(ctx, { start: [3, 2, 0], through: [4.67595, 2.0609, 0], end: [5.6328, 3.4382, 0] })).ok).toBe(true);
        const mesh = activeMesh(ctx);
        expect(validateMesh(mesh)).toEqual([]);
        const onPlane = [...mesh.faces.values()].filter((f) => mesh.getFaceVertices(f).every((v) => Math.abs(v.position.z) < 1e-9));
        expect(onPlane).toHaveLength(2);
    });
});
