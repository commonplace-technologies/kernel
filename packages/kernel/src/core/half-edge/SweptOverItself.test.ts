/**
 * A thread's flank shifted along its axis past its pitch runs into its own
 * next turn: the solid it sweeps overlaps itself, and no Boolean can use
 * it. The push is refused at once; it used to run the exact union for
 * minutes, or over an hour (ABC 00069097, 0007-00076995, 0007-00071608).
 */
import { beforeAll, describe, expect, it } from 'vitest';
import { Vector3 } from '../math/linear';
import { loadDevelopedArcEvaluator } from './DevelopedArcCore';
import { freeformSweep } from './FreeformShift';
import { HalfEdgeMesh, type Face } from './HalfEdgeMesh';
import { addHelicalStrip } from './HelicalStrip.testutil';
import { loadHostPatchImpl } from './HostPatchCore';
import { computeSignedVolume } from './MeshValidator';
import { sweepsOverItself } from './SweptOverItself';

beforeAll(async () => { await Promise.all([loadDevelopedArcEvaluator(), loadHostPatchImpl()]); });

const PITCH = 0.25;

/** A flat flank of `turns` turns between radii 1 and 1.2. */
function flank(turns: number): { mesh: HalfEdgeMesh; face: Face } {
    const mesh = new HalfEdgeMesh();
    return { mesh, face: addHelicalStrip(mesh, { turns, pitch: PITCH, z0: 0, r0: 1, r1: 1.2, phase: 0 }) };
}

const up = (d: number) => new Vector3(0, 0, d);

describe('sweepsOverItself', () => {
    it('sees a flank of three turns run into itself past its pitch, either way, and not before it', () => {
        const { mesh, face } = flank(3);
        for (const side of [1, -1]) {
            expect(sweepsOverItself(mesh, face, up(side * 1.1 * PITCH))).toBe(true);
            expect(sweepsOverItself(mesh, face, up(side * 5 * PITCH))).toBe(true);
            expect(sweepsOverItself(mesh, face, up(side * 0.9 * PITCH))).toBe(false);
        }
    });

    it('leaves a flank of less than a turn at any distance', () => {
        const { mesh, face } = flank(0.75);
        for (const d of [0.5, 1.1, 5]) expect(sweepsOverItself(mesh, face, up(d * PITCH))).toBe(false);
    });

    it('leaves a shift across the axis, which the flank folds along, to the fold check', () => {
        const { mesh, face } = flank(3);
        expect(sweepsOverItself(mesh, face, new Vector3(0, 0, 0))).toBe(false);
    });
});

describe('freeformSweep of a thread flank', () => {
    /** The flank's sweep by `d` along its axis, whichever way its solid lies. */
    const swept = (d: number): HalfEdgeMesh | null => {
        const { mesh, face } = flank(3);
        return freeformSweep(mesh, face, up(d)) ?? freeformSweep(mesh, face, up(-d));
    };

    it('is a solid facing out short of the pitch, and none past it', () => {
        const solid = swept(0.5 * PITCH)!;
        // The annulus between the radii, three turns of it, times the distance.
        expect(computeSignedVolume(solid) / (3 * Math.PI * (1.2 ** 2 - 1) * 0.5 * PITCH)).toBeCloseTo(1, 2);
        expect(swept(1.1 * PITCH)).toBeNull();
    });
});
