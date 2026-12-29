/**
 * A push of a flat face beside one that slopes from it by less than a degree
 * (DeepCAD 0057-00576154: 0.28 degrees). The two look like one flat face, so
 * the push is cut straight, as a part of one is; followed, the sloping face
 * would run over the pushed one at once.
 */
import { beforeAll, describe, expect, it } from 'vitest';
import { loadExactCarve } from '../bsp/TrimmedRailDrill';
import { meshVerbContext } from '../commands/MeshHistory';
import { addPolygonPrismShell } from '../half-edge/CuboidBuilder';
import { flatFaceNormal } from '../half-edge/FaceRegion';
import { HalfEdgeMesh, type Face } from '../half-edge/HalfEdgeMesh';
import { computeSignedVolume, validateMesh } from '../half-edge/MeshValidator';
import { loadKernel, offset } from '../../kernel/index';
import { Vector3 } from '../math/linear';

beforeAll(async () => { await loadKernel(); await loadExactCarve(); });

const LONG = 8, DEEP = 6, HIGH = 4;

/** A plate whose top is level over 0 ≤ x ≤ 8, and from there to x = 13 rises by `slope` degrees; `top` is the level part. */
function plate(slope: number): { mesh: HalfEdgeMesh; top: Face } {
    const mesh = new HalfEdgeMesh(), end = HIGH + 5 * Math.tan(slope * Math.PI / 180);
    const outline = [[0, 0], [13, 0], [13, end], [LONG, HIGH], [0, HIGH]].map(([x, z]) => new Vector3(x, 0, z));
    addPolygonPrismShell(mesh, outline, -DEEP);
    if (computeSignedVolume(mesh) < 0) throw new Error('inside out');
    const top = [...mesh.faces.values()].find((f) => (flatFaceNormal(mesh, f)?.normalize().z ?? 0) > 1 - 1e-12);
    if (!top) throw new Error('no top');
    return { mesh, top };
}

const push = (mesh: HalfEdgeMesh, face: Face, distance: number, sides?: 'follow' | 'straight') =>
    offset(meshVerbContext(mesh), { mode: 'push', faceIds: [face.id], distance }, sides && { sides });

describe('a push beside a face that is all but level with the pushed one', () => {
    it.each([[-0.01, 0.28], [-1, 0.28], [-3, 0.28], [0.5, 0.28], [-1, -0.28], [0.5, -0.28]])('by %s beside a slope of %s degrees is made straight', async (d, slope) => {
        const { mesh, top } = plate(slope), start = computeSignedVolume(mesh);
        expect((await push(mesh, top, d)).ok).toBe(true);
        expect(computeSignedVolume(mesh) - start).toBeCloseTo(d * LONG * DEEP, 6);
        expect(validateMesh(mesh, '+1', { expectClosed: true, checkFacesMeet: true })).toEqual([]);
    });
    it('still follows it where the caller says so', async () => {
        const { mesh, top } = plate(0.28), start = computeSignedVolume(mesh);
        expect((await push(mesh, top, -0.01, 'follow')).ok).toBe(true);
        const gone = 0.01 / Math.tan(0.28 * Math.PI / 180); // of the top's length
        expect(start - computeSignedVolume(mesh)).toBeCloseTo(0.01 * (LONG - gone / 2) * DEEP, 6);
    });
    it('follows a face that slopes by more than a degree, and is refused past the line it narrows to', async () => {
        const { mesh, top } = plate(1.5), line = LONG * Math.tan(1.5 * Math.PI / 180);
        expect(await push(mesh, top, -1)).toMatchObject({ ok: false, error: { code: 'too-far', stops: [expect.closeTo(-line, 6)] } });
    });
});
