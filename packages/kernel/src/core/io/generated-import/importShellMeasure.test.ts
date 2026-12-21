import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { Vector3 } from '../../math/linear';
import { describe, expect, it } from 'vitest';
import '../../kernel';
import { addCuboidShell } from '../../half-edge/CuboidBuilder';
import { HalfEdgeMesh } from '../../half-edge/HalfEdgeMesh';
import { momentVolumeAndArea } from '../../half-edge/ShellVolume';
import { importShellMeasure, validateImportShells } from './importShellMeasure';
import { readStepBodies } from './stepBodies';
import { meshOf } from '../../half-edge/ModelTable';

const FIXTURE = join(__dirname, '../../../../../../test-models/import/step/occt/box-blind-hole.step');

describe('importShellMeasure: an imported shell measured on its fill where that decides', () => {
    it('reads a box\'s volume and area off its fill, the exact figures', () => {
        const box = new HalfEdgeMesh();
        addCuboidShell(box, { min: new Vector3(0, 0, 0), max: new Vector3(2, 1, 3) });
        const m = importShellMeasure(box);
        expect(m.exact).toBe(false);
        expect(m.volume).toBeCloseTo(6, 12);
        expect(m.area).toBeCloseTo(22, 12);
    });

    it('measures exactly a part whose fill is not clearly thicker than asked', () => {
        const box = new HalfEdgeMesh();
        addCuboidShell(box, { min: new Vector3(0, 0, 0), max: new Vector3(2, 1, 3) });
        const m = importShellMeasure(box, 10);
        expect(m.exact).toBe(true);
        expect(m.volume).toBeCloseTo(momentVolumeAndArea(box).volume, 12);
    });

    it('gives a curved part read from STEP the sign and, within its fill\'s deviation, the size of its exact volume', async () => {
        const read = await readStepBodies(new Uint8Array(readFileSync(FIXTURE)));
        if (!read.ok) throw new Error(read.error.message);
        const { model } = read.bodies[0];
        const mesh = meshOf(model);
        const exact = momentVolumeAndArea(mesh);
        const m = importShellMeasure(mesh);
        expect(Math.sign(m.volume)).toBe(Math.sign(exact.volume));
        expect(Math.abs(m.volume - exact.volume)).toBeLessThan(1e-2 * Math.abs(exact.volume));
        expect(validateImportShells(mesh, true)).toEqual([]);
    });
});
