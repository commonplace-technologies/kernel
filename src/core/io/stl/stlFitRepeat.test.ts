/**
 * Fitting reads a solid's faces, not how it was tessellated: a box with a
 * cylinder or a cone frustum added or cut away, written by `writeStl`, read
 * fitted, written again from the fitted solid and read fitted again, finds
 * the same faces both times (https://github.com/commonplace-technologies/kernel/issues/571).
 * Each case is one the STL round-trip property found where it did not:
 *
 * - a T-junction: a cylinder wall's rim sampled more finely by the box face
 *   beside it, the wall's triangle split at the box's sample, which stands
 *   on the wall's chord, off the cylinder (the wall read as a hundred planes);
 * - two T-junctions on one chord, the same once more;
 * - an ear cut off a rim, three rim samples in a row: a sliver in no face's
 *   plane, every corner on the cylinder (read as a face of its own);
 * - a cone of 1° (the frustum's sides), whose apex stands far off its points,
 *   which the fit did not finish in its steps (read as facets);
 * - a part a millimeter long in meters, its frustum's bore too small for the
 *   cylinder's estimate to solve (read as facets).
 *
 * A needle turned over in a flat face is `stlSegment.test.ts`'s.
 */
import { beforeAll, describe, expect, it } from 'vitest';
import '../../kernel';
import { Vector3 } from '../../math/linear';
import { loadKernel } from '../../kernelLoad';
import type { Body } from '../../kernelShapes';
import { readStl, writeStl, type StlReadResult } from '../../stlApi';
import { build, similarity, type Case } from '../../tests/fuzz/step-round-trip/stepCases.testutil';

beforeAll(async () => { await loadKernel(); });

type Units = 'm' | 'mm' | 'in';
const s2 = Math.SQRT1_2;
const still = { axis: new Vector3(1, 0, 0), angle: 0, at: [0, 0, 0] as [number, number, number] };
const at = (x: number, y: number, z: number): [number, number, number] => [x, y, z];

const CASES: { name: string; c: Case; units: Units; ascii: boolean; faces: Partial<Record<'plane' | 'cylinder' | 'cone', number>> }[] = [
    {
        name: 'a T-junction on a cylinder wall\'s rim',
        c: { tool: 'cylinder', op: 'unite', axis: new Vector3(0, 1, 0), radius: 0.28, offset: [0, 0.15], units: 'm', move: still,
            place: { axis: new Vector3(0, -1, 0), angle: 0, at: at(0, 0, 0), scale: 1, mirror: false } },
        units: 'm', ascii: false, faces: { plane: 9, cylinder: 1 },
    },
    {
        name: 'two T-junctions on one chord',
        c: { tool: 'cylinder', op: 'unite', axis: new Vector3(1, 0, 0), radius: 0.2426889114, offset: [0, -0.15], units: 'm', move: still,
            place: { axis: new Vector3(-1, 0, 0), angle: 0, at: at(0, 0, 0), scale: 40, mirror: false } },
        units: 'm', ascii: true, faces: { plane: 9, cylinder: 1 },
    },
    {
        name: 'an ear cut off a rim',
        c: { tool: 'cylinder', op: 'subtract', axis: new Vector3(0, -s2, s2), radius: 0.28, offset: [0, 0], units: 'in', move: still,
            place: { axis: new Vector3(0, -1, 0), angle: 0, at: at(-0.05, -0.05, -0.05), scale: 0.001, mirror: false } },
        units: 'in', ascii: true, faces: { plane: 6, cylinder: 1 },
    },
    {
        name: 'a cone of 1°',
        c: { tool: 'frustum', op: 'unite', axis: new Vector3(1, 0, 0), radius: 0.0930939, offset: [0, 0], units: 'in', move: still,
            place: { axis: new Vector3(0, 1, 0), angle: 0, at: at(0, 0, 0), scale: 40, mirror: false } },
        units: 'in', ascii: true, faces: { plane: 10, cylinder: 2, cone: 2 },
    },
    {
        name: 'a part a millimeter long, in meters',
        c: { tool: 'frustum', op: 'unite', axis: new Vector3(1, 0, 0), radius: 0.2527523, offset: [0.15, 0], units: 'm', move: still,
            place: { axis: new Vector3(0, s2, s2), angle: 0, at: at(0, 0, 0), scale: 0.001, mirror: false } },
        units: 'm', ascii: false, faces: { plane: 10, cylinder: 2, cone: 2 },
    },
];

function bodiesOf(r: StlReadResult): Body[] {
    if (!r.ok) throw new Error(`readStl refused: ${r.message}`);
    return r.bodies.map((b) => ({ mesh: b.mesh, matrix: r.placements.find((p) => p.bodyId === b.id)?.matrix }));
}

const facesOf = (r: StlReadResult) => (r.ok ? r.report.faces : null);

describe('readStl fits the same faces from two tessellations of one solid', () => {
    for (const { name, c, units, ascii, faces } of CASES) {
        it(name, async () => {
            const mesh = await build(c);
            expect(mesh, 'the Boolean built the solid').not.toBeNull();
            const first = await readStl(writeStl([{ mesh: mesh!, matrix: similarity(c.place).toArray() }], { units, ascii }).bytes, { units });
            const second = await readStl(writeStl(bodiesOf(first), { units, ascii }).bytes, { units });
            const expected = { plane: 0, cylinder: 0, cone: 0, sphere: 0, torus: 0, facet: 0, ...faces };
            expect(facesOf(first)).toEqual(expected);
            expect(facesOf(second)).toEqual(expected);
        }, 120_000);
    }
});
