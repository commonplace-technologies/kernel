/**
 * The push judge (`stepIntent.ts`) must pass right pushes and pulls,
 * and catch ones that went the wrong distance or moved the wrong face.
 */
import { beforeAll, describe, expect, it } from 'vitest';
import { draw, mirror, offset } from '../../../../../packages/kernel/src/kernel';
import { HalfEdgeMesh, type Face } from '../../../../../packages/kernel/src/core/half-edge/HalfEdgeMesh';
import { meshVerbContext } from '../../../../../packages/kernel/src/core/kernelApi';
import { setMeshPostconditionGate } from '../../../../../packages/kernel/src/core/commands/MeshPostconditionGate';
import { RESOLUTION_REL } from '../../../../../packages/kernel/src/core/math/tolerances/basis';
import { closedSoup } from './secondJudge';
import { FuzzDocument, runStep, type VerbStep } from './VerbFuzzer';
import { madeVolumeBreaks, mirrorBefore, mirrorBreaks, pushBefore, pushBreaks, revolveVolume } from './stepIntent';

type P3 = [number, number, number];

async function box(at: P3, size: P3): Promise<HalfEdgeMesh> {
    const m = new HalfEdgeMesh();
    const [x, y, z] = at, [w, d, h] = size;
    const r = await draw.cuboid(meshVerbContext(m), {
        base: { kind: 'rectangle', corners: [[x, y, z], [x + w, y, z], [x + w, y + d, z], [x, y + d, z]] },
        height: h,
    });
    if (!r.ok) throw new Error(`box: ${r.error?.code}`);
    return m;
}

/** The face whose vertices all have coordinate `axis` at `value`. */
function faceAt(m: HalfEdgeMesh, axis: number, value: number): Face {
    for (const f of m.faces.values()) if (m.getFaceVertices(f).every((v) => Math.abs(v.position.getComponent(axis) - value) < RESOLUTION_REL)) return f;
    throw new Error('no such face');
}

const push = (m: HalfEdgeMesh, f: Face, distance: number) => offset(meshVerbContext(m), { mode: 'push', faceIds: [f.id], distance });

beforeAll(() => { setMeshPostconditionGate(true); });

describe('push and pull', () => {
    for (const d of [0.5, -0.5]) {
        it(`passes a right ${d > 0 ? 'pull' : 'push'} and knows its volume`, async () => {
            const m = await box([0, 0, 0], [2, 1, 1]);
            const before = pushBefore(m, faceAt(m, 2, 1), d, 3)!;
            expect(before.want).toBeCloseTo(2 + 2 * d, 12);
            expect((await push(m, faceAt(m, 2, 1), d)).ok).toBe(true);
            expect(pushBreaks(before, m)).toEqual([]);
        });
        it(`catches a ${d > 0 ? 'pull' : 'push'} that went 1% further`, async () => {
            const m = await box([0, 0, 0], [2, 1, 1]);
            const before = pushBefore(m, faceAt(m, 2, 1), d, 3)!;
            expect((await push(m, faceAt(m, 2, 1), d * 1.01)).ok).toBe(true);
            expect(pushBreaks(before, m).some((s) => s.includes('volume'))).toBe(true);
        });
    }

    it('catches a pull of the wrong face (same volume, wrong place)', async () => {
        const m = await box([0, 0, 0], [1, 1, 1]);
        const before = pushBefore(m, faceAt(m, 2, 1), 1, 5)!;
        expect((await push(m, faceAt(m, 0, 1), 1)).ok).toBe(true);
        expect(pushBreaks(before, m).some((s) => s.includes('membership'))).toBe(true);
    });

    it('judges a box top, and not a face that bounds no solid', async () => {
        const m = await box([0, 0, 0], [2, 2, 1]);
        expect(pushBefore(m, faceAt(m, 2, 1), 0.5, 1)).not.toBeNull();
        const open = new HalfEdgeMesh();
        await draw.rectangle(meshVerbContext(open), { corners: [[0, 0, 0], [1, 0, 0], [1, 1, 0], [0, 1, 0]] });
        expect(pushBefore(open, [...open.faces.values()][0], 0.5, 1)).toBeNull();
    });
});

