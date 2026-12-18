/**
 * A difference whose A is several solids touching face to face, taken a
 * shell at a time (`ShellwiseBoolean.ts`). `layeredWall` is IFC
 * example-project-location: a wall of three material layers less an opening
 * box. `paneledWall` is IFC wall-elemented-case: panels set side by side
 * less an opening. Both were refused whole (`imprint:unpartnered`).
 * `overlappingWalls` is IFC duplex-apartment rooms-and-spaces: walls and
 * slabs standing in each other, two of them copied twice, less an opening
 * (refused whole as `sew:seam-sense`); its overlapping shells are joined
 * first. Each was answered by the BSP engine; each is now exact, valid,
 * and has the BSP engine's volume.
 *
 * Each fixture is the exact Boolean as the corpus run asked it, by
 * `meshToJSON`: `op`, A and B.
 */
import { readFileSync } from 'node:fs';
import { beforeAll, describe, expect, it } from 'vitest';
import { HalfEdgeMesh } from '../half-edge/HalfEdgeMesh';
import { meshFromJSON } from '../half-edge/HalfEdgeMeshIO';
import { validateMesh } from '../half-edge/MeshValidator';
import { computeMassProperties } from '../half-edge/MassProperties';
import { loadKernel } from '../kernelLoad';
import { exactBoolean } from './ExactBoolean';
import { exactShellByShell } from './ShellwiseBoolean';
import { withOperandWeld } from './BooleanScale';
import { loadExactBooleanEngine, meshDifference } from './MeshBoolean';

beforeAll(async () => {
    await loadKernel();
    await loadExactBooleanEngine();
}, 120_000);

function operands(name: string): [HalfEdgeMesh, HalfEdgeMesh] {
    const d = JSON.parse(readFileSync(new URL(`./ShellwiseBoolean.${name}.fixture.json`, import.meta.url), 'utf-8'));
    const a = new HalfEdgeMesh(), b = new HalfEdgeMesh();
    meshFromJSON(a, d.a);
    meshFromJSON(b, d.b);
    return [a, b];
}

const volume = (m: HalfEdgeMesh): number => computeMassProperties(m).volume!;

describe('a difference from an operand of solids touching face to face', () => {
    for (const name of ['layeredWall', 'paneledWall', 'overlappingWalls']) {
        it(`${name}: refused whole, exact a shell at a time, with the BSP engine's volume`, () => {
            const [a, b] = operands(name);
            expect(withOperandWeld([a, b], () => exactBoolean(a, b, 'difference')).kind).toBe('refused');
            const each = withOperandWeld([a, b], () => exactShellByShell(a, b, 'difference', exactBoolean));
            if (!each) throw new Error('a shell was refused');
            expect(validateMesh(each, '+1', { expectClosed: true })).toEqual([]);
            const [a2, b2] = operands(name);
            const bsp = meshDifference(a2, b2);
            if (!bsp.ok) throw new Error('the BSP engine refused');
            expect(Math.abs(volume(each) - volume(bsp.mesh))).toBeLessThan(1e-9 * volume(a));
        }, 120_000);
    }
});

/**
 * `overlapUnion` is from the verb soak: A is a cylinder and a box standing
 * in it (two shells sharing volume), B a cylinder piece set against A's end
 * face. The union was refused whole (`imprint:unpartnered`); with A's
 * shells joined first it is exact. The BSP engine counted the shells'
 * shared volume twice (17.51 against 17.47), so the check is the sum
 * instead: A's joined volume plus B's, as B meets A only face to face.
 */
describe('a union with an operand whose shells overlap', () => {
    it('joins those shells first, and is exact', () => {
        const [a, b] = operands('overlapUnion');
        expect(withOperandWeld([a, b], () => exactBoolean(a, b, 'union')).kind).toBe('refused');
        const r = withOperandWeld([a, b], () => exactShellByShell(a, b, 'union', exactBoolean));
        if (!r) throw new Error('refused');
        expect(validateMesh(r, '+1', { expectClosed: true })).toEqual([]);
        // The cylinder 12.0429, the box 0.75, sharing 0.0484; B 4.7261.
        expect(volume(r)).toBeCloseTo(12.042864297815322 + 0.75 - 0.04839805965298861 + volume(b), 5);
    }, 120_000);

    it('keeps a union of shells that do not overlap for the engine (no answer here)', () => {
        const [a, b] = operands('layeredWall');
        expect(withOperandWeld([a, b], () => exactShellByShell(a, b, 'union', exactBoolean))).toBeNull();
    }, 120_000);
});
