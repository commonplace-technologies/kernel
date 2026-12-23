/**
 * An ellipse drawn on a box's top and pushed through the box: an elliptic
 * hole, its two rims whole ellipses and its wall one elliptic cylinder.
 *
 * The exact carve's disc cutter (`discCylinder`) took a circle only; an
 * ellipse fell to the prism of thirds, which takes circles only too, so
 * the push went to the composer and the hole came out faceted (R1). The
 * cutter is now the elliptic cylinder the ellipse sweeps, its seam on the
 * disc's own vertex.
 */
import { beforeAll, describe, expect, it } from 'vitest';
import { HalfEdgeMesh } from './HalfEdgeMesh';
import { meshVerbContext, type MeshHostContext } from '../commands/MeshHistory';
import { Vector3 } from '../math/linear';
import { loadExactCarve } from '../bsp/TrimmedRailDrill';
import { pushFaceVerb } from '../verbs/offsetVerb';
import { drawEllipse } from '../verbs/circleVerb';
import { activeMesh } from '../verbs/VerbCore';
import { addCuboidShell } from './CuboidBuilder';
import type { Face } from './HalfEdgeMesh';
import { computeSignedVolume, validateMesh } from './MeshValidator';
import { loadKernel } from '../kernelLoad';

beforeAll(async () => {
    await Promise.all([loadKernel(), loadExactCarve()]);
}, 60_000);

const T = 60_000;
const [SIDE, THICK, A, B] = [10, 2, 3, 1.5];

function box(): { ctx: MeshHostContext; mesh: HalfEdgeMesh; top: Face } {
    const ctx: MeshHostContext = meshVerbContext(new HalfEdgeMesh());
    const mesh = activeMesh(ctx);
    addCuboidShell(mesh, { min: new Vector3(0, 0, 0), max: new Vector3(SIDE, SIDE, THICK) });
    const top = [...mesh.faces.values()].find((f) => mesh.getFaceVertices(f, 'outer').every((v) => Math.abs(v.position.z - THICK) < 1e-9))!;
    return { ctx, mesh, top };
}

const disc = (mesh: HalfEdgeMesh): Face => [...mesh.faces.values()].find((f) => mesh.getFaceHalfEdges(f, 'all').every((h) => h.curve.type === 'ellipse'))!;

const AXES: [string, [number, number, number]][] = [['along x', [A, 0, 0]], ['at 30°', [A * Math.cos(Math.PI / 6), A * Math.sin(Math.PI / 6), 0]]];

describe('an ellipse pushed through a box: an exact elliptic hole', () => {
    for (const distance of [-THICK]) {
        it.each(AXES)(`pushed ${-distance} (axis %s): two whole ellipses and one wall, the exact volume, one undo step`, async (_, axis) => {
            const { ctx, mesh, top } = box();
            expect((await drawEllipse(ctx, { center: [5, 5, THICK], axis, secondRadius: B, hostFaceId: top.id })).error).toBeUndefined();
            const before = JSON.stringify(mesh.toJSON());

            const r = await pushFaceVerb(ctx, { faceId: disc(mesh).id, distance });
            expect(r.error).toBeUndefined();
            expect(validateMesh(mesh, '+1', { expectClosed: true })).toEqual([]);
            expect(mesh.faces.size).toBe(7);
            const rims = [...mesh.halfEdges.values()].filter((h) => h.curve.type === 'ellipse');
            expect(rims.length).toBe(4); // two ellipses, each a pair of halves
            for (const h of rims) {
                if (h.curve.type !== 'ellipse') continue;
                expect(Math.abs(h.curve.sweepAngle)).toBeCloseTo(2 * Math.PI, 12);
                expect([h.curve.axisU.length(), h.curve.axisV.length()].sort()).toEqual([expect.closeTo(B, 12), expect.closeTo(A, 12)]);
            }
            expect([...mesh.halfEdges.values()].filter((h) => h.curve.type === 'line').length).toBe(24 + 2);
            const want = SIDE * SIDE * THICK - Math.PI * A * B * THICK;
            expect(Math.abs(computeSignedVolume(mesh) / want - 1)).toBeLessThan(1e-9);

            ctx.commandManager.undo();
            expect(JSON.stringify(mesh.toJSON())).toBe(before);
        }, T);
    }

    it('pushed 2.5, past the bottom: refused too far, the model unchanged (decision 2026-12-23)', async () => {
        const { ctx, mesh, top } = box();
        expect((await drawEllipse(ctx, { center: [5, 5, THICK], axis: AXES[0][1], secondRadius: B, hostFaceId: top.id })).error).toBeUndefined();
        const before = JSON.stringify(mesh.toJSON());
        const r = await pushFaceVerb(ctx, { faceId: disc(mesh).id, distance: -2.5 });
        expect(r.error?.code ?? 'ok').toBe('too-far');
        expect(JSON.stringify(mesh.toJSON())).toBe(before);
    }, T);
});
