/**
 * A file of closed parts and open ones, in any order: the STEP reader
 * keeps the open shells apart from the closed, so the fitted shells come
 * back in another order than the file's, and each must still be known by
 * the part it was fitted to.
 */
import { describe, expect, it } from 'vitest';

import { computeMassProperties } from '../../kernel/src/core/half-edge/MassProperties';
import { meshOf } from '../../kernel/src/core/half-edge/ModelTable';
import { readStl } from './stlApi';
import { binaryStl, box } from './stlShapes.testutil';

const solid = (at: number, side: number) => box([at, 0, 0], [at + side, side, side]);
/** A box without the two triangles of one side. */
const open = (at: number, side: number) => solid(at, side).slice(2);

/** Each body by where it starts and how wide it is, along x, in millimeters, and whether it is open. */
async function parts(tris: ReturnType<typeof box>) {
    const read = await readStl(binaryStl(tris), { units: 'mm' });
    if (!read.ok) throw new Error(read.error.message);
    const bodies = read.bodies.map((b) => {
        const mesh = meshOf(b.model), xs = [...mesh.vertices.values()].map((v) => v.position.x * 1000), at = Math.min(...xs);
        const side = Math.max(...xs) - at;
        if (!b.open) expect(computeMassProperties(mesh).volume! * 1e9).toBeCloseTo(side ** 3, 4);
        return `${Math.round(at)} ${Math.round(side)}${b.open ? ' open' : ''}`;
    });
    return { bodies: bodies.sort(), unfitted: read.report.unfitted };
}

describe('a file of closed and open parts', () => {
    it.each([
        ['the open one first', [open(0, 10), solid(20, 5), solid(40, 7)], ['0 10 open', '20 5', '40 7']],
        ['the open one between', [solid(0, 10), open(20, 5), solid(40, 7)], ['0 10', '20 5 open', '40 7']],
        ['the open one last', [solid(0, 10), solid(20, 5), open(40, 7)], ['0 10', '20 5', '40 7 open']],
    ])('is read whole, each part once, with %s', async (_, tris, expected) => {
        const { bodies, unfitted } = await parts(tris.flat());
        expect(bodies).toEqual(expected);
        expect(unfitted).toEqual([]);
    });
});
