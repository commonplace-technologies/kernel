/**
 * A round hole widened, or a drilled hole's cone end pushed deeper, until it
 * runs into a slot that shares no edge with it: the slide leaves the hole's
 * own outline sound, and its wall through the slot's faces (validator rule
 * 45). The push is cut like one past its slide's reach
 * (`pushCylinderWallPastReach`; ABC 00069162, 00061888). Volumes against
 * closed forms and against the same hole cut wide in one go.
 */
import { beforeAll, describe, expect, it } from 'vitest';
import { loadKernel, offset } from '../../kernel/index';
import { exactBoolean } from '../bsp/ExactBoolean';
import { addCuboidShell, closeBottomFromNullFaceLoop } from '../half-edge/CuboidBuilder';
import { buildMonogonSolid } from '../half-edge/DevelopedArcTrim.testutil';
import { HalfEdgeMesh, type Face } from '../half-edge/HalfEdgeMesh';
import { computeMassProperties } from '../half-edge/MassProperties';
import { validateMesh } from '../half-edge/MeshValidator';
import { meshVerbContext } from '../kernelApi';
import { Vector3 } from '../math/linear';

beforeAll(async () => { await loadKernel(); }, 60_000);

const box = (min: [number, number, number], max: [number, number, number]): HalfEdgeMesh => {
    const mesh = new HalfEdgeMesh();
    addCuboidShell(mesh, { min: new Vector3(...min), max: new Vector3(...max) });
    return mesh;
};
/** A cone frustum from `z` up `h`: a cylinder where `r1` is `r0`. */
const frustum = (z: number, r0: number, r1: number, h: number): HalfEdgeMesh => buildMonogonSolid({ center: new Vector3(0, 0, z), radius: r0, height: h, scale: r1 / r0 }).mesh;
function less(a: HalfEdgeMesh, ...parts: HalfEdgeMesh[]): HalfEdgeMesh {
    return parts.reduce((mesh, part) => {
        const r = exactBoolean(mesh, part, 'difference');
        if (r.kind !== 'exact') throw new Error(r.reason);
        return r.mesh;
    }, a);
}
const volume = (mesh: HalfEdgeMesh): number => computeMassProperties(mesh).volume ?? Number.NaN;
/** The face closed round the axis that has a corner `at` from it at height `z`. */
const wallAt = (mesh: HalfEdgeMesh, at: number, z: number): Face => [...mesh.faces.values()].find((f) => mesh.getFaceHalfEdges(f).some((h) => h.twin?.face === f)
    && mesh.getFaceVertices(f).some((v) => Math.abs(Math.hypot(v.position.x, v.position.y) - at) < 1e-9 && Math.abs(v.position.z - z) < 1e-9))!;
async function pushed(mesh: HalfEdgeMesh, wall: Face, distance: number): Promise<number> {
    const done = await offset(meshVerbContext(mesh), { mode: 'push', faceIds: [wall.id], distance });
    expect(done.ok ? null : done.error.message).toBeNull();
    expect(validateMesh(mesh, '+1', { expectClosed: true, checkFacesMeet: true })).toEqual([]);
    return volume(mesh);
}

describe('a hole through a block with a slot beside it', () => {
    /** 20 x 20 x 10, a slot 2 high cut in from its side to 5 from the axis of a hole of radius 2. */
    const block = (r: number): HalfEdgeMesh => less(box([-10, -10, 0], [10, 10, 10]), box([5, -11, 4], [11, 11, 6]), frustum(-1, r, r, 12));
    const drilled = (): HalfEdgeMesh => less(box([-10, -10, 0], [10, 10, 10]), box([5, -11, 4], [11, 11, 6]), frustum(0, 2, 2, 10));

    it('widened short of the slot, it slides', async () => {
        const mesh = drilled();
        expect(await pushed(mesh, wallAt(mesh, 2, 0), -2)).toBeCloseTo(4000 - 200 - 160 * Math.PI, 6);
    });

    it('widened into the slot, it is cut as a wider hole is', async () => {
        const mesh = drilled();
        expect(await pushed(mesh, wallAt(mesh, 2, 0), -5)).toBeCloseTo(volume(block(7)), 6);
    });
});

describe('a drilled hole with a slot under its cone end', () => {
    /** The drill: radius 2 from z = 10 down to z = 5, then a cone to a point at z = 3. */
    const drill = (): HalfEdgeMesh => {
        const mesh = new HalfEdgeMesh();
        const { face } = mesh.makeCircleEdge(new Vector3(0, 0, 10), 2, new Vector3(0, 0, -1));
        const back = face.outerLoop!.twin!, out: { topFace?: Face } = {};
        mesh.extrudeFace(face, 5, out);
        mesh.extrudeFace(out.topFace ?? face, 2, undefined, 0);
        closeBottomFromNullFaceLoop(mesh, back);
        return mesh;
    };
    /** The hole, radius 2 down to z = 5, ends in a cone with its tip at z = 3; the slot runs from z = 1 to z = 2. */
    const block = (): HalfEdgeMesh => less(box([-10, -10, 0], [10, 10, 10]), box([-5, -11, 1], [11, 11, 2]), drill());
    const START = 4000 - 300 - 20 * Math.PI - 8 * Math.PI / 3;
    /** What a cone 45 degrees steep, `h` deep past the slot's top, has in the slot. */
    const inSlot = (h: number): number => Math.PI * h ** 3 / 3;

    it('starts as said', () => { expect(volume(block())).toBeCloseTo(START, 6); });

    it.each([['short of the slot', 0.5, 0], ['into the slot', 1.5, inSlot(0.5)], ['past the slot', 2.5, inSlot(1.5) - inSlot(0.5)]])('pushed deeper %s', async (_, deeper, free) => {
        const mesh = block();
        expect(await pushed(mesh, wallAt(mesh, 0, 3), -deeper / Math.SQRT2)).toBeCloseTo(START - 4 * Math.PI * deeper + free, 6);
    });
});
