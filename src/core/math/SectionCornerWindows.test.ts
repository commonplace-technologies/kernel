/**
 * A closed section curve against a face's region where the curve passes
 * a hair inside one of the region's corners: the stretch inside is far
 * shorter than a sampling step (ABC 0007-72586: 1.4e-5 on a circle 7e-3
 * round, the corner 2.1e-6 off the plane).
 */
import { describe, expect, it } from 'vitest';
import { Vector3 } from './linear';
import { cornerWindowCuts } from './SectionCornerWindows';
import { splitStretch } from './CurveSurfaceIntersection';
import { regionContains, type Loop2, type P2, type Region } from './FaceTrimRegion';

const TWO_PI = 2 * Math.PI;
const TIP = 0.3; // the corner's angle about the circle's center, off every sample

/**
 * The circle of radius `r` about the origin, in `(u, v)`; the region a
 * right-angled corner whose tip lies `h` inside the circle at angle
 * {@link TIP}, opening outwards: the circle crosses the tip only, along
 * about `2h`. The surface stands the corner `h` off the section's plane
 * (`z = 0`), as a plane passing a hair below a face's corner does.
 */
function setup(r: number, h: number) {
    const c = Math.cos(TIP), s = Math.sin(TIP);
    const tip: P2 = [(r - h) * c, (r - h) * s];
    const side = (t: number): P2 => [tip[0] + 0.3 * r * Math.cos(TIP + t), tip[1] + 0.3 * r * Math.sin(TIP + t)];
    const tri: P2[] = [tip, side(-Math.PI / 4), side(Math.PI / 4)];
    const outer: Loop2 = { kind: 'path', pieces: tri.map((a, i) => ({ kind: 'seg' as const, a, b: tri[(i + 1) % 3] })) };
    const region: Region = { outer, holes: [], domain: null, period: null };
    const inside = (t: number) => regionContains(region, r * Math.cos(TWO_PI * t), r * Math.sin(TWO_PI * t));
    const nearest = (P: Vector3) => { const t = Math.atan2(P.y, P.x) / TWO_PI; return t < 0 ? t + 1 : t; };
    const corner = (q: [number, number]) => new Vector3(q[0], q[1], h);
    return { region, inside, nearest, corner };
}

describe('cornerWindowCuts', () => {
    for (const r of [1, 1.1e-3]) {
        const h = 3e-4 * r;
        const length = TWO_PI * r;
        it(`radius ${r}: finds the stretch a corner a hair inside the curve cuts off`, () => {
            const { region, inside, nearest, corner } = setup(r, h);
            expect(splitStretch(0, 1, null, inside).some((p) => p.inside)).toBe(false); // sampling misses it
            const cuts = cornerWindowCuts(region, corner, new Vector3(0, 0, 1), 0, 1e-9 * r, length, length / 256, nearest, inside);
            expect(cuts.length).toBe(2);
            const pieces = splitStretch(0, 1, cuts, inside).filter((p) => p.inside);
            expect(pieces.length).toBe(1);
            expect(Math.abs((pieces[0].s0 + pieces[0].s1) / 2 - TIP / TWO_PI)).toBeLessThan(1e-6);
            expect((pieces[0].s1 - pieces[0].s0) * length).toBeGreaterThan(h);
        });
        it(`radius ${r}: a corner far off the plane is not looked at`, () => {
            const { region, inside, nearest, corner } = setup(r, h);
            expect(cornerWindowCuts(region, corner, new Vector3(0, 0, 1), length, 1e-9 * r, length, length / 256, nearest, inside)).toEqual([]);
        });
    }
});