describe('move and wall', () => {
    const run = (m: HalfEdgeMesh, mode: 'move' | 'wall', f: Face, distance: number) => offset(meshVerbContext(m), { mode, faceIds: [f.id], edgeIds: [], vertexIds: [], distance });

    for (const d of [0.5, -0.25]) {
        it(`passes a move of ${d}, and catches one that went 1% further`, async () => {
            const m = await box([0, 0, 0], [2, 2, 1]);
            const before = pushBefore(m, faceAt(m, 2, 1), d, 3, 'move')!;
            expect(before.want).toBeCloseTo(4 + 4 * d, 12);
            expect((await run(m, 'move', faceAt(m, 2, 1), d)).ok).toBe(true);
            expect(pushBreaks(before, m)).toEqual([]);
            const far = await box([0, 0, 0], [2, 2, 1]);
            expect((await run(far, 'move', faceAt(far, 2, 1), d * 1.01)).ok).toBe(true);
            expect(pushBreaks(before, far).length).toBeGreaterThan(0);
        });
    }

    for (const d of [0.1, -0.1]) {
        it(`passes a wall of ${d} on a lone sheet, and catches one 1% thicker`, async () => {
            const sheet = async () => {
                const m = new HalfEdgeMesh();
                await draw.rectangle(meshVerbContext(m), { corners: [[0, 0, 0], [3, 0, 0], [3, 2, 0], [0, 2, 0]] });
                return m;
            };
            const m = await sheet();
            const before = pushBefore(m, [...m.faces.values()][0], d, 3, 'wall')!;
            expect(before.want).toBeCloseTo(0.6, 12);
            expect((await run(m, 'wall', [...m.faces.values()][0], d)).ok).toBe(true);
            expect(pushBreaks(before, m)).toEqual([]);
            const thick = await sheet();
            expect((await run(thick, 'wall', [...thick.faces.values()][0], d * 1.01)).ok).toBe(true);
            expect(pushBreaks(before, thick).length).toBeGreaterThan(0);
        });
    }

    it('a wall beside a solid is held to the union of the two, and a solid lost is caught', async () => {
        const m = new HalfEdgeMesh();
        await draw.rectangle(meshVerbContext(m), { corners: [[0, 0, 0], [3, 0, 0], [3, 2, 0], [0, 2, 0]] });
        const sheet = [...m.faces.values()][0];
        await draw.cuboid(meshVerbContext(m), { base: { kind: 'rectangle', corners: [[5, 0, 0], [6, 0, 0], [6, 1, 0], [5, 1, 0]] }, height: 1 });
        const before = pushBefore(m, sheet, 0.1, 3, 'wall')!;
        expect(before.want).toBeCloseTo(1.6, 12);
        expect((await run(m, 'wall', sheet, 0.1)).ok).toBe(true);
        expect(pushBreaks(before, m)).toEqual([]);
        const slabOnly = new HalfEdgeMesh();
        await draw.rectangle(meshVerbContext(slabOnly), { corners: [[0, 0, 0], [3, 0, 0], [3, 2, 0], [0, 2, 0]] });
        expect((await run(slabOnly, 'wall', [...slabOnly.faces.values()][0], 0.1)).ok).toBe(true);
        expect(pushBreaks(before, slabOnly).length).toBeGreaterThan(0);
    });

    it('a move beside another solid is still judged by membership, and one that went further is caught', async () => {
        const two = async () => {
            const m = await box([0, 0, 0], [2, 2, 1]);
            await draw.cuboid(meshVerbContext(m), { base: { kind: 'rectangle', corners: [[5, 0, 0], [6, 0, 0], [6, 1, 0], [5, 1, 0]] }, height: 2 });
            return m;
        };
        const m = await two();
        const before = pushBefore(m, faceAt(m, 2, 1), 0.5, 3, 'move')!;
        expect(before.want).toBeNull();
        expect(before.clear).toBe(true);
        expect((await run(m, 'move', faceAt(m, 2, 1), 0.5)).ok).toBe(true);
        expect(pushBreaks(before, m)).toEqual([]);
        const far = await two();
        expect((await run(far, 'move', faceAt(far, 2, 1), 0.6)).ok).toBe(true);
        expect(pushBreaks(before, far).length).toBeGreaterThan(0);
    });

    it('judges a wall only on a lone sheet face, not on a solid\'s face', async () => {
        const m = await box([0, 0, 0], [2, 2, 1]);
        expect(pushBefore(m, faceAt(m, 2, 1), 0.1, 1, 'wall')).toBeNull();
    });
});

