/**
 * A half cylinder (radius 0.5, height 0.5, its axis 1e-6 off the grid) and
 * a box turned 30 degrees with a corner at the axis, its side tangent to
 * the wall at its far corner, which stands 1.2e-6 inside the wall (fuzz
 * hunt bucket d51db0e2ea, run 78). The union was refused twice over:
 * the box's corner edge, on the wall within the weld, was read as outside
 * the wall's trimmed face (the loop test reads a curved face's points at
 * their foot now), and the cap's rim between the two points where the box
 * side crosses the wall, a 1.1e-3 arc bowing 1.2e-6 off the side, was put
 * on the side as an arc, ending 2e-6 off the corner it was cut at (it is
 * put on as its chord now). Every operation is exact, in either order.
 *
 * The overlap is the quarter of the cylinder between the box's sides.
 */
import { beforeAll, describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { HalfEdgeMesh } from '../half-edge/HalfEdgeMesh';
import { meshFromJSON } from '../half-edge/HalfEdgeMeshIO';
import { validateMesh } from '../half-edge/MeshValidator';
import { computeMassProperties } from '../half-edge/MassProperties';
import { loadKernel } from '../kernelLoad';
import { exactBoolean } from './ExactBoolean';
import { withOperandWeld } from './BooleanScale';

beforeAll(async () => {
    await loadKernel();
}, 120_000);

function operands(): [HalfEdgeMesh, HalfEdgeMesh] {
    const d = JSON.parse(readFileSync(new URL('./ExactBoolean.boxSideTangentToWall.fixture.json', import.meta.url), 'utf-8'));
    const a = new HalfEdgeMesh(), b = new HalfEdgeMesh();
    meshFromJSON(a, d.a);
    meshFromJSON(b, d.b);
    return [a, b];
}

const half = Math.PI * 0.25 * 0.5 / 2, box = 0.5 * 1 * 1.5, overlap = half / 2;

describe('a box side tangent to a cylinder wall, 1.2e-6 inside it', () => {
    const cases = [
        ['union', false, half + box - overlap],
        ['union', true, half + box - overlap],
        ['intersection', false, overlap],
        ['difference', false, half - overlap],
        ['difference', true, box - overlap],
    ] as const;
    for (const [op, swap, want] of cases) {
        it(`${op}${swap ? ', operands swapped' : ''} is exact`, () => {
            const [a, b] = operands();
            const [x, y] = swap ? [b, a] : [a, b];
            const r = withOperandWeld([x, y], () => exactBoolean(x, y, op));
            if (r.kind !== 'exact') throw new Error(`refused at ${r.stage}: ${r.reason} — ${r.message}`);
            expect(validateMesh(r.mesh, '+1', { expectClosed: true })).toEqual([]);
            expect(Math.abs(computeMassProperties(r.mesh).volume! - want) / want).toBeLessThan(1e-4);
        }, 60_000);
    }

    // The union in the first order keeps a 1.1e-3 strip of the wall outside the box side, between the box's
    // corner and the ruling where the side leaves the wall; in the other order there is no strip. That ruling
    // is an edge the strip shares with the box side, about tangent to the wall along it: read as a chord to
    // be moved onto both surfaces, its midpoint was solved 3e-4 round the axis, the strip lost a fifth of its
    // area and the solid read 1e-5 low. A ruling lies on the wall and is read as itself: both orders agree.
    it('union reads the same volume in either order', () => {
        const volumes = [false, true].map((swap) => {
            const [a, b] = operands();
            const [x, y] = swap ? [b, a] : [a, b];
            const r = withOperandWeld([x, y], () => exactBoolean(x, y, 'union'));
            if (r.kind !== 'exact') throw new Error(`refused at ${r.stage}: ${r.reason} — ${r.message}`);
            return computeMassProperties(r.mesh).volume!;
        });
        expect(Math.abs(volumes[0] - volumes[1]) / volumes[1]).toBeLessThan(1e-6);
        expect(Math.abs(volumes[0] - (half + box - overlap)) / volumes[0]).toBeLessThan(1e-6);
    }, 60_000);
});
