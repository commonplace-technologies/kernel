/**
 * What a flat face pushed in runs into on its way: a slope beside it that ends
 * in the plane of another of its sides (MFCAD 1-10-10-13-13-23: refused as an
 * edge beside the face shrinking to nothing), and the far end of the part before
 * the line the face would narrow to (Thingi10K 43287: refused with a limit out
 * in the air behind the part).
 */
import { beforeAll, describe, expect, it } from 'vitest';
import { loadExactCarve } from '../bsp/TrimmedRailDrill';
import { meshVerbContext } from '../commands/MeshHistory';
import { addPolygonPrismShell } from '../half-edge/CuboidBuilder';
import { flatFaceNormal } from '../half-edge/FaceRegion';
import { HalfEdgeMesh, type Face } from '../half-edge/HalfEdgeMesh';
import { composePolyhedralSyncIfReady } from '../half-edge/LiveComposer';
import { computeSignedVolume, validateMesh } from '../half-edge/MeshValidator';
import { loadKernel, offset } from '../../kernel/index';
import { Vector3 } from '../math/linear';

beforeAll(async () => { await loadKernel(); await loadExactCarve(); });

/** The prism over `outline` (points in y and z) from x = `from` to x = `to`. */
function prism(outline: readonly (readonly [number, number])[], from: number, to: number): HalfEdgeMesh {
    const mesh = new HalfEdgeMesh();
    addPolygonPrismShell(mesh, outline.map(([y, z]) => new Vector3(from, y, z)), to - from);
    return mesh;
}

const cut = (host: HalfEdgeMesh, tool: HalfEdgeMesh): HalfEdgeMesh => composePolyhedralSyncIfReady(host, tool)!.mesh;

/** The face of `mesh` that looks along `out` and lies furthest that way. */
function facing(mesh: HalfEdgeMesh, out: Vector3): Face {
    const far = (f: Face) => mesh.getFaceVertices(f, 'outer')[0].position.dot(out);
    return [...mesh.faces.values()].filter((f) => (flatFaceNormal(mesh, f)?.normalize().dot(out) ?? 0) > 1 - 1e-9).sort((a, b) => far(b) - far(a))[0];
}

const push = (mesh: HalfEdgeMesh, face: Face, distance: number) => offset(meshVerbContext(mesh), { mode: 'push', faceIds: [face.id], distance });

const FRONT = new Vector3(0, -1, 0);

/** A 10 cube, its top front edge cut at 45 degrees to y = 2 over 0 ≤ x ≤ 7: the front is an L. With `holed`, a 3 × 2 opening right through it. */
function sloped(holed: boolean): HalfEdgeMesh {
    const cube = prism([[0, 0], [10, 0], [10, 10], [0, 10]], 0, 10);
    const mesh = cut(cube, prism([[-1, 7], [3, 11], [-1, 11]], -1, 7));
    return holed ? cut(mesh, prism([[-1, 2], [11, 2], [11, 4], [-1, 4]], 2, 5)) : mesh;
}

describe('a face pushed in past where the slope beside it ends in another of its sides', () => {
    it.each([[false, -1.9], [false, -2], [false, -2.3], [false, -8], [true, -1.9], [true, -2], [true, -2.3], [true, -8]])('goes on (holed %s, by %s)', async (holed, d) => {
        const mesh = sloped(holed), start = computeSignedVolume(mesh), t = Math.min(-d, 2);
        expect(await push(mesh, facing(mesh, FRONT), d)).toMatchObject({ ok: true });
        // The L, 100 less 7 × (2 − t), out to where the slope ends, the whole square from there, less the opening.
        const swept = -d * (holed ? 94 : 100) - 7 * (2 * t - t * t / 2);
        expect(start - computeSignedVolume(mesh)).toBeCloseTo(swept, 6);
        expect(validateMesh(mesh, '+1', { expectClosed: true, checkFacesMeet: true })).toEqual([]);
    });
});

describe('a face that would narrow to a line behind the part', () => {
    // 6 wide at the front, 10 wide 1 behind it, 4 wide at the back 4 behind it: the sides last met would meet 6 behind the front.
    const wedge = () => prism([[0, 2], [1, 0], [4, 3], [4, 7], [1, 10], [0, 8]], 0, 6);
    it('takes the part away, pushed to its back', async () => {
        const mesh = wedge();
        expect((await push(mesh, facing(mesh, FRONT), -4)).ok).toBe(true);
        expect(mesh.faces.size).toBe(0);
    });
    it.each([-5, -7, -50])('is refused past the back, the back its limit (by %s)', async (d) => {
        const mesh = wedge();
        expect(await push(mesh, facing(mesh, FRONT), d)).toMatchObject({ ok: false, error: { code: 'too-far', stops: [expect.closeTo(-4, 9)] } });
        expect(mesh.faces.size).toBe(8);
    });
});

describe('a face beside one that slopes from it by 0.28 degrees (DeepCAD 0057-00576154)', () => {
    it('is cut straight down past where that slope would cross it, where the caller asks for straight sides', async () => {
        // The top is level from y = 0 to 8, and rises from there to y = 13.
        const mesh = prism([[0, 0], [13, 0], [13, 4 + 5 * Math.tan(0.28 * Math.PI / 180)], [8, 4], [0, 4]], 0, 6), start = computeSignedVolume(mesh);
        const top = [...mesh.faces.values()].find((f) => (flatFaceNormal(mesh, f)?.normalize().z ?? 0) > 1 - 1e-12)!;
        expect((await offset(meshVerbContext(mesh), { mode: 'push', faceIds: [top.id], distance: -1 }, { sides: 'straight' })).ok).toBe(true);
        expect(start - computeSignedVolume(mesh)).toBeCloseTo(8 * 6, 6);
        expect(validateMesh(mesh, '+1', { expectClosed: true, checkFacesMeet: true })).toEqual([]);
    });
});
