/**
 * A region of a plane whose outline runs along an arc that already has a
 * face on its other side gets corners of its own there, as one along a
 * straight edge does: a rectangle drawn last round half of a disc, the disc
 * meeting a triangle standing at its corner, fills the rectangle less the
 * half disc (https://github.com/commonplace-technologies/kernel/issues/1410,
 * drawing 4029 of the random drawings). So does the region between an arc
 * and the edge of a face its two ends lie on: it lies beside the face, and
 * is no opening of it (drawing 13132 of the random drawings).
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

type P = readonly [number, number, number];

describe('a region along an arc with a face across', () => {
    beforeAll(async () => { await loadKernel(); await loadCurveIntersectionSolver(); });

    it('gets its face when the lines closing it are drawn last', async () => {
        const ctx = meshVerbContext(new HalfEdgeMesh());
        const lines = async (points: P[], closed = false): Promise<void> => { expect((await drawPolyline(ctx, { points, closed })).ok).toBe(true); };
        const arc = async (start: P, through: P, end: P): Promise<void> => { expect((await drawArc(ctx, { start, through, end })).ok).toBe(true); };
        await lines([[4, 0, 0], [5, 0.5, 0], [7.3, 1.9, 1]], true);
        await lines([[4, 0, 0], [8, 0, 3]]);
        await lines([[4, 1, 2], [6, -1, 2]]);
        await arc([3, 3, 0], [2.5, 4, -0.25], [3, 5, 0]);
        await arc([4, 0, 0], [5, 1, 0], [6, 0, 0]);
        await arc([6, 0, 0], [5, -1, 0], [4, 0, 0]);
        await lines([[4, 0, 0], [6, 0, 0], [6, 3, 0], [4, 3, 0]], true);
        await lines([[1, 3, 0], [4, 1, 0]]);
        const mesh = activeMesh(ctx);
        expect(validateMesh(mesh)).toEqual([]);
        const at = (p: P) => (v: { position: { distanceTo(q: unknown): number } }) => v.position.distanceTo({ x: p[0], y: p[1], z: p[2] }) < 1e-9;
        const rectangle = [...mesh.faces.values()].filter((f) => {
            const corners = mesh.getFaceVertices(f);
            return corners.some(at([6, 3, 0])) && corners.some(at([4, 3, 0]));
        });
        expect(rectangle).toHaveLength(1);
    });

    it('gets its face between an arc and the edge of a face it bulges away from', async () => {
        const ctx = meshVerbContext(new HalfEdgeMesh());
        await drawPolyline(ctx, { points: [[0, 2, 0], [4, 2, 0], [4, 1.5, 0], [1.5, 1.5, 0], [1.5, 1, 0], [0, 1, 0]], closed: true });
        // A triangle standing on the floor's edge, then an arc between its feet, beside the floor.
        await drawPolyline(ctx, { points: [[0, 2, 0], [2, 2, 0], [0, 5, 3]], closed: true });
        expect((await drawArc(ctx, { start: [0, 2, 0], through: [1, 2.5, 0], end: [2, 2, 0] })).ok).toBe(true);
        const mesh = activeMesh(ctx);
        expect(validateMesh(mesh)).toEqual([]);
        const onFloor = [...mesh.faces.values()].filter((f) => mesh.getFaceVertices(f).every((v) => Math.abs(v.position.z) < 1e-9));
        expect(onFloor).toHaveLength(2);
    });
});
