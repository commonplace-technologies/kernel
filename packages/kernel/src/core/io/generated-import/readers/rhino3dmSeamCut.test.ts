/**
 * `cutTrimLoops` / `chooseSeamCut` on loops written by hand in `(u, v)`: a
 * closed band's face (its loop runs along the seam at both ends of `u`),
 * with and without holes.
 */
import { describe, expect, it } from 'vitest';
import { bezierPoint } from '../importNurbs';
import type { TrimChain } from './rhino3dmTrims';
import { chooseSeamCut, cutTrimLoops, type SeamPart } from './rhino3dmSeamCut';

const seg = (a: [number, number], b: [number, number]): TrimChain => {
    const at = (f: number): [number, number, number] => [a[0] + (b[0] - a[0]) * f, a[1] + (b[1] - a[1]) * f, 0];
    return [{ controls: [at(0), at(1 / 3), at(2 / 3), at(1)], weights: [1, 1, 1, 1] }];
};
/** A closed polygon's sides as trims. */
const poly = (pts: [number, number][]): TrimChain[] => pts.map((p, i) => seg(p, pts[(i + 1) % pts.length]));

/** The band's outer loop, counter-clockwise: bottom, the seam at u = 4, top, the seam at u = 0. */
const band = poly([[0, 0], [4, 0], [4, 1], [0, 1]]);
const start = (p: SeamPart) => bezierPoint(p.chain[0], 0);
const end = (p: SeamPart) => bezierPoint(p.chain[p.chain.length - 1], 1);

/** Every loop runs end to end, and every point of side 0 has u ≤ m (side 1 ≥ m). */
function expectClosedOnSide(loops: SeamPart[][], side: 0 | 1, m: number) {
    for (const l of loops) {
        for (let i = 0; i < l.length; i++) {
            const a = end(l[i]), b = start(l[(i + 1) % l.length]);
            expect(Math.hypot(a[0] - b[0], a[1] - b[1])).toBeLessThan(1e-12);
            for (let t = 0; t <= 1; t += 0.25) for (const z of l[i].chain) {
                const u = bezierPoint(z, t)[0];
                if (side === 0) expect(u).toBeLessThanOrEqual(m + 1e-12); else expect(u).toBeGreaterThanOrEqual(m - 1e-12);
            }
        }
    }
}

/** Every loop runs end to end, side 0 within [lo, m] and side 1 within [m, hi] in u. */
function expectOnSide(loops: SeamPart[][], side: 0 | 1, lo: number, m: number, hi: number) {
    for (const l of loops) for (let i = 0; i < l.length; i++) {
        const a = end(l[i]), b = start(l[(i + 1) % l.length]);
        expect(Math.hypot(a[0] - b[0], a[1] - b[1])).toBeLessThan(1e-12);
        for (const z of l[i].chain) for (let t = 0; t <= 1; t += 0.25) {
            const u = bezierPoint(z, t)[0];
            expect(u).toBeGreaterThanOrEqual((side === 0 ? lo : m) - 1e-12);
            expect(u).toBeLessThanOrEqual((side === 0 ? m : hi) + 1e-12);
        }
    }
}

