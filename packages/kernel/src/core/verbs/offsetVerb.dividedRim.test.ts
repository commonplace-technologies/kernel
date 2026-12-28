/**
 * The cone at a drilled hole's end, its rim held as two arcs or three (as
 * STEP files often hold a circle) in place of one: the solid is the same,
 * and so is each push of the cone.
 */
import { beforeAll, describe, expect, it } from 'vitest';
import { loadKernel, offset } from '../../kernel/index';
import { exactBoolean } from '../bsp/ExactBoolean';
import { addCuboidShell, closeBottomFromNullFaceLoop } from '../half-edge/CuboidBuilder';
import { flatFaceNormal } from '../half-edge/FaceRegion';
import { HalfEdgeMesh, type Face, type HalfEdge } from '../half-edge/HalfEdgeMesh';
import { computeMassProperties } from '../half-edge/MassProperties';
import { validateMesh } from '../half-edge/MeshValidator';
import { meshVerbContext } from '../kernelApi';
import { Vector3 } from '../math/linear';

beforeAll(async () => { await loadKernel(); }, 60_000);

const volume = (mesh: HalfEdgeMesh): number => computeMassProperties(mesh).volume ?? Number.NaN;
const valid = (mesh: HalfEdgeMesh): string[] => validateMesh(mesh, '+1', { expectClosed: true, checkFacesMeet: true });

/** The face that comes to a point on the axis. */
const coneOf = (mesh: HalfEdgeMesh): Face => [...mesh.faces.values()].find((f) => !flatFaceNormal(mesh, f)
    && mesh.getFaceVertices(f).some((v) => Math.hypot(v.position.x, v.position.y) < 1e-9))!;

const sweep = (h: HalfEdge): number => (h.curve.type === 'arc' ? Math.abs(h.curve.sweepAngle) : 0);

/** A block 20 x 20 x 10 with a hole of radius 2 down to z = 5 and a cone from there to a point at z = 3, the circle between them in `arcs` arcs. */
function block(arcs: number): HalfEdgeMesh {
    const drill = new HalfEdgeMesh(), solid = new HalfEdgeMesh();
    const { face } = drill.makeCircleEdge(new Vector3(0, 0, 10), 2, new Vector3(0, 0, -1));
    const back = face.outerLoop!.twin!, out: { topFace?: Face } = {};
    drill.extrudeFace(face, 5, out);
    drill.extrudeFace(out.topFace ?? face, 2, undefined, 0);
    closeBottomFromNullFaceLoop(drill, back);
    addCuboidShell(solid, { min: new Vector3(-10, -10, 0), max: new Vector3(10, 10, 10) });
    const cut = exactBoolean(solid, drill, 'difference');
    if (cut.kind !== 'exact') throw new Error(cut.reason);
    const { mesh } = cut, rim = mesh.getFaceHalfEdges(coneOf(mesh)).find((h) => h.curve.type === 'arc')!;
    // Each cut at the far end of the arc still whole, going round.
    const from = rim.vertex.position.clone();
    for (let k = 1; k < arcs; k++) {
        const at = from.clone().applyAxisAngle(new Vector3(0, 0, 1), (2 * Math.PI * k) / arcs);
        const longest = mesh.getFaceHalfEdges(coneOf(mesh)).reduce((a, b) => (sweep(b) > sweep(a) ? b : a));
        mesh.splitEdge(longest, at);
    }
    expect(valid(mesh)).toEqual([]);
    return mesh;
}

/** The hole's round wall. */
const wallOf = (mesh: HalfEdgeMesh): Face => [...mesh.faces.values()].find((f) => !flatFaceNormal(mesh, f) && f !== coneOf(mesh))!;
const push = async (mesh: HalfEdgeMesh, face: Face, distance: number): Promise<number> => {
    const pushed = await offset(meshVerbContext(mesh), { mode: 'push', faceIds: [face.id], distance });
    expect(pushed.ok).toBe(true);
    expect(valid(mesh)).toEqual([]);
    return volume(mesh);
};

describe('a drilled hole whose cone has a divided rim', () => {
    it.each([['deeper', -0.3], ['shallower', 0.3], ['out through the bottom', -3], ['most of the way up', 4]])('has its cone pushed %s, as with a whole one', async (_name, distance) => {
        const whole = block(1), expected = await push(whole, coneOf(whole), distance);
        for (const arcs of [2, 3]) {
            const mesh = block(arcs);
            expect(await push(mesh, coneOf(mesh), distance)).toBeCloseTo(expected, 6);
        }
    });

    it.each([['wider', -0.3], ['narrower', 0.3]])('has its round wall pushed %s, as with a whole one', async (_name, distance) => {
        const whole = block(1), expected = await push(whole, wallOf(whole), distance);
        for (const arcs of [2, 3]) {
            const mesh = block(arcs);
            expect(await push(mesh, wallOf(mesh), distance)).toBeCloseTo(expected, 6);
        }
    });

    it('is left as it was where the push is refused', async () => {
        const mesh = block(2), before = mesh.vertices.size, had = volume(mesh);
        const pushed = await offset(meshVerbContext(mesh), { mode: 'push', faceIds: [wallOf(mesh).id], distance: 2.5 });
        expect(pushed.ok).toBe(false);
        expect(mesh.vertices.size).toBe(before);
        expect(volume(mesh)).toBeCloseTo(had, 9);
        expect(valid(mesh)).toEqual([]);
    });
});
