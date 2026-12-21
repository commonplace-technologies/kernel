/**
 * The seam a band given without one is joined along (`stepBandSeam.ts`):
 * from the near loop to the first point of the far loop on the meridian,
 * never through it (ABC 00063704).
 */
import { describe, expect, it } from 'vitest';
import { bandSeamPair, meridianClear, type BandSample } from './stepBandSeam';

/** Straight runs of samples through the given `(θ, m)` corners. */
const runs = (...corners: [number, number][][]): BandSample[][] =>
    corners.map((c) => c.flatMap(([theta, m], i) => {
        if (i === 0) return [{ theta, m }];
        const [t0, m0] = c[i - 1];
        return Array.from({ length: 8 }, (_, k) => ({ theta: t0 + ((theta - t0) * (k + 1)) / 8, m: m0 + ((m - m0) * (k + 1)) / 8 }));
    }));

/**
 * ABC 00063704's vertical drill, unrolled: the near loop a whole circle at
 * `m = 0` on vertex 0 at `θ = 0`; the far loop meets `θ = 0` at vertex 1
 * (`m = 1.56`), at vertex 2 (`m = 1.66`) after a bump to `θ > 0` between
 * them, and across a trim at `m = 1.69`.
 */
const AT: Record<number, BandSample> = { 0: { theta: 0, m: 0 }, 1: { theta: 0, m: 1.56 }, 2: { theta: 0, m: 1.66 }, 3: { theta: -0.5, m: 1.5 } };
const near = { samples: runs([[0, 0], [Math.PI, 0]], [[-Math.PI, 0], [0, 0]]) };
const far = {
    samples: runs(
        [[-0.5, 1.5], [0, 1.56]],
        [[0, 1.56], [0.1, 1.61], [0, 1.66]],
        [[0, 1.66], [-0.4, 1.69]],
        [[-0.4, 1.69], [0.6, 1.69], [Math.PI, 1.69]],
        [[-Math.PI, 1.69], [-0.5, 1.69], [-0.5, 1.5]],
    ),
};
const lined = (a: number, b: number) => Math.abs(AT[a].theta - AT[b].theta) < 1e-9;
const at = (v: number) => AT[v];

