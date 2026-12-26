/**
 * A flat face with slots cut in from its edges, their walls leaning, pulled
 * out past where the slots part it, where the parts grow together again,
 * and where a slot's mouth closes and leaves a hole. The volume grown is
 * the outline's prism less what the slots take of it, worked out by hand.
 */
import { beforeAll, describe, expect, it } from 'vitest';
import { exactBoolean } from '../bsp/ExactBoolean';
import { loadExactCarve } from '../bsp/TrimmedRailDrill';
import { meshVerbContext } from '../commands/MeshHistory';
import { addCuboidShell, addPolygonPrismShell } from '../half-edge/CuboidBuilder';
import { HalfEdgeMesh } from '../half-edge/HalfEdgeMesh';
import { computeSignedVolume, validateMesh } from '../half-edge/MeshValidator';
import { loadKernel } from '../kernelLoad';
import { Vector3 } from '../math/linear';
import { pushFaceVerb } from '../verbs/offsetVerb';

const DEPTH = 1.5;
/** A slot's outline at height `t` over the block's top. */
type Slot = (t: number) => [number, number][];

/** A 6 × 6 block, its top at z = 0, the `slots` cut through it. */
function slotted(slots: readonly Slot[]): HalfEdgeMesh {
    let block = new HalfEdgeMesh();
    addCuboidShell(block, { min: new Vector3(-3, -3, -DEPTH), max: new Vector3(3, 3, 0) });
    for (const slot of slots) {
        const [low, high] = [-DEPTH - 0.1, 0.1], cutter = new HalfEdgeMesh();
        const foot = slot(low), head = slot(high);
        addPolygonPrismShell(cutter, foot.map(([x, y]) => new Vector3(x, y, low)), high - low);
        const tops = [...cutter.vertices.values()].filter((v) => v.position.z > 0);
        const at = foot.map(([x, y]) => tops.find((v) => Math.hypot(v.position.x - x, v.position.y - y) < 1e-9)!);
        at.forEach((v, i) => v.position.set(head[i][0], head[i][1], high));
        const cut = exactBoolean(block, cutter, 'difference');
        if (cut.kind !== 'exact') throw new Error(`${cut.stage} ${cut.reason}`);
        block = cut.mesh;
    }
    return block;
}

/** What the block grows by when its top is pulled out by `d`. */
async function grown(slots: readonly Slot[], d: number): Promise<number> {
    const mesh = slotted(slots), before = computeSignedVolume(mesh);
    expect(validateMesh(mesh, '+1', { expectClosed: true })).toEqual([]);
    const top = [...mesh.faces.values()].find((f) => mesh.getFaceVertices(f, 'outer').every((v) => Math.abs(v.position.z) < 1e-9))!;
    const r = await pushFaceVerb(meshVerbContext(mesh), { faceId: top.id, distance: d });
    expect(r.error).toBeUndefined();
    expect(validateMesh(mesh, '+1', { expectClosed: true })).toEqual([]);
    return computeSignedVolume(mesh) - before;
}

describe('a slotted face pulled out', () => {
    beforeAll(async () => { await loadKernel(); await loadExactCarve(); });

    // One slot from the left to x = 1, one from the right to x = −1, each 1 wide. They move toward one another by half a
    // unit for each unit up: they part the top from 2 on, lie over one another at 3 and let it grow together again at 4.
    const left: Slot = (t) => [[-4, t / 2 - 2], [1, t / 2 - 2], [1, t / 2 - 1], [-4, t / 2 - 1]];
    const right: Slot = (t) => [[-1, 1 - t / 2], [4, 1 - t / 2], [4, 2 - t / 2], [-1, 2 - t / 2]];
    it.each([[1, 28], [3, 84 + 1], [5, 140 + 2]])('by %d, past where two slots part it and where the parts meet again', async (d, volume) => {
        expect(await grown([left, right], d)).toBeCloseTo(volume, 9);
    });

    // A slot 4 long, 1 wide at its mouth and 3 at its end, its walls closing in by a quarter each for each unit up: its
    // mouth closes at 2, and what is left of it is a three-cornered hole.
    const wedge: Slot = (t) => {
        const half = (x: number): number => 0.5 + (x + 3) / 4 - t / 4;
        return [[-3.1, -half(-3.1)], [1, -half(1)], [1, half(1)], [-3.1, half(-3.1)]];
    };
    it.each([[1, 36 - 7], [3, 108 - 12 - (16 / 3) * (1 - 0.75 ** 3)]])('by %d, past where a slot closes behind itself into a hole', async (d, volume) => {
        expect(await grown([wedge], d)).toBeCloseTo(volume, 9);
    });
});
