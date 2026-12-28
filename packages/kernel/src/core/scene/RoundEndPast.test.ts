/**
 * The flat end of a round part pushed in past the chamfer round it: the
 * end takes the chamfer's far rim and goes on (kernel decision 2026-12-23,
 * push and move keep going past an event). Every rim is one arc from a
 * vertex to itself, as a STEP file gives them (ABC-0007 00071409).
 */
import { beforeAll, describe, expect, it } from 'vitest';
import { meshVerbContext } from '../commands/MeshHistory';
import { exactBoolean } from '../bsp/ExactBoolean';
import { loadExactCarve } from '../bsp/TrimmedRailDrill';
import { flatFaceNormal } from '../half-edge/FaceRegion';
import { buildMonogonSolid } from '../half-edge/DevelopedArcTrim.testutil';
import { HalfEdgeMesh, type Face } from '../half-edge/HalfEdgeMesh';
import { computeSignedVolume, validateMesh } from '../half-edge/MeshValidator';
import { loadKernel } from '../kernelLoad';
import { Vector3 } from '../math/linear';
import { pushFaceVerb } from '../verbs/offsetVerb';

/** The highest flat face looking up. */
function topOf(mesh: HalfEdgeMesh): Face {
    const up = [...mesh.faces.values()].filter((f) => (flatFaceNormal(mesh, f)?.normalize().z ?? 0) > 0.99);
    return up.sort((a, b) => mesh.getFaceVertices(b, 'outer')[0].position.z - mesh.getFaceVertices(a, 'outer')[0].position.z)[0];
}

/** A turned part about the z axis: `rings` are its [radius, height]s from the bottom up, joined by straight walls. */
function turned(rings: readonly (readonly [number, number])[]): HalfEdgeMesh {
    const [[r0, z0], [r1, z1], ...rest] = rings;
    const { mesh } = buildMonogonSolid({ center: new Vector3(0, 0, z0), radius: r0, height: z1 - z0, scale: r1 / r0 });
    let r = r1, z = z1;
    for (const [nextR, nextZ] of rest) {
        mesh.extrudeFace(topOf(mesh), nextZ - z, undefined, nextR / r);
        [r, z] = [nextR, nextZ];
    }
    return mesh;
}

function less(part: HalfEdgeMesh, cutter: HalfEdgeMesh): HalfEdgeMesh {
    const cut = exactBoolean(part, cutter, 'difference');
    if (cut.kind !== 'exact') throw new Error(`subtract: ${cut.stage} ${cut.reason}`);
    return cut.mesh;
}

async function pushTop(mesh: HalfEdgeMesh, distance: number) {
    const r = await pushFaceVerb(meshVerbContext(mesh), { faceId: topOf(mesh).id, distance });
    expect(validateMesh(mesh, '+1', { expectClosed: true })).toEqual([]);
    return r;
}

/** A frustum's volume. */
const cone = (a: number, b: number, h: number): number => (Math.PI * h * (a * a + a * b + b * b)) / 3;
const disc = (r: number, h: number): number => Math.PI * r * r * h;

// A rod of radius 4, 6 long, both its ends chamfered: 1 × 1 below, 0.5 × 0.5 above.
const rod = (): HalfEdgeMesh => turned([[3, 0], [4, 1], [4, 5.5], [3.5, 6]]);
const bottom = cone(3, 4, 1);

describe('the end of a round part pushed in past its chamfer', () => {
    beforeAll(async () => { await loadKernel(); await loadExactCarve(); });

    it.each([
        ['short of the chamfer\'s foot', -0.25, bottom + disc(4, 4.5) + cone(4, 3.75, 0.25), 5],
        ['to the chamfer\'s foot', -0.5, bottom + disc(4, 4.5), 4],
        ['past it', -2, bottom + disc(4, 3), 4],
        ['into the chamfer at the other end', -5.5, cone(3, 3.5, 0.5), 3],
    ])('a rod\'s, %s', async (_name, distance, volume, faces) => {
        const mesh = rod();
        const r = await pushTop(mesh, distance);
        expect(r.ok).toBe(true);
        expect(computeSignedVolume(mesh)).toBeCloseTo(volume, 6);
        expect(mesh.faces.size).toBe(faces);
    });

    it('a rod\'s, exactly to its far end, takes the rod away; past that it is refused, the far end its stop', async () => {
        const gone = rod();
        expect((await pushTop(gone, -6)).ok).toBe(true);
        expect([gone.faces.size, gone.halfEdges.size, gone.vertices.size]).toEqual([0, 0, 0]);

        const mesh = rod(), before = JSON.stringify(mesh.toJSON());
        const r = await pushTop(mesh, -7);
        expect(r.ok).toBe(false);
        expect(r.error?.code).toBe('too-far');
        expect(r.error?.stops).toHaveLength(1);
        expect(r.error!.stops![0]).toBeCloseTo(-6, 9);
        expect(JSON.stringify(mesh.toJSON())).toBe(before);
    });

    it('a tube\'s, its rims chamfered to different depths', async () => {
        // The hole of radius 2 opens to 3 over the top 1.
        const tube = (): HalfEdgeMesh => less(rod(), turned([[2, -1], [2, 5], [4, 7]]));
        for (const [distance, volume] of [
            [-0.75, bottom + disc(4, 4.25) - disc(2, 5) - cone(2, 2.25, 0.25)],
            [-3, bottom + disc(4, 2) - disc(2, 3)],
        ]) {
            const mesh = tube();
            expect((await pushTop(mesh, distance)).ok).toBe(true);
            expect(computeSignedVolume(mesh)).toBeCloseTo(volume, 6);
        }
    });

    it('a tube\'s with only its hole chamfered, undone and done again', async () => {
        // The hole's rim is another edge after the push (ABC 00067966): undo gives the face its first one back.
        const mesh = less(turned([[4, 0], [4, 6]]), turned([[2, -1], [2, 5], [4, 7]]));
        const ctx = meshVerbContext(mesh), before = JSON.stringify(mesh.toJSON());
        expect((await pushFaceVerb(ctx, { faceId: topOf(mesh).id, distance: -3 })).ok).toBe(true);
        expect(computeSignedVolume(mesh)).toBeCloseTo(disc(4, 3) - disc(2, 3), 6);
        const after = JSON.stringify(mesh.toJSON());
        ctx.commandManager.undo();
        expect(JSON.stringify(mesh.toJSON())).toBe(before);
        ctx.commandManager.redo();
        expect(JSON.stringify(mesh.toJSON())).toBe(after);
        expect(validateMesh(mesh, '+1', { expectClosed: true })).toEqual([]);
    });

    it('a rod\'s with a waist, on into the wall that leans the other way', async () => {
        const mesh = turned([[4, 0], [4, 2], [2, 4], [3, 6]]);
        expect((await pushTop(mesh, -3)).ok).toBe(true);
        expect(computeSignedVolume(mesh)).toBeCloseTo(disc(4, 2) + cone(4, 3, 1), 6);
    });
});
