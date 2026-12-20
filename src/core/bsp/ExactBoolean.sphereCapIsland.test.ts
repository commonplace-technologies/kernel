/**
 * A box cutting a unit sphere (two trimmed-patch halves, imported from
 * Rhino) so that one face of the box meets one half in a circle around its
 * dome, inside the cut the box's sides make on that half (problem-model corpus
 * case 2026-10-31-sphere, its cutter moved by
 * https://github.com/commonplace-technologies/kernel/pull/730).
 *
 * The imprint makes each closed cut an island of the half. The circle went
 * in first, as a hole of the half; the sides' cut then made the island
 * around it, and the hole should have gone with that island. The island was
 * read as the plane of its four corners while it still had no surface, so
 * the circle, 0.37 off that plane, read as outside it: the hole stayed
 * with the half, the island covered the cap as well, and the sew found
 * the circle's seam with both sides kept (`sew:unbalanced-seam`).
 */
import { beforeAll, describe, expect, it } from 'vitest';
import { Vector3 } from '../math/linear';
import { HalfEdgeMesh } from '../half-edge/HalfEdgeMesh';
import { meshFromJSON } from '../half-edge/HalfEdgeMeshIO';
import { addCuboidShell } from '../half-edge/CuboidBuilder';
import { findSolidShells } from '../half-edge/DisjointShells';
import { validateMesh } from '../half-edge/MeshValidator';
import { loadKernel } from '../kernelLoad';
import { exactBoolean } from './ExactBoolean';
import fixture from './ExactBoolean.sphereCapIsland.fixture.json';

beforeAll(async () => {
    await loadKernel();
}, 120_000);

function sphere(): HalfEdgeMesh {
    const m = new HalfEdgeMesh();
    meshFromJSON(m, fixture.sphere as never);
    return m;
}

function box(min: readonly number[], max: readonly number[]): HalfEdgeMesh {
    const m = new HalfEdgeMesh();
    addCuboidShell(m, { min: new Vector3(min[0], min[1], min[2]), max: new Vector3(max[0], max[1], max[2]) });
    return m;
}

/** The volume of the unit ball inside the box, by the midpoint rule over x and z (n × n columns). */
function ballInBox(min: readonly number[], max: readonly number[], n = 600): number {
    let v = 0;
    const dx = (max[0] - min[0]) / n, dz = (max[2] - min[2]) / n;
    for (let i = 0; i < n; i++) {
        const x = min[0] + (i + 0.5) * dx;
        for (let k = 0; k < n; k++) {
            const z = min[2] + (k + 0.5) * dz;
            const s2 = 1 - x * x - z * z;
            if (s2 <= 0) continue;
            const s = Math.sqrt(s2);
            v += Math.max(0, Math.min(s, max[1]) - Math.max(-s, min[1]));
        }
    }
    return v * dx * dz;
}

describe('exact Boolean: a box face cutting a circle around a sphere half\'s dome', () => {
    const cases: Array<[string, number[], number[], number]> = [
        // [name, box min, box max, cap height above the box: one shell more]
        ['the corpus cutter', [-0.5589000000650646, -0.7452000000650646, -0.5589000000650648], [0.6411000000746339, 0.854800000074634, 0.6411000000746336], 1],
        ['a box through the upper half only', [-0.6, 0.5, -0.6], [0.6, 0.9, 0.6], 1],
        ['caps cut off both halves', [-0.6, -0.9, -0.6], [0.6, 0.9, 0.6], 2],
    ];
    // The corpus cutter takes 3 s alone on a laptop and 11 to 13 s in a
    // loaded CI job: past vitest's default 5 s on a busy machine.
    for (const [name, min, max, caps] of cases) {
        it(`${name}: the difference is exact, valid, and keeps each cap as its own solid`, () => {
            const r = exactBoolean(sphere(), box(min, max), 'difference');
            if (r.kind === 'refused') expect.fail(`${r.stage}:${r.reason} ${r.message}`);
            if (r.kind !== 'exact') return;
            expect(validateMesh(r.mesh, '+1', { expectClosed: true })).toEqual([]);
            const expected = (4 / 3) * Math.PI - ballInBox(min, max);
            expect(Math.abs(r.volume - expected)).toBeLessThan(2e-3 * expected);
            // The rest of the ball, and each cap above (or below) the box.
            expect(findSolidShells(r.mesh).solids.length).toBe(1 + caps);
        }, 60_000);
    }
});