describe('bandSeamPair', () => {
    it('joins the near loop to the first far vertex on the meridian, not one past where the loop touches it', () => {
        expect(bandSeamPair([[0], [2, 1, 3]], [near, far], at, lined, true, false, 1e-9)).toEqual([0, 1]);
    });

    it('passes over a pair whose meridian crosses a trim between samples for a longer clear one', () => {
        // Vertices 8 and 9 line up at θ = 1; between 0 and 2 the far loop crosses θ = 0 at m = 1.55.
        const pts: Record<number, BandSample> = { ...AT, 8: { theta: 1, m: 0 }, 9: { theta: 1, m: 1.7 } };
        const crossing = { samples: runs([[-0.5, 1.5], [0.5, 1.6], [0, 1.66]], [[0, 1.66], [0.9, 1.7], [1, 1.7]]) };
        const by = (a: number, b: number) => Math.abs(pts[a].theta - pts[b].theta) < 1e-9;
        expect(bandSeamPair([[0, 8], [2, 9]], [near, crossing], (v) => pts[v], by, true, false, 1e-9)).toEqual([8, 9]);
    });

    it('keeps the first lined-up pair when no seam is clear, and none when nothing lines up', () => {
        const blocked = { samples: runs([[-0.2, 0.5], [0.2, 0.5]]) };
        expect(bandSeamPair([[0], [2, 1]], [near, far, blocked], at, lined, true, false, 1e-9)).toEqual([0, 2]);
        expect(bandSeamPair([[0], [3]], [near, far], at, lined, true, false, 1e-9)).toBeNull();
    });

    it('runs the seam the way the face lies: a pair the other way along the meridian is not taken', () => {
        expect(bandSeamPair([[0], [2, 1]], [near, far], at, lined, false, false, 1e-9)).toEqual([0, 2]);
    });

    it('moves a tube\'s whole circles round to a clear meridian when the lined-up seam runs through a hole (ABC 00064770)', () => {
        // A hole across θ = 0 between the circles at m = 0 and m = 1: the seam goes a few degrees past its side.
        const pts: Record<number, BandSample> = { 0: { theta: 0, m: 0 }, 1: { theta: 0, m: 1 } };
        const hole = { samples: runs([[-0.1, 0.4], [0.1, 0.4], [0.1, 0.6], [-0.1, 0.6], [-0.1, 0.4]]) };
        const ends = { samples: runs([[0, 0], [Math.PI, 0]], [[0, 1], [Math.PI, 1]]) };
        const by = (a: number, b: number) => Math.abs(pts[a].theta - pts[b].theta) < 1e-9;
        let moved: number | null = null;
        const reseat = (t: number) => { moved = t; pts[0] = { theta: t, m: 0 }; pts[1] = { theta: t, m: 1 }; return true; };
        expect(bandSeamPair([[0], [1]], [ends, hole], (v) => pts[v], by, true, false, 1e-9, reseat)).toEqual([0, 1]);
        expect(Math.abs(moved!)).toBeGreaterThan(0.1);
        expect(Math.abs(moved!)).toBeLessThan(0.2);
        // A reseat refused keeps the old pair.
        moved = null;
        pts[0] = { theta: 0, m: 0 }; pts[1] = { theta: 0, m: 1 };
        expect(bandSeamPair([[0], [1]], [ends, hole], (v) => pts[v], by, true, false, 1e-9, () => false)).toEqual([0, 1]);
    });

    it('with the circles\' vertices not lined up and neither\'s meridian clear, moves both to a clear one, never through a hole (ABC 0007 00079111)', () => {
        // Vertices at θ = 0 and θ = 2, each in a hole (across θ = 0 and θ = 2): the seam goes a few degrees past the first.
        const pts: Record<number, BandSample> = { 0: { theta: 0, m: 0 }, 1: { theta: 2, m: 1 } };
        const box = (t0: number, t1: number) => runs([[t0, 0.4], [t1, 0.4], [t1, 0.6], [t0, 0.6], [t0, 0.4]]);
        const holes = { samples: [...box(-0.1, 0.1), ...box(1.9, 2.1)] };
        const ends = { samples: runs([[0, 0], [Math.PI, 0]], [[2, 1], [Math.PI, 1]]) };
        const by = (a: number, b: number) => Math.abs(pts[a].theta - pts[b].theta) < 1e-9;
        let moved: number | null = null;
        const reseat = (t: number) => { moved = t; return true; };
        expect(bandSeamPair([[0], [1]], [ends, holes], (v) => pts[v], by, true, false, 1e-9, reseat)).toEqual([0, 1]);
        expect(moved!).toBeGreaterThan(0.1);
        expect(moved!).toBeLessThan(0.2);
        // One vertex's meridian clear (the far one at θ = 0.3): no pair, nothing moved; the caller moves the near one there.
        moved = null;
        pts[1] = { theta: 0.3, m: 1 };
        expect(bandSeamPair([[0], [1]], [ends, holes], (v) => pts[v], by, true, false, 1e-9, reseat)).toBeNull();
        expect(moved).toBeNull();
        pts[1] = { theta: 2, m: 1 };
        // Nothing clear: no pair, nothing moved.
        moved = null;
        expect(bandSeamPair([[0], [1]], [ends, { samples: runs([[-Math.PI, 0.5], [Math.PI, 0.5]]) }], (v) => pts[v], by, true, false, 1e-9, reseat)).toBeNull();
        expect(moved).toBeNull();
    });
});

describe('meridianClear', () => {
    const hole = { samples: runs([[-0.1, 0.4], [0.1, 0.4], [0.1, 0.6], [-0.1, 0.6], [-0.1, 0.4]]) };
    it('is false through a hole and true beside it', () => {
        expect(meridianClear([hole], 0, 0, 1, true, false, 1e-9)).toBe(false);
        expect(meridianClear([hole], 0.3, 0, 1, true, false, 1e-9)).toBe(true);
    });
    it('reads only between the ends, and the way the seam runs', () => {
        expect(meridianClear([hole], 0, 0, 0.3, true, false, 1e-9)).toBe(true);
        expect(meridianClear([hole], 0, 1, 0, true, false, 1e-9)).toBe(false);
    });
});