describe('cutTrimLoops across the seam', () => {
    // A band closed in u over [0, 4] with no seam trim: its two loops go round it, each jumping from u = 4 to u = 0 (or back)
    // where it crosses the seam, as a STEP ring with no pcurve comes in. The face lies between v = 0 and v = 1.
    const seam = { lo: 0, hi: 4 };
    const bottomOne = [[...seg([1, 0], [4, 0]), ...seg([0, 0], [1, 0])]];
    const bottomTwo = [seg([3, 0], [4, 0]), seg([0, 0], [3, 0])];
    const top = [[...seg([3, 1], [0, 1]), ...seg([4, 1], [3, 1])]];
    for (const [name, bottom] of [['inside a trim', bottomOne], ['between two trims', bottomTwo]] as const) {
        it(`cuts a band whose loops wrap round the seam (${name}) into a face on each side`, () => {
            expect(cutTrimLoops([bottom, top], 'u', 2, 1e-6)).toBeNull();
            const r = cutTrimLoops([bottom, top], 'u', 2, 1e-6, seam)!;
            expect(r).not.toBeNull();
            expect(r.crossings.filter((c) => c.seam)).toHaveLength(2);
            expect(r.crossings.filter((c) => !c.seam)).toHaveLength(2);
            expect(r.faces.map((f) => f.side).sort()).toEqual([0, 1]);
            for (const f of r.faces) {
                expect(f.loops).toHaveLength(1);
                expectOnSide(f.loops, f.side, 0, 2, 4);
                const cuts = f.loops[0].filter((p) => p.kind === 'cut');
                expect(cuts).toHaveLength(2);
                // The seam's run is on u = 0 below the line, on u = 4 above it.
                const onSeam = cuts.find((p) => r.crossings[p.from].seam)!;
                expect(start(onSeam)[0]).toBe(f.side === 0 ? 0 : 4);
            }
        });
    }
    it('puts the seam\'s run where a trim lying on the seam leaves it, on the side the face is (ABC 00066670)', () => {
        // A band whose bottom loop has a notch beside the seam: the face is v in [1, 2] for u in [0, 1] and v in
        // [0, 2] elsewhere, so the notch's side runs up the seam from v = 0 to 1, the face on its u = 4 side. Its
        // pcurve came in on u = 0 (the face outside it there): the seam's run then started at v = 0 and doubled
        // that side, leaving the face on u = 0 a strip of no width along it, the shell open there.
        const bottom = [seg([1, 0], [4, 0]), seg([0, 0], [0, 1]), seg([0, 1], [1, 1]), seg([1, 1], [1, 0])];
        const top2 = [[...seg([3, 2], [0, 2]), ...seg([4, 2], [3, 2])]];
        expect(cutTrimLoops([bottom, top2], 'u', 2, 1e-6, seam)!.crossings.filter((c) => c.seam).map((c) => c.uv[1]).sort()).toEqual([0, 2]);
        const r = cutTrimLoops([bottom, top2], 'u', 2, 1e-6, seam, [], true)!;
        expect(r).not.toBeNull();
        const onSeam = r.crossings.filter((c) => c.seam).map((c) => c.uv[1]).sort((a, b) => a - b);
        expect(onSeam).toEqual([1, 2]);
        for (const f of r.faces) {
            expect(f.loops).toHaveLength(1);
            expectOnSide(f.loops, f.side, 0, 2, 4);
            // The notch's side is on the face beside it (u = 4), and no run of the seam lies along it.
            const seamRuns = f.loops[0].filter((p) => p.kind === 'cut' && r.crossings[p.from].seam);
            for (const p of seamRuns) expect(Math.min(start(p)[1], end(p)[1])).toBeCloseTo(1, 12);
        }
        const notch = r.faces.find((f) => f.side === 1)!.loops[0].find((p) => p.kind === 'trim' && p.loop === 0 && p.trim === 1)!;
        expect(notch).toBeDefined();
        expect(start(notch)[0]).toBe(4);
    });
    it('leaves a trim that comes off the seam along it where it came in (ABC 00069149)', () => {
        // As the notch above, but its top leaves the seam along it (a thread's flank running onto the seam): the
        // face lies on both sides of the seam along that approach, so the run is not seated.
        const along: TrimChain = [{ controls: [[0, 1, 0], [0, 1.3, 0], [0.5, 1.5, 0], [1, 1.5, 0]], weights: [1, 1, 1, 1] }];
        const bottom = [seg([1, 0], [4, 0]), seg([0, 0], [0, 1]), along, seg([1, 1.5], [1, 0])];
        const top2 = [[...seg([3, 2], [0, 2]), ...seg([4, 2], [3, 2])]];
        expect(JSON.stringify(cutTrimLoops([bottom, top2], 'u', 2, 1e-6, seam, [], true))).toBe(JSON.stringify(cutTrimLoops([bottom, top2], 'u', 2, 1e-6, seam)));
    });
    it('leaves a face\'s own seam, run up one line and down the other, where it is (ABC 00069314)', () => {
        // The band's loop read in the wrong frame (clockwise): both its seam trims have the face outside them. Moved,
        // they would swap and the wrong frame would cut; left, it reads as it did.
        const reversed = poly([[0, 1], [4, 1], [4, 0], [0, 0]]);
        expect(JSON.stringify(cutTrimLoops([reversed], 'u', 2, 1e-6, seam, [], true))).toBe(JSON.stringify(cutTrimLoops([reversed], 'u', 2, 1e-6)));
    });
    it('leaves a loop that does not wrap as it was', () => {
        const r = cutTrimLoops([band], 'u', 2, 1e-6, seam)!;
        expect(r.crossings.some((c) => c.seam)).toBe(false);
        expect(r.faces).toHaveLength(2);
    });
});

