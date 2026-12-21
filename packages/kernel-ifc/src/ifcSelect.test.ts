import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import '../../kernel/src/core/kernel';
import { computeMassProperties } from '../../kernel/src/core/half-edge/MassProperties';
import { readIfcBodies } from './ifcBodies';
import type { IfcSelect } from './ifcSelect';
import { meshOf } from '../../kernel/src/core/half-edge/ModelTable';

/**
 * Choosing elements before the build. The fixture holds a 4 m wall with a
 * window's opening cut in it, the window, a round column 5 m along x and
 * a slab, all on the ground floor.
 */
const FIXTURE = new Uint8Array(readFileSync(join(__dirname, '../../../test-models/import/ifc/wall-opening-column.ifc')));

async function chosen(select: IfcSelect) {
    const read = await readIfcBodies(FIXTURE, { document: false, select });
    if (!read.ok) throw new Error(read.error.message);
    return read;
}
const classes = (r: Awaited<ReturnType<typeof chosen>>) => r.elements.map((e) => e.ifcClass).sort();

describe('IFC: choosing which elements to build', () => {
    it('builds every element when nothing is asked', async () => {
        const read = await chosen({});
        expect(classes(read)).toEqual(['IfcColumn', 'IfcSlab', 'IfcWall', 'IfcWindow']);
        expect(read.stats.unselected).toBe(0);
    });

    it('chooses by class, in any case, and still cuts the wall\'s opening', async () => {
        const read = await chosen({ classes: ['ifcwall', 'IfcColumn'] });
        expect(classes(read)).toEqual(['IfcColumn', 'IfcWall']);
        expect(read.stats.unselected).toBe(2);
        const wall = read.elements.find((e) => e.ifcClass === 'IfcWall')!;
        expect(wall.cuts).toEqual({ made: 1, refused: 0 });
        expect(computeMassProperties(meshOf(wall.bodies[0].model)).volume).toBeCloseTo(2.4 - 0.42, 9);
    });

    it('chooses by GlobalId', async () => {
        expect(classes(await chosen({ globalIds: ['0bJZ0sIxH9SR0bQ_IB4R3y'] }))).toEqual(['IfcColumn']);
    });

    it('chooses by the story an element stands in, by name or GlobalId', async () => {
        expect(classes(await chosen({ within: ['Ground floor'] }))).toHaveLength(4);
        expect(classes(await chosen({ within: ['2Fm4jaJ2T0r9WHfcJ0VfTV'] }))).toHaveLength(4);
        expect(classes(await chosen({ within: ['Roof'] }))).toEqual([]);
    });

    it('chooses by a box in model meters, keeping any element the box reaches', async () => {
        // A box around the column alone, above the slab (the column stands at x = 5 m, radius 0.15 m; the slab's top is at z = 0).
        const column = await chosen({ box: { min: [4.9, -0.1, 0.5], max: [5.1, 0.1, 1] } });
        expect(classes(column)).toEqual(['IfcColumn']);
        // A box that only grazes the column's side still takes it.
        expect(classes(await chosen({ box: { min: [5.149, -0.01, 1], max: [5.2, 0.01, 2] } }))).toContain('IfcColumn');
        expect(classes(await chosen({ box: { min: [100, 100, 100], max: [101, 101, 101] } }))).toEqual([]);
    });

    it('runs the caller\'s own test, shown where the element stands', async () => {
        const seen: string[] = [];
        const read = await chosen({ where: (c) => { seen.push(c.within.map((p) => p.ifcClass).join('/')); return c.name.startsWith('Round'); } });
        expect(classes(read)).toEqual(['IfcColumn']);
        expect(seen[0].startsWith('IfcBuildingStorey')).toBe(true);
    });
});
