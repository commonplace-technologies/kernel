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
});
