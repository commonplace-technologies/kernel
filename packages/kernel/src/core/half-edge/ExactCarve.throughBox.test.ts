/**
 * A circle drawn on a box's top and pushed through the box: a round hole,
 * its two rims whole circles and its wall one cylinder.
 *
 * The exact carve took only parts that already had a curved face
 * (`hasCurvedFace`); on a box the push went to the composer, which chords
 * every curve, and the hole came out of 150-odd lines and 70-odd flat
 * facets (R1: a new operation returns no facets when the exact result is
 * in the vocabulary). A blind pocket was exact already (it moves the disc
 * down); the through-cut, at the box's thickness, was not (past it, the
 * push is refused `too-far`: decision 2026-12-23). A
 * curved outline on a solid of flat faces is now carved exactly too, the
 * composer kept as the fallback. A disc sweeps as one cylinder
 * (`discCylinder`), so the hole has one wall, not three thirds.
 */
import { beforeAll, describe, expect, it } from 'vitest';
import { HalfEdgeMesh } from './HalfEdgeMesh';
import { meshVerbContext, type MeshHostContext } from '../commands/MeshHistory';
import { Vector3 } from '../math/linear';
import { loadExactCarve } from '../bsp/TrimmedRailDrill';
import { pushFaceVerb } from '../verbs/offsetVerb';
import { drawCircle } from '../verbs/circleVerb';
import { drawRectangle } from '../verbs/rectangleVerb';
import { activeMesh } from '../verbs/VerbCore';
import { addCuboidShell } from './CuboidBuilder';
import { hasCurvedOutline } from './ExactCarve';
import type { Face } from './HalfEdgeMesh';
import { computeSignedVolume, validateMesh } from './MeshValidator';
import { loadKernel } from '../kernelLoad';

beforeAll(async () => {
    await Promise.all([loadKernel(), loadExactCarve()]);
}, 60_000);

const T = 60_000;
const [SIDE, THICK, R] = [10, 2, 2];

/** A 10 × 10 × 2 box in a fresh document, and its top. */
function box(): { ctx: MeshHostContext; mesh: HalfEdgeMesh; top: Face } {
    const ctx: MeshHostContext = meshVerbContext(new HalfEdgeMesh());
    const mesh = activeMesh(ctx);
    addCuboidShell(mesh, { min: new Vector3(0, 0, 0), max: new Vector3(SIDE, SIDE, THICK) });
    return { ctx, mesh, top: topFaces(mesh)[0] };
}

const topFaces = (mesh: HalfEdgeMesh): Face[] =>
    [...mesh.faces.values()].filter((f) => mesh.getFaceVertices(f, 'outer').every((v) => Math.abs(v.position.z - THICK) < 1e-9));

/** The face drawn inside the top (the one with no inner loop). */
const drawn = (mesh: HalfEdgeMesh): Face => topFaces(mesh).find((f) => f.innerLoops.length === 0)!;

const curveKinds = (mesh: HalfEdgeMesh): Set<string> => new Set([...mesh.halfEdges.values()].map((h) => h.curve.type));

describe('a circle pushed through a box: an exact round hole', () => {
    for (const distance of [-THICK]) {
        it(`pushed ${-distance} (the box is ${THICK} thick): two whole circles and one wall, the exact volume, one undo step`, async () => {
            const { ctx, mesh, top } = box();
            expect((await drawCircle(ctx, { center: [5, 5, THICK], radius: R, hostFaceId: top.id })).ok).toBe(true);
            const disc = drawn(mesh);
            expect(hasCurvedOutline(mesh, disc)).toBe(true);
            const before = JSON.stringify(mesh.toJSON());

            const r = await pushFaceVerb(ctx, { faceId: disc.id, distance });
            expect(r.error).toBeUndefined();
            expect(r.ok).toBe(true);
            expect(validateMesh(mesh, '+1', { expectClosed: true })).toEqual([]);
            // The box's six faces and the hole's wall; no facet.
            expect(mesh.faces.size).toBe(7);
            const circles = [...mesh.halfEdges.values()].filter((h) => h.curve.type === 'arc');
            expect(circles.length).toBe(4); // two circles, each a pair of halves
            for (const h of circles) expect(h.curve.type === 'arc' && Math.abs(h.curve.sweepAngle)).toBeCloseTo(2 * Math.PI, 12);
            expect([...mesh.halfEdges.values()].filter((h) => h.curve.type === 'line').length).toBe(24 + 2); // the box's twelve edges and the wall's seam
            const walls = [...mesh.faces.values()].filter((f) => mesh.getFaceEdges(f, 'outer').some((h) => h.curve.type === 'arc'));
            expect(walls.length).toBe(1);
            const want = SIDE * SIDE * THICK - Math.PI * R * R * THICK;
            expect(Math.abs(computeSignedVolume(mesh) / want - 1)).toBeLessThan(1e-9);

            ctx.commandManager.undo();
            expect(JSON.stringify(mesh.toJSON())).toBe(before);
        }, T);
    }

    it('pushed 2.5, past the bottom: refused too far, the model unchanged (decision 2026-12-23)', async () => {
        const { ctx, mesh, top } = box();
        expect((await drawCircle(ctx, { center: [5, 5, THICK], radius: R, hostFaceId: top.id })).ok).toBe(true);
        const before = JSON.stringify(mesh.toJSON());
        const r = await pushFaceVerb(ctx, { faceId: drawn(mesh).id, distance: -2.5 });
        expect(r.error?.code ?? 'ok').toBe('too-far');
        expect(JSON.stringify(mesh.toJSON())).toBe(before);
    }, T);

    it('a blind pocket stays as it was: exact, its floor a disc', async () => {
        const { ctx, mesh, top } = box();
        await drawCircle(ctx, { center: [5, 5, THICK], radius: R, hostFaceId: top.id });
        const r = await pushFaceVerb(ctx, { faceId: drawn(mesh).id, distance: -1 });
        expect(r.ok).toBe(true);
        expect(validateMesh(mesh, '+1', { expectClosed: true })).toEqual([]);
        expect(curveKinds(mesh)).toEqual(new Set(['line', 'arc']));
        expect(mesh.faces.size).toBe(8);
        expect(Math.abs(computeSignedVolume(mesh) / (SIDE * SIDE * THICK - Math.PI * R * R) - 1)).toBeLessThan(1e-9);
    }, T);

    it('a rectangle pushed through: lines only, as before (the composer carves flat solids exactly)', async () => {
        const { ctx, mesh } = box();
        expect((await drawRectangle(ctx, { corners: [[3, 3, THICK], [7, 3, THICK], [7, 6, THICK], [3, 6, THICK]] })).ok).toBe(true);
        const rect = drawn(mesh);
        expect(hasCurvedOutline(mesh, rect)).toBe(false);
        const r = await pushFaceVerb(ctx, { faceId: rect.id, distance: -THICK });
        expect(r.ok).toBe(true);
        expect(validateMesh(mesh, '+1', { expectClosed: true })).toEqual([]);
        expect(curveKinds(mesh)).toEqual(new Set(['line']));
        expect(Math.abs(computeSignedVolume(mesh) / (SIDE * SIDE * THICK - 4 * 3 * THICK) - 1)).toBeLessThan(1e-9);
    }, T);
});
