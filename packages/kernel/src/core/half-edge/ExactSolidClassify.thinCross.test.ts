/**
 * `interiorSamplePoint` on a face narrower than the search grid's cells:
 * an X of two thin arms lying along the diagonals of its box. ABC
 * 00063514: a push's prism less the shaft of an X-shaped hole in the
 * pushed face (arms 1e-3 across, the box 4.6e-2 wide); none of the 16 × 16
 * grid's points fell inside the X's floor, nothing was refined, and the
 * carve was refused `classify:no-interior`. The grid goes finer while no
 * point of it is inside the face.
 */
import { describe, expect, it } from 'vitest';
import { Vector3 } from '../math/linear';
import { HalfEdgeMesh } from './HalfEdgeMesh';
import { addPolygonPrismShell } from './CuboidBuilder';
import { interiorSamplePoint } from './ExactSolidClassify';

/** A plus of arms `w` across reaching `len` from the center, turned 45° about z: an X. */
function cross(len: number, w: number): Vector3[] {
    const plus: Array<[number, number]> = [
        [w, w], [len, w], [len, -w], [w, -w], [w, -len], [-w, -len],
        [-w, -w], [-len, -w], [-len, w], [-w, w], [-w, len], [w, len],
    ];
    const c = Math.SQRT1_2;
    return plus.map(([x, y]) => new Vector3(c * (x - y), c * (x + y), 0));
}

describe('interiorSamplePoint on a thin X', () => {
    for (const w of [5e-4, 2e-4]) {
        it(`finds a point inside arms ${2 * w} across`, () => {
            const mesh = new HalfEdgeMesh();
            addPolygonPrismShell(mesh, cross(0.023, w), 0.007);
            const floor = [...mesh.faces.values()].find((f) => mesh.getFaceVertices(f, 'outer').every((v) => v.position.z === 0));
            expect(floor).toBeDefined();
            const s = interiorSamplePoint(floor!, { faces: mesh.faces });
            expect(s.kind).toBe('sample');
            if (s.kind !== 'sample') return;
            expect(s.clearance).toBeGreaterThan(0);
            expect(s.clearance).toBeLessThanOrEqual(w * Math.SQRT2 * (1 + 1e-9)); // the crossing is the widest place
        });
    }
});
