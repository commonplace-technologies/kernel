/**
 * A difference whose A is several solids touching face to face, taken a
 * shell at a time (`ShellwiseBoolean.ts`). `layeredWall` is IFC
 * example-project-location: a wall of three material layers less an opening
 * box. `paneledWall` is IFC wall-elemented-case: panels set side by side
 * less an opening. Both were refused whole (`imprint:unpartnered`) and
 * answered by the BSP engine; each is now exact, valid, keeps one shell per
 * piece of each of A's solids, and has the BSP engine's volume.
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
import { findSolidShells } from '../half-edge/DisjointShells';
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
    for (const name of ['layeredWall', 'paneledWall']) {
        it(`${name}: refused whole, exact a shell at a time, with the BSP engine's volume`, () => {
            const [a, b] = operands(name);
            expect(withOperandWeld([a, b], () => exactBoolean(a, b, 'difference')).kind).toBe('refused');
            const each = withOperandWeld([a, b], () => exactShellByShell(a, b, 'difference', exactBoolean));
            if (!each) throw new Error('a shell was refused');
            expect(validateMesh(each, '+1', { expectClosed: true })).toEqual([]);
            expect(findSolidShells(each).solids.length).toBeGreaterThanOrEqual(findSolidShells(a).solids.length);
            const [a2, b2] = operands(name);
            const bsp = meshDifference(a2, b2);
            if (!bsp.ok) throw new Error('the BSP engine refused');
            expect(Math.abs(volume(each) - volume(bsp.mesh))).toBeLessThan(1e-9 * volume(a));
        }, 120_000);
    }
});
