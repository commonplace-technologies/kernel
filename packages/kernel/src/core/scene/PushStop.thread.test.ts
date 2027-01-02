/**
 * The side of a screw thread stops where there is nothing left to fill or
 * cut (decision 2027-01-01, kernel issue (#948); ABC 0007 00071608):
 * pulled out, where the groove beside it is full; pushed in, where the
 * ridge behind it is gone. A longer push names that distance; one within
 * the tolerance of it lands on it.
 */
import { beforeAll, describe, expect, it } from 'vitest';
import { Vector3 } from '../math/linear';
import { loadDevelopedArcEvaluator } from '../half-edge/DevelopedArcCore';
import { HalfEdgeMesh, type Face } from '../half-edge/HalfEdgeMesh';
import { addHelicalStrip } from '../half-edge/HelicalStrip.testutil';
import { loadHostPatchImpl } from '../half-edge/HostPatchCore';
import { offsetFaceNormal } from '../half-edge/OffsetFaceBoundary';
import { threadPushLimit } from '../half-edge/ThreadPushLimit';
import { toleranceContext } from '../ToleranceContext';
import { pushStop } from './PushStop';

beforeAll(async () => { await Promise.all([loadDevelopedArcEvaluator(), loadHostPatchImpl()]); });

const PITCH = 0.25, GROOVE = 0.1, RIDGE = PITCH - GROOVE;
const all = () => undefined;

/** One side of a thread between radii 1 and 1.2, and the facing side `GROOVE` above it, leaning `lean` farther off at the crest. */
function thread(turns: number, lean = 0): { mesh: HalfEdgeMesh; face: Face; far: Face } {
    const mesh = new HalfEdgeMesh(), strip = (z0: number, by: number) => addHelicalStrip(mesh, { turns, pitch: PITCH, z0, r0: 1, r1: 1.2, phase: 0, lean: by });
    return { mesh, face: strip(0, 0), far: strip(GROOVE, lean) };
}

describe('threadPushLimit', () => {
    it('is the width of the groove one way, and of the ridge the other', () => {
        const { mesh, face } = thread(4);
        expect(threadPushLimit(mesh, face, new Vector3(0, 0, 1), all)).toBeCloseTo(GROOVE, 9);
        expect(threadPushLimit(mesh, face, new Vector3(0, 0, -1), all)).toBeCloseTo(RIDGE, 9);
    });

    it('is the groove at its widest, along the crest', () => {
        const { mesh, face } = thread(4, 0.03);
        expect(threadPushLimit(mesh, face, new Vector3(0, 0, 1), all)).toBeCloseTo(GROOVE + 0.03, 8);
        expect(threadPushLimit(mesh, face, new Vector3(0, 0, -1), all)).toBeCloseTo(RIDGE, 8);
    });

    it('is none for a push that stops short of it', () => {
        const { mesh, face } = thread(4);
        expect(threadPushLimit(mesh, face, new Vector3(0, 0, 1), all, 0.9 * GROOVE)).toBeNull();
        expect(threadPushLimit(mesh, face, new Vector3(0, 0, 1), all, 1.1 * GROOVE)).toBeCloseTo(GROOVE, 9);
    });

    it('is none for a strip of less than a turn, or one with no facing side of its own solid (a nut\'s)', () => {
        const short = thread(0.75), { mesh, face } = thread(4);
        expect(threadPushLimit(short.mesh, short.face, new Vector3(0, 0, 1), all)).toBeNull();
        expect(threadPushLimit(mesh, face, new Vector3(0, 0, 1), () => new Set([face.id]))).toBeNull();
    });
});

describe('pushStop on a thread\'s side', () => {
    const stop = (distance: number) => {
        const { mesh, face } = thread(4);
        return { up: offsetFaceNormal(mesh, face).z > 0, stop: pushStop(mesh, face, { distance, shear: new Vector3(), operandSign: () => '+1' }, (d) => d.toFixed(3)) };
    };
    // The distance that goes up the axis, across the groove.
    const sign = () => (stop(0).up ? 1 : -1);

    it('refuses a push past it, and names it', () => {
        for (const [way, width] of [[1, GROOVE], [-1, RIDGE]]) {
            const s = way * sign(), { stop: r } = stop(s * 1.2 * width);
            if (r?.kind !== 'too-far') throw new Error(`${r?.kind}`);
            expect(r.stops).toHaveLength(1);
            expect(r.stops[0]).toBeCloseTo(s * width, 9);
            expect(r.said.detail).toContain(width.toFixed(3));
            expect(r.said.detail).toContain(s > 0 ? 'fills the groove' : 'removes the ridge');
        }
    });

    it('lands a push within the tolerance of it, and leaves a shorter one to the plan', () => {
        const s = sign(), off = toleranceContext.linear / 2;
        for (const d of [GROOVE - off, GROOVE, GROOVE + off]) {
            const { stop: r } = stop(s * d);
            if (r?.kind !== 'lands') throw new Error(`${r?.kind}`);
            expect(r.distance).toBeCloseTo(s * GROOVE, 9);
        }
        expect(stop(s * 0.9 * GROOVE).stop).toBeNull();
    });
});