describe('cutTrimLoops', () => {
    it('cuts a band into two faces, each with a run of the line', () => {
        const r = cutTrimLoops([band], 'u', 2, 1e-6)!;
        expect(r).not.toBeNull();
        expect(r.crossings).toHaveLength(2);
        expect(r.faces.map((f) => f.side).sort()).toEqual([0, 1]);
        for (const f of r.faces) {
            expect(f.loops).toHaveLength(1);
            expectClosedOnSide(f.loops, f.side, 2);
            const cuts = f.loops[0].filter((p) => p.kind === 'cut');
            expect(cuts).toHaveLength(1);
            // Below the line the run goes up in v, above it down: the face is on its left both times.
            const dv = end(cuts[0])[1] - start(cuts[0])[1];
            expect(f.side === 0 ? dv > 0 : dv < 0).toBe(true);
        }
        // The two faces run the same stretch of the line, opposite ways.
        const [a, b] = r.faces.map((f) => f.loops[0].find((p) => p.kind === 'cut')!);
        expect([a.from, a.to]).toEqual([b.to, b.from]);
    });

    it('joins a hole the line crosses into each side\'s outline', () => {
        const hole = poly([[1.5, 0.3], [1.5, 0.7], [2.5, 0.7], [2.5, 0.3]]);
        const r = cutTrimLoops([band, hole], 'u', 2, 1e-6)!;
        expect(r).not.toBeNull();
        expect(r.crossings).toHaveLength(4);
        expect(r.faces).toHaveLength(2);
        for (const f of r.faces) {
            expect(f.loops).toHaveLength(1);
            expectClosedOnSide(f.loops, f.side, 2);
            expect(f.loops[0].filter((p) => p.kind === 'cut')).toHaveLength(2);
            expect(new Set(f.loops[0].filter((p) => p.kind === 'trim').map((p) => (p as { loop: number }).loop))).toEqual(new Set([0, 1]));
        }
    });

    it('keeps a hole off the line as an inner loop of its side', () => {
        const hole = poly([[0.5, 0.3], [0.5, 0.7], [1, 0.7], [1, 0.3]]);
        const r = cutTrimLoops([band, hole], 'u', 2, 1e-6)!;
        const left = r.faces.find((f) => f.side === 0)!;
        const right = r.faces.find((f) => f.side === 1)!;
        expect(left.loops).toHaveLength(2);
        expect(right.loops).toHaveLength(1);
        expect(left.loops[1].every((p) => p.kind === 'trim' && p.loop === 1 && p.from === null && p.to === null)).toBe(true);
    });

    it('refuses a hole that touches its side\'s outline, wherever the hole starts', () => {
        // Clockwise, touching the outline at u = 4 or at u = 0, starting there or away from it: the face would be pinched.
        for (const hole of [
            poly([[4, 0.4], [3.5, 0.4], [3.5, 0.6], [4, 0.6]]),
            poly([[3.5, 0.4], [3.5, 0.6], [4, 0.6], [4, 0.4]]),
            poly([[0, 0.6], [0.5, 0.6], [0.5, 0.4], [0, 0.4]]),
            poly([[0.5, 0.6], [0.5, 0.4], [0, 0.4], [0, 0.6]]),
        ]) expect(cutTrimLoops([band, hole], 'u', 2, 1e-6)).toBeNull();
    });

    it('keeps a hole near its outline only across a narrow band, by the band\'s own width (ABC 00077468)', () => {
        // A band 4 round and 0.04 across, cut with clearance 4e-4 (1e-4 of its span round): a hole 4e-5 above
        // its bottom is a thousandth of the band's width from it, not touching. One on the bottom still is.
        const narrow = poly([[0, 0], [4, 0], [4, 0.04], [0, 0.04]]);
        const near = poly([[0.5, 0.00004], [0.5, 0.01], [1, 0.01], [1, 0.00004]]);
        const r = cutTrimLoops([narrow, near], 'u', 2, 4e-4)!;
        expect(r).not.toBeNull();
        expect(r.faces.find((f) => f.side === 0)!.loops).toHaveLength(2);
        const touching = poly([[0.5, 0], [0.5, 0.01], [1, 0.01], [1, 0]]);
        expect(cutTrimLoops([narrow, touching], 'u', 2, 4e-4)).toBeNull();
    });

    it('cuts across v the same way', () => {
        // The band turned a quarter: closed in v, its seam the sides v = 0 and v = 4.
        const turned = poly([[1, 0], [1, 4], [0, 4], [0, 0]]);
        const r = cutTrimLoops([turned], 'v', 2, 1e-6)!;
        expect(r).not.toBeNull();
        expect(r.faces).toHaveLength(2);
        for (const f of r.faces) {
            for (const p of f.loops[0]) for (const z of p.chain) {
                const v = bezierPoint(z, 0.5)[1];
                if (f.side === 0) expect(v).toBeLessThanOrEqual(2 + 1e-12); else expect(v).toBeGreaterThanOrEqual(2 - 1e-12);
            }
        }
    });

    it('refuses a line through a trim\'s end, and the choice moves past it', () => {
        // A notch whose corner sits on u = 2.
        const notched = poly([[0, 0], [4, 0], [4, 1], [2, 0.5], [0, 1]]);
        expect(cutTrimLoops([notched], 'u', 2, 1e-6)).toBeNull();
        const c = chooseSeamCut([notched], 'u', 0, 4, 2)!;
        expect(c).not.toBeNull();
        expect(c.m).not.toBe(2);
        expect(c.faces).toHaveLength(2);
    });
});

