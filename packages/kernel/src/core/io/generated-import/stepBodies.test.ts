import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { Matrix4, Vector3 } from '../../math/linear';
import { describe, expect, it } from 'vitest';
import '../../kernel';
import { addCuboidShell } from '../../half-edge/CuboidBuilder';
import { HalfEdgeMesh } from '../../half-edge/HalfEdgeMesh';
import { computeMassProperties } from '../../half-edge/MassProperties';
import { validateMesh } from '../../half-edge/MeshValidator';
import { exportPlacements } from '../../../../../kernel-step/src/StepExporter';
import { readStep } from './readers/stepReader';
import { readStepBodies } from './stepBodies';
import { meshOf } from '../../half-edge/ModelTable';

const FIXTURE = join(__dirname, '../../../../../../test-models/import/step/occt/box-blind-hole.step');

describe('readStepBodies: a STEP file as kernel bodies, with no scene (plan 132 step 6)', () => {
    it('reads the OCCT box with a blind hole as one valid closed body that measures what the file states', async () => {
        const read = await readStepBodies(new Uint8Array(readFileSync(FIXTURE)));
        if (!read.ok) throw new Error(read.error.message);
        expect(read.bodies).toHaveLength(1);
        const { model, open } = read.bodies[0];
        const mesh = meshOf(model);
        expect(open).toBe(false);
        expect(validateMesh(mesh, '+1', { expectClosed: true })).toEqual([]);
        expect(read.validation.every((v) => v.pass)).toBe(true);
        expect(read.uncertainty).toBeGreaterThan(0);
        expect(read.stats.solids).toBe(1);
    });

    it('reads back a box the writer wrote, in the file\'s unit, at its placement', async () => {
        const box = new HalfEdgeMesh();
        addCuboidShell(box, { min: new Vector3(0, 0, 0), max: new Vector3(2, 1, 3) });
        const volume = computeMassProperties(box).volume!;
        const written = exportPlacements(
            [{ mesh: box, world: new Matrix4().makeTranslation(5, 0, 0) }],
            { projectName: 'box', author: '', timestamp: new Date(0), units: 'mm' },
        );
        const read = await readStepBodies(new TextEncoder().encode(written.text));
        if (!read.ok) throw new Error(read.error.message);
        expect(read.unit).toBe('mm');
        expect(read.bodies).toHaveLength(1);
        expect(computeMassProperties(meshOf(read.bodies[0].model)).volume!).toBeCloseTo(volume, 9);
        expect(validateMesh(meshOf(read.bodies[0].model), '+1', { expectClosed: true })).toEqual([]);
    });

    it('refuses a body whose geometry is malformed with a parse error that says what and where, not a TypeError', async () => {
        const text = readFileSync(FIXTURE, 'utf8');
        const corner = /VERTEX_POINT\('[^']*',\s*#(\d+)\)/.exec(text)![1];
        const broken = text.replace(new RegExp(`(#${corner} = CARTESIAN_POINT\\('[^']*',\\(\\s*)[-\\d.E+]+`), '$1#');
        expect(broken).not.toBe(text);
        const why = Object.keys(readStep(new TextEncoder().encode(broken)).stats.refused);
        expect(why).toHaveLength(1);
        expect(why[0]).toMatch(/^error: STEP: a reference '#' without an id at \d+$/);
        const read = await readStepBodies(new TextEncoder().encode(broken));
        expect(read.ok).toBe(false);
    });

    it('says a file it cannot read is unreadable, and builds nothing', async () => {
        const read = await readStepBodies(new TextEncoder().encode('not a STEP file'));
        expect(read.ok).toBe(false);
        if (!read.ok) expect(read.error.code).toBe('unreadable');
    });
});
