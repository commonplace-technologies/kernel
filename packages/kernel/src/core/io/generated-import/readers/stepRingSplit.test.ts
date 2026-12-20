/**
 * A band given without a seam whose circles' vertices cannot move (a
 * neighbor's seam ends at each) and whose meridian through them crosses a
 * hole: the seam is made where the meridian is clear, on a vertex cut into
 * each circle there (`stepRingSplit.ts`), never across the hole (ABC
 * 00067966: a cylinder with a window cut through its underside, read as a
 * band with a handle, genus 4 where the part has 3).
 */
import { describe, expect, it } from 'vitest';
import '../../../kernel';
import { readStep } from '../../../../../../kernel-step/src/stepApi';
import { computeEulerPoincareCounts } from '../../../half-edge/MeshValidator';
import { computeMassProperties } from '../../../half-edge/MassProperties';
import { StepTestFile } from './stepReader.testFile.testutil';
import { splitRingTrims } from './stepRingSplit';
import { meshOf } from '../../../half-edge/ModelTable';

const R = 10;
/** The angle the file's seams and every circle's vertex are at. */
const SEAM = Math.PI;
/** The window's half width round the axis. */
const HALF = Math.PI / 4;

/**
 * A rod of radius 10 mm about +z from 0 to 30, its wall three cylinder
 * faces: 0 to 10 and 20 to 30 each seamed by the file at `SEAM`, 10 to 20
 * given as a band (its two whole circles, no seam) with a window from 12
 * to 18 across `SEAM`, and the window's own face, on the same cylinder,
 * filling it. Closed and of genus 0.
 */
function rodWithWindow(): Uint8Array {
    return StepTestFile.solid((b) => {
        const cylinder = () => b.add(`CYLINDRICAL_SURFACE('',#${b.frame([0, 0, 0])},${R}.)`);
        const at = (a: number, z: number) => [R * Math.cos(a), R * Math.sin(a), z];
        const rings = [0, 10, 20, 30].map((z) => b.ring(z, R, SEAM));
        const seamed = (lo: number, hi: number, z0: number, z1: number) => {
            const seam = b.line(b.vertexOf(lo), b.vertexOf(hi), at(SEAM, z0), at(SEAM, z1));
            return b.face([b.bound(b.loop([[lo, true], [seam, true], [hi, false], [seam, false]]), true)], cylinder(), true);
        };
        // The window's corners: A, B along z = 12 and D, C along z = 18, from SEAM − HALF to SEAM + HALF.
        const [A, B, C, D] = [[SEAM - HALF, 12], [SEAM + HALF, 12], [SEAM + HALF, 18], [SEAM - HALF, 18]].map(([a, z]) => b.vertex(at(a, z)));
        const arc = (p: number, q: number, z: number) => b.add(`EDGE_CURVE('',#${p},#${q},#${b.add(`CIRCLE('',#${b.frame([0, 0, z])},${R}.)`)},.T.)`);
        const ab = arc(A, B, 12), dc = arc(D, C, 18);
        const ad = b.line(A, D, at(SEAM - HALF, 12), at(SEAM - HALF, 18)), bc = b.line(B, C, at(SEAM + HALF, 12), at(SEAM + HALF, 18));
        const window = b.loop([[ad, true], [dc, true], [bc, false], [ab, false]]);
        const band = b.face([b.bound(b.loop([[rings[1], true]]), true), b.bound(b.loop([[rings[2], false]])), b.bound(window)], cylinder(), true);
        const pane = b.face([b.bound(b.loop([[ab, true], [bc, true], [dc, false], [ad, false]]), true)], cylinder(), true);
        return [b.disc(rings[0], 0, false), seamed(rings[0], rings[1], 0, 10), band, pane, seamed(rings[2], rings[3], 20, 30), b.disc(rings[3], 30, true)];
    });
}

describe('a band whose circles cannot move, its meridian through a hole', () => {
    it('is seamed where the meridian is clear: the rod reads closed, of genus 0, its volume whole', async () => {
        const r = await readStep(rodWithWindow());
        expect(r.ok).toBe(true);
        const bodies = r.ok ? r.bodies : [];
        expect(bodies).toHaveLength(1);
        const mesh = meshOf(bodies[0].model);
        expect(bodies[0].open).toBe(false);
        expect(computeEulerPoincareCounts(mesh)).toMatchObject({ C: 1, G: 0 });
        // Read in meters.
        expect(computeMassProperties(mesh).volume / (Math.PI * R * R * 30 * 1e-9) - 1).toBeCloseTo(0, 6);
    });
});

describe('splitRingTrims', () => {
    it('cuts each use of the ring at the new vertex, either way round', () => {
        const ring = { edge: 4, rev: false, sv: 1, ev: 1 }, other = { edge: 2, rev: false, sv: 1, ev: 1 };
        expect(splitRingTrims([ring], 4, 9, 1, 7)).toEqual([{ edge: 4, rev: false, sv: 1, ev: 7 }, { edge: 9, rev: false, sv: 7, ev: 1 }]);
        expect(splitRingTrims([{ ...ring, rev: true }], 4, 9, 1, 7)).toEqual([{ edge: 9, rev: true, sv: 1, ev: 7 }, { edge: 4, rev: true, sv: 7, ev: 1 }]);
        const untouched = [other];
        expect(splitRingTrims(untouched, 4, 9, 1, 7)).toBe(untouched);
    });
});