describe('chooseSeamCut between holes', () => {
    it('cuts through a gap between holes narrower than its fixed steps (ABC 0007 00071608)', () => {
        // Three wide slots round the band, clockwise, with a vertex on each at every fixed step (u = 0.4, 0.6, … 3.6),
        // so no step cuts cleanly; the gaps between the slots are at u ≈ 1.3 and 2.7.
        const steps = Array.from({ length: 17 }, (_, k) => 0.4 + 0.2 * k);
        const slot = (a: number, b: number) => poly([[a, 0.3], [a, 0.7], [b, 0.7], [b, 0.3],
            ...steps.filter((u) => u > a && u < b).reverse().map((u): [number, number] => [u, 0.3])]);
        const c = chooseSeamCut([band, slot(0.05, 1.22), slot(1.38, 2.62), slot(2.78, 3.95)], 'u', 0, 4, 2)!;
        expect(c).not.toBeNull();
        expect(c.m).toBeCloseTo(1.3, 12);
        expect(c.faces).toHaveLength(2);
    });
});

describe('chooseSeamCut through a rim in many short pieces', () => {
    it('cuts between two whole rims of 440 pieces each, their samples nearer the line than its clearance (ABC 0007 00072172)', () => {
        const N = 440;
        /** The rim at `v` round the closed direction, from `u = 2` on over the seam, in one trim; backward when `back`. */
        const rim = (v: number, back: boolean): TrimChain[] => {
            const at = (k: number) => (2.003 + (4 * k) / N) % 4;
            const pieces = Array.from({ length: N }, (_, k) => {
                const a = at(k), b = at(k + 1);
                return b > a ? [[a, b]] : [[a, 4], [0, b]];
            }).flat().filter(([a, b]) => b - a > 1e-9);
            const run = back ? [...pieces].reverse().map(([a, b]) => [b, a]) : pieces;
            return [run.flatMap(([a, b]) => seg([a, v], [b, v]))];
        };
        const cut = chooseSeamCut([rim(0, false), rim(0.005, true)], 'u', 0, 4, 2);
        expect(cut).not.toBeNull();
        expect(cut!.faces.map((f) => f.side).sort()).toEqual([0, 1]);
        for (const f of cut!.faces) expectOnSide(f.loops, f.side, 0, cut!.m, 4);
    });
});