describe('drawn sizes', () => {
    it('a box holds width × depth × height, and one a little taller does not', async () => {
        expect(madeVolumeBreaks('box', await box([0, 0, 0], [2, 3, 0.5]), 3)).toEqual([]);
        expect(madeVolumeBreaks('box', await box([0, 0, 0], [2, 3, 0.505]), 3).length).toBe(1);
    });
    it('a revolve by its angle, and a circle by Pappus', () => {
        expect(revolveVolume(1, 2, 1, 360, false)).toBeCloseTo(Math.PI * 3, 12);
        expect(revolveVolume(1, 3, 2, 180, true)).toBeCloseTo(Math.PI * 1 * Math.PI * 2, 12);
    });
});

describe('drawn sizes, through the fuzzer', () => {
    async function judged(step: VerbStep): Promise<{ doc: FuzzDocument; intent: () => string[] }> {
        const doc = new FuzzDocument();
        doc.judge = true;
        const ran = await runStep(doc, step);
        expect(ran?.result.ok).toBe(true);
        expect(ran?.intent).toBeDefined();
        return { doc, intent: ran!.intent! };
    }
    const cylinder = (wedge: number, axis: number, height: number): VerbStep => ({ op: 'cylinder', root: false, at: [1, 2, 1], radius: 2, height, axis, wedge, jitter: 0 });

    it('a whole cylinder and its wedges hold their volume, on each axis and upside down', async () => {
        for (const [wedge, axis, height] of [[0, 0, 2], [1, 1, 3], [2, 2, -2], [3, 0, 1]]) expect((await judged(cylinder(wedge, axis, height))).intent()).toEqual([]);
    });

    it('a cylinder that comes out another size is caught', async () => {
        const { doc, intent } = await judged(cylinder(0, 0, 2));
        // The check reads the step's mesh when it runs: a taller cylinder drawn in its place is a wrong answer.
        expect((await runStep(doc, cylinder(0, 0, 3)))?.result.ok).toBe(true);
        expect(intent().length).toBe(1);
    });

    it('a revolved rectangle or circle, on the axis or off it, holds its volume at each angle', async () => {
        for (const [inner, degrees, circle] of [[0, 360, false], [1, 90, false], [2, 180, true], [1, 270, true]] as const) {
            expect((await judged({ op: 'revolve', inner, width: 2, height: 3, degrees, circle })).intent()).toEqual([]);
        }
    });
});

describe('mirror', () => {
    it('a copy lands on the far side of the plane, and one left in place is caught', async () => {
        const m = await box([0, 0, 0], [1, 1, 1]);
        const before = mirrorBefore(m, [2, 0, 0], [1, 0, 0], true)!;
        expect((await mirror(meshVerbContext(m), { plane: { origin: [2, 0, 0], normal: [1, 0, 0] }, copy: true })).ok).toBe(true);
        expect(mirrorBreaks(before, m)).toEqual([]);
        const unmoved = await box([0, 0, 0], [1, 1, 1]);
        expect(mirrorBreaks(before, unmoved).length).toBe(1);
        expect(closedSoup(m).length).toBeGreaterThan(0);
    });
    it('a reflection in a diagonal plane is checked corner by corner', async () => {
        const m = await box([0, 0, 0], [2, 1, 1]);
        const n: [number, number, number] = [Math.SQRT1_2, -Math.SQRT1_2, 0];
        const before = mirrorBefore(m, [3, 0, 0], n, false)!;
        expect((await mirror(meshVerbContext(m), { plane: { origin: [3, 0, 0], normal: n }, copy: false })).ok).toBe(true);
        expect(mirrorBreaks(before, m)).toEqual([]);
        // The same solid a little off its reflection stays inside the reflected corners' box, and is caught by its corners.
        const shifted = await box([0, 0, 0], [2, 1, 1]);
        expect((await mirror(meshVerbContext(shifted), { plane: { origin: [3.1, 0, 0], normal: n }, copy: false })).ok).toBe(true);
        expect(mirrorBreaks(before, shifted).length).toBe(1);
    });

    it('a step that succeeds and leaves nothing is caught', () => {
        expect(madeVolumeBreaks('box', new HalfEdgeMesh(), 1).length).toBe(1);
    });
});
