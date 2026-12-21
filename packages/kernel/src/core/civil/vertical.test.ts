import { describe, expect, it } from 'vitest';
import { alignmentFromDesign, CivilRefusal, type CantSegment, type VerticalSegment } from './index.testutil';

const close = (a: number, b: number, tol = 1e-12) => expect(Math.abs(a - b)).toBeLessThan(tol);
const line = [{ kind: 'LINE' as const, start: [0, 0] as [number, number], startDirection: 0, length: 300 }];

/** Grade +2% to a 200 m sag-free crest parabola to −1%, then −1%. */
const profile: VerticalSegment[] = [
    { kind: 'CONSTANTGRADIENT', startDistAlong: 0, horizontalLength: 50, startHeight: 100, startGradient: 0.02, endGradient: 0.02 },
    { kind: 'PARABOLICARC', startDistAlong: 50, horizontalLength: 200, startHeight: 101, startGradient: 0.02, endGradient: -0.01 },
    { kind: 'CONSTANTGRADIENT', startDistAlong: 250, horizontalLength: 50, startHeight: 101 + 200 * 0.005, startGradient: -0.01, endGradient: -0.01 },
];

describe('profile', () => {
    it('heights, grades and curvature in closed form, joined without gaps', () => {
        const a = alignmentFromDesign({ horizontal: line, vertical: profile });
        expect(a.profileGaps).toEqual([]);
        close(a.heightAt(25).height, 100.5);
        const mid = a.heightAt(150);
        close(mid.height, 101 + 0.02 * 100 - (0.03 * 100 * 100) / 400);
        close(mid.grade, 0.005);
        expect(mid.curvature).toBeLessThan(0);
        close(a.heightAt(300).height, 102 - 0.5);
    });
    it('a circular arc meets its grades and has curvature 1/R', () => {
        const a = alignmentFromDesign({ horizontal: line, vertical: [{ kind: 'CIRCULARARC', startDistAlong: 0, horizontalLength: 100, startHeight: 10, startGradient: -0.5, endGradient: -1 }] });
        close(a.heightAt(0).grade, -0.5);
        close(a.heightAt(100).grade, -1, 1e-12);
        close(a.heightAt(100).height, 10 - 384.773458895502 * (Math.cos(Math.atan(-0.5)) - Math.cos(Math.atan(-1))), 1e-9);
        close(a.heightAt(40).curvature, -1 / 384.773458895502, 1e-12);
    });
    it('reports a profile that jumps, refuses outside it and the vertical clothoid', () => {
        const a = alignmentFromDesign({ horizontal: line, vertical: [profile[0], { ...profile[1], startHeight: 101.2 }] });
        expect(a.profileGaps.map((g) => g.layout)).toEqual(['vertical']);
        expect(() => a.heightAt(280)).toThrow(CivilRefusal);
        try { alignmentFromDesign({ horizontal: line, vertical: [{ ...profile[0], kind: 'CLOTHOID' }] }); } catch (e) { expect((e as CivilRefusal).code).toBe('not-yet'); }
    });
});

describe('cant and frames', () => {
    const shapes: CantSegment['kind'][] = ['LINEARTRANSITION', 'HELMERTCURVE', 'BLOSSCURVE', 'COSINECURVE', 'SINECURVE', 'VIENNESEBEND'];
    it('every transition runs start to end, half way at the middle', () => {
        for (const kind of shapes) {
            const a = alignmentFromDesign({ horizontal: line, cant: { railHeadDistance: 1.5, segments: [{ kind, startDistAlong: 0, horizontalLength: 100, startCantLeft: 0, endCantLeft: 0, startCantRight: 0, endCantRight: 0.15 }] } });
            close(a.cantAt(0).right, 0);
            close(a.cantAt(100).right, 0.15);
            close(a.cantAt(50).right, 0.075, 1e-12);
            close(a.cantAt(100).degrees, Math.asin(0.1) * 180 / Math.PI);
            close(a.cantAt(100).degrees, Math.asin(0.1) * 180 / Math.PI, 1e-10);
        }
    });
    it('a frame: tangent climbs with the grade, cant raising the right side tips up toward the left', () => {
        const a = alignmentFromDesign({
            horizontal: line, vertical: profile,
            cant: { railHeadDistance: 1.5, segments: [{ kind: 'CONSTANTCANT', startDistAlong: 0, horizontalLength: 300, startCantLeft: 0, startCantRight: 0.15 }] },
        });
        const f = a.frameAt(25);
        close(f.origin[2], 100.5);
        close(f.tangent[2] / f.tangent[0], 0.02);
        expect(f.up[1]).toBeGreaterThan(0); // +y is left of travel along +x
        expect(f.left[2]).toBeLessThan(0); // the left side is the low one
        const dot = (p: readonly number[], q: readonly number[]) => p[0] * q[0] + p[1] * q[1] + p[2] * q[2];
        close(dot(f.tangent, f.left), 0);
        close(dot(f.tangent, f.up), 0);
        close(dot(f.left, f.up), 0);
        close(dot(f.up, f.up), 1);
        close(Math.asin(f.up[1]), Math.asin(0.1), 1e-12);
    });
    it('a Viennese bend takes its cant angles from the cant layout', () => {
        const h = [{ kind: 'VIENNESEBEND' as const, start: [0, 0] as [number, number], startDirection: 0, startRadius: 300, endRadius: 0, length: 100, gravityCenterLineHeight: 1.8 }];
        const cant = { railHeadDistance: 1.5, segments: [{ kind: 'VIENNESEBEND' as const, startDistAlong: 0, horizontalLength: 100, startCantLeft: 0, endCantLeft: 0, startCantRight: 0.1, endCantRight: 0 }] };
        const viaLayout = alignmentFromDesign({ horizontal: h, cant }).at(100).point;
        const viaCallback = alignmentFromDesign({ horizontal: h, vienneseCant: () => ({ start: 0.1 / 1.5, end: 0 }) }).at(100).point;
        close(viaLayout[0], viaCallback[0], 1e-12);
        close(viaLayout[1], viaCallback[1], 1e-12);
        // The buildingSMART file of this case ends at (99.1273217097766, 12.1127676566614).
        close(viaLayout[0], 99.1273217097766, 1e-9);
        close(viaLayout[1], 12.1127676566614, 1e-9);
    });
});