describe('cutTrimLoops on a face turned over against its surface', () => {
    // Its loops run clockwise in (u, v): the band's outline the other way round.
    const turnedBand = poly([[0, 0], [0, 1], [4, 1], [4, 0]]);
    const patch = poly([[1, 0.2], [1, 0.8], [3, 0.8], [3, 0.2]]);

    it('reads a clockwise outline as outer with the mirrored frame', () => {
        expect(cutTrimLoops([patch], 'u', 2, 1e-6)).toBeNull();
        const r = cutTrimLoops([patch], '-u', 2, 1e-6)!;
        expect(r).not.toBeNull();
        expect(r.faces.map((f) => f.side).sort()).toEqual([0, 1]);
        for (const f of r.faces) {
            expect(f.loops).toHaveLength(1);
            expectClosedOnSide(f.loops, f.side, 2);
        }
    });

    it('cuts a clockwise band across the seam into two faces', () => {
        const r = chooseSeamCut([turnedBand], '-u', 0, 4, 2)!;
        expect(r).not.toBeNull();
        expect(r.faces).toHaveLength(2);
        for (const f of r.faces) expectClosedOnSide(f.loops, f.side, r.m);
    });
});

describe('cutTrimLoops on a dome: one loop round the closed direction, a pole the face reaches', () => {
    // A surface closed in u over [0, 4] with a pole along v = 0; the face lies below its loop (to its left, the loop
    // running in −u), from the loop down to the pole, which no trim bounds.
    const seam = { lo: 0, hi: 4 };
    /** Whether a part lies along the pole. */
    const onPole = (p: SeamPart) => p.chain.every((z) => z.controls.every((c) => Math.abs(c[1]) <= 1e-12));

    it('runs the line and the seam on to the pole, each side along it (ABC 00070288)', () => {
        const rim = [seg([2, 0.5], [0, 0.5]), seg([4, 0.5], [2, 0.5])];
        expect(cutTrimLoops([rim], 'u', 1, 1e-6, seam)).toBeNull();
        const r = cutTrimLoops([rim], 'u', 1, 1e-6, seam, [0])!;
        expect(r).not.toBeNull();
        expect(r.crossings.filter((c) => c.pole)).toHaveLength(2);
        expect(r.faces.map((f) => f.side).sort()).toEqual([0, 1]);
        for (const f of r.faces) {
            expect(f.loops).toHaveLength(1);
            expectOnSide(f.loops, f.side, 0, 1, 4);
            const l = f.loops[0];
            expect(l.filter((p) => p.kind === 'cut')).toHaveLength(2);
            const poles = l.filter((p) => p.kind === 'pole');
            expect(poles).toHaveLength(1);
            expect(onPole(poles[0])).toBe(true);
            // Along the pole in +u, the face above it.
            expect(end(poles[0])[0] - start(poles[0])[0]).toBeCloseTo(f.side === 0 ? 1 : 3, 12);
        }
    });

    it('refuses a loop round the closed direction with no pole to close on', () => {
        const rim = [seg([2, 0.5], [0, 0.5]), seg([4, 0.5], [2, 0.5])];
        expect(chooseSeamCut([rim], 'u', 0, 4, 2)).toBeNull();
        expect(chooseSeamCut([rim], 'u', 0, 4, 2, [1])).toBeNull();
    });

    it('cuts a spindle less a patch across its seam: the face reaches both poles (ABC 00070288)', () => {
        // Poles along v = 0 and v = 6; the loop (clockwise, the face outside it) bounds a patch over the seam,
        // u in [3, 4] and [0, 1], v in [2, 4]. The line u = 2 misses the loop: it runs in the face from pole to pole.
        const patch = [seg([3, 2], [3, 4]), seg([3, 4], [4, 4]), seg([0, 4], [1, 4]), seg([1, 4], [1, 2]), seg([1, 2], [0, 2]), seg([4, 2], [3, 2])];
        expect(cutTrimLoops([patch], 'u', 2, 1e-6, seam)).toBeNull();
        expect(cutTrimLoops([patch], 'u', 2, 1e-6, seam, [0])).toBeNull();
        const r = cutTrimLoops([patch], 'u', 2, 1e-6, seam, [0, 6])!;
        expect(r).not.toBeNull();
        expect(r.crossings.filter((c) => c.pole)).toHaveLength(4);
        expect(r.faces.map((f) => f.side).sort()).toEqual([0, 1]);
        for (const f of r.faces) {
            expect(f.loops).toHaveLength(1);
            expectOnSide(f.loops, f.side, 0, 2, 4);
            const l = f.loops[0];
            // The line from pole to pole, the seam from each pole to the patch.
            expect(l.filter((p) => p.kind === 'cut')).toHaveLength(3);
            expect(l.filter((p) => p.kind === 'pole')).toHaveLength(2);
            // Counter-clockwise: the face to the left, an outer loop.
            let a = 0;
            for (const p of l) for (const z of p.chain) a += z.controls[0][0] * z.controls[3][1] - z.controls[3][0] * z.controls[0][1];
            expect(a).toBeGreaterThan(0);
        }
    });

    it('cuts where the loop runs along the pole, each side meeting it once (ABC 00072586)', () => {
        // The loop leaves the pole at u = 1, goes round through the seam, comes back down to it at u = 3, and runs
        // along it between: the face meets the pole in the one sector from u = 3 round to u = 1.
        const rim = [seg([1, 0], [1, 0.5]), seg([1, 0.5], [0, 0.3]), seg([4, 0.3], [3, 0.5]), seg([3, 0.5], [3, 0]), seg([3, 0], [1, 0])];
        const c = chooseSeamCut([rim], 'u', 0, 4, 2, [0])!;
        expect(c).not.toBeNull();
        expect(c.m).toBeGreaterThan(1);
        expect(c.m).toBeLessThan(3);
        expect(c.faces.map((f) => f.side).sort()).toEqual([0, 1]);
        for (const f of c.faces) {
            expect(f.loops).toHaveLength(1);
            expectOnSide(f.loops, f.side, 0, c.m, 4);
            const l = f.loops[0];
            // The line meets the face at the pole alone: only the seam's run is cut.
            expect(l.filter((p) => p.kind === 'cut')).toHaveLength(1);
            // One run along the pole, from the seam to where the loop leaves it (or back).
            const runs = l.filter((_, i) => onPole(l[i]) && !onPole(l[(i + l.length - 1) % l.length]));
            expect(runs).toHaveLength(1);
            expect(l.filter((p) => p.kind === 'pole')).toHaveLength(1);
        }
    });
});
