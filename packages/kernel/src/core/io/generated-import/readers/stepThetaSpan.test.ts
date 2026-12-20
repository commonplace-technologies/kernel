/**
 * A band all the way round a torus's tube between two meridian circles (a
 * pipe's elbow, ABC 00066772, 00064331, 00068139): the arc of `θ` it spans
 * is read off the loops' directions, not the order their `θ` come in.
 */
import { describe, expect, it } from 'vitest';
import { RevolvedSurface, sphereAwayFromPoles } from './stepSurface';
import { orderElbowBand, seamRuns, thetaBulge } from './stepThetaSpan';

/** A whole meridian circle at `theta`, run toward larger `m` or smaller. */
const meridian = (theta: number, up: boolean) => ({
    samples: [Array.from({ length: 9 }, (_, k) => ({ theta, m: ((up ? k : -k) * 2 * Math.PI) / 8 }))],
});
const span = (loops: ReturnType<typeof meridian>[]) => {
    const extent = loops.map((l) => [l.samples[0][0].theta, l.samples[0][0].theta] as [number, number]);
    orderElbowBand(loops, extent, 1e-9);
    return extent;
};

describe('orderElbowBand', () => {
    it('spans from the loop running toward smaller m up to the other, across θ = 0 if need be', () => {
        // Face on the left of each loop in (θ, m): the one running down is its low end. From 5.5 up past 2π to 1 + 2π.
        expect(span([meridian(5.5, false), meridian(1, true)])).toEqual([[5.5, 5.5], [1 + 2 * Math.PI, 1 + 2 * Math.PI]]);
        // The other way round: from 1 up to 5.5, the loops as they were.
        expect(span([meridian(5.5, true), meridian(1, false)])).toEqual([[5.5, 5.5], [1, 1]]);
    });

    it('leaves loops that are not two whole meridian circles as they are', () => {
        const half = { samples: [Array.from({ length: 9 }, (_, k) => ({ theta: 2, m: (k * Math.PI) / 8 }))] };
        expect(span([meridian(5.5, false), half])).toEqual([[5.5, 5.5], [2, 2]]);
    });

    it('orders a band between two slanted cuts round the tube by the middles of their θ', () => {
        // Each loop goes once round the tube with θ swinging ±0.03 about its middle: the low one (running toward
        // smaller m) at 1.0, the high one at 1.06 but come in a turn below. The band is the thin arc 1.0..1.06,
        // so the high loop is moved up a turn.
        const slant = (mid: number, up: boolean) => ({
            samples: [Array.from({ length: 9 }, (_, k) => ({ theta: mid + 0.03 * Math.sin((k * Math.PI) / 4), m: ((up ? k : -k) * 2 * Math.PI) / 8 }))],
        });
        const loops = [slant(1.06 - 2 * Math.PI, true), slant(1, false)];
        const extent = loops.map((l) => [Math.min(...l.samples[0].map((q) => q.theta)), Math.max(...l.samples[0].map((q) => q.theta))] as [number, number]);
        orderElbowBand(loops, extent, 1e-9);
        expect(extent[0][0]).toBeCloseTo(1.03, 9);
        expect(extent[0][1]).toBeCloseTo(1.09, 9);
        expect(loops[0].samples[0][0].theta).toBeCloseTo(1.06, 9);
    });
});

describe('seamRuns', () => {
    it('cuts a trim where its m crosses the tube\'s seam and moves each run into the domain', () => {
        // m runs 1 → 1 + 2π along the trim, θ fixed: the seam at m = 3 + 2πk is crossed once, at f = 2 / 2π.
        const q = Array.from({ length: 33 }, (_, k) => ({ theta: 0.5, m: 1 + (k * 2 * Math.PI) / 32 }));
        const local = (f: number): [number, number] => [0.5, 1 + f * 2 * Math.PI];
        const runs = seamRuns(q, local, [undefined, 3], 'TOROIDAL_SURFACE');
        expect(runs).toHaveLength(2);
        expect(runs[0].fa).toBe(0);
        expect(runs[0].fb).toBeCloseTo(2 / (2 * Math.PI), 9);
        expect(runs[0].shift).toEqual([0, 2 * Math.PI]);
        expect(runs[1].fb).toBe(1);
        expect(runs[1].shift).toEqual([0, -0]);
    });

    it('leaves a trim whole when no wrap is asked for', () => {
        const q = [{ theta: 0, m: 0 }, { theta: 1, m: 1 }];
        expect(seamRuns(q, (f) => [f, f], [undefined, undefined], 'X')).toEqual([{ fa: 0, fb: 1, shift: [0, 0] }]);
    });
});

describe('thetaBulge', () => {
    // A trim sampled at θ = 0.5, 0, 0.5 that dips to θ = −0.1 between its first two samples (ABC 00062121: a
    // B-spline on a cylinder nearly all the way round, 1.8e-3 rad past its samples' least θ, across the seam they put).
    const loop = { samples: [[0.5, 0, 0.5].map((theta) => ({ theta, pole: false }))] };
    const thetaAt = (_k: number, f: number) => (f <= 0.5 ? 0.5 - f - 0.3 * Math.sin(2 * Math.PI * f) : f - 0.5);

    it('reads θ between the samples too, so the face reaches where the trim does', () => {
        const [lo, hi] = thetaBulge(loop, thetaAt);
        expect(lo).toBeLessThan(-0.05);
        expect(hi).toBeCloseTo(0.5, 9);
    });

    it('skips a step at a pole, where θ has no meaning, and a trim it reads nothing of', () => {
        const poled = { samples: [[{ theta: 0.5, pole: true }, { theta: 0, pole: false }, { theta: 0.5, pole: false }]] };
        expect(thetaBulge(poled, (_k, f) => (f < 0.5 ? -3 : 0.25))).toEqual([0, 0.5]);
        expect(thetaBulge(loop, () => null)).toEqual([0, 0.5]);
    });

    it('takes each point within half a turn of the sample before it', () => {
        expect(thetaBulge(loop, () => 0.4 - 2 * Math.PI)[0]).toBeCloseTo(0, 9);
    });
});

describe('sphereAwayFromPoles', () => {
    const sphere = new RevolvedSurface('SPHERICAL_SURFACE', { o: [0, 0, 0], x: [1, 0, 0], y: [0, 1, 0], z: [0, 0, 1] }, { kind: 'circle', rc: 0, a: 1 });
    /** Points of a cap about the north pole's side, the nearest at `near` from the pole. */
    const cap = (near: number) => [[near, 0, Math.sqrt(1 - near * near)], [0.6, 0.3, 0.74], [0.8, -0.2, 0.565], [0.5, -0.5, 0.707]].map((p) => p as [number, number, number]);

    it('takes the sphere about another axis when its face comes within a few degrees of a pole (ABC 00067966)', () => {
        // 2% of the radius from the pole: a trim between two samples there may sweep half a turn round it.
        const s = sphereAwayFromPoles(sphere, cap(0.02), 1e-6, 1e-9);
        expect(s.frame.z).not.toEqual([0, 0, 1]);
        for (const p of cap(0.02)) expect(s.local(p).rho).toBeGreaterThan(0.2);
    });

    it('leaves it as it is when the face keeps clear of the poles, or a point is at one', () => {
        expect(sphereAwayFromPoles(sphere, cap(0.2), 1e-6, 1e-9)).toBe(sphere);
        expect(sphereAwayFromPoles(sphere, cap(0), 1e-6, 1e-9)).toBe(sphere);
    });
});
