import { readFileSync } from 'node:fs';
import { expect, it } from 'vitest';
import { Vector3 } from '../math/linear';
import { triangulateRings } from './CollinearRuns';

function area(tris: readonly number[], p: readonly Vector3[]): number {
    let s = 0;
    for (let t = 0; t < tris.length; t += 3) {
        s += new Vector3().subVectors(p[tris[t + 1]], p[tris[t]])
            .cross(new Vector3().subVectors(p[tris[t + 2]], p[tris[t]])).length() / 2;
    }
    return s;
}

it('two holes that meet at a corner, given as one ring through it twice, are both cut out', () => {
    // A 10 × 10 outline and two triangular holes sharing the corner (5, 5), one ring wound as a hole.
    const pts = [[0, 0], [10, 0], [10, 10], [0, 10], [5, 5], [7, 4], [6, 2], [5, 5], [3, 6], [4, 8]].map(([x, y]) => new Vector3(x, y, 0));
    const hole = [4, 5, 6, 7, 8, 9];
    const tris = triangulateRings([[0, 1, 2, 3], hole], pts, (i) => ({ x: pts[i].x, y: pts[i].y }))!;
    expect(area(tris, pts)).toBeCloseTo(100 - 2.5 - 2.5, 12);
});

it('a swept block\'s face with a quarter cylinder through it at two lobes meeting at the cylinder\'s corner keeps both lobes open', () => {
    // The flat face of the fuzz case: its outline and one hole ring through the cylinder's corner twice
    // (an ellipse and a line on each side), as the planar sampler gives them, in the face's projection.
    const rings = (JSON.parse(readFileSync(new URL('./CollinearRuns.touchingHoles.fixture.json', import.meta.url), 'utf-8')) as { rings: number[][][] }).rings;
    const pts: Vector3[] = [];
    const idx = rings.map((ring) => ring.map(([x, y]) => pts.push(new Vector3(x, y, 0)) - 1));
    const shoelace = (ring: readonly number[]) => ring.reduce((s, i, k) => { const b = pts[ring[(k + 1) % ring.length]]; return s + (pts[i].x * b.y - b.x * pts[i].y) / 2; }, 0);
    const region = Math.abs(shoelace(idx[0])) - idx.slice(1).reduce((s, r) => s + Math.abs(shoelace(r)), 0);
    const tris = triangulateRings(idx, pts, (i) => ({ x: pts[i].x, y: pts[i].y }))!;
    expect(Math.abs(area(tris, pts) - region)).toBeLessThan(1e-9 * region);
});
