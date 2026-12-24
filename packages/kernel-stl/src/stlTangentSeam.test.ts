/**
 * A seam where two fitted surfaces meet at a tangent stays where the file
 * has it: a cylinder rounded into its top by a fillet, the torus and the
 * cylinder meeting along a circle neither crosses the other at.
 */
import { describe, expect, it } from 'vitest';
import { readStl } from './stlApi';
import { binaryStl } from './stlShapes.testutil';

type P = [number, number, number];

/** The profile `(r, z)` turned about +z in `n` steps, closed by fans at its ends on the axis. */
function turned(profile: [number, number][], n: number): P[][] {
    const at = (i: number, [r, z]: [number, number]): P => [r * Math.cos((2 * Math.PI * i) / n), r * Math.sin((2 * Math.PI * i) / n), z];
    const tris: P[][] = [];
    for (let i = 0; i < n; i++) for (let j = 0; j + 1 < profile.length; j++) {
        const [p, q] = [profile[j], profile[j + 1]];
        const a = at(i, p), b = at(i + 1, p), c = at(i + 1, q), d = at(i, q);
        if (p[0] > 0) tris.push([a, b, c]);
        if (q[0] > 0) tris.push([a, c, d]);
    }
    return tris;
}

describe('readStl at a tangent seam', () => {
    it('keeps a fillet seam on the file within the tolerance', async () => {
        // Radius 10, its top edge rounded with radius 2 to 45°, then cut flat. The fillet stands a hundred-thousandth
        // out from the wall, well within the tolerance, so the fitted torus and cylinder cross 0.006 above the seam (the seam moved 0.0032 there before).
        const out = 1e-5;
        const profile: [number, number][] = [[0, 0], [10, 0], [10, 2], [10, 4], [10, 6], [10, 8]];
        for (let k = 1; k <= 6; k++) { const t = (Math.PI / 4) * (k / 6); profile.push([8 + out + 2 * Math.cos(t), 8 + 2 * Math.sin(t)]); }
        const top = 8 + 2 * Math.sin(Math.PI / 4);
        profile.push([5, top], [0, top]);
        const r = await readStl(binaryStl(turned(profile, 64)));
        if (!r.ok) throw new Error(r.error.message);
        expect(r.report.unfitted).toEqual([]);
        expect(r.report.faces).toMatchObject({ cylinder: 1, torus: 1, facet: 0 });
        expect(r.report.moved).toBeLessThanOrEqual(r.tolerance);
    });
});
