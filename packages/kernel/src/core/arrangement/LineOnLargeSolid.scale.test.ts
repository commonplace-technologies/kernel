/**
 * A line drawn on a large connected solid (https://github.com/commonplace-technologies/kernel/issues/1378) reads the
 * solid's faces across the draw's plane once while the model stands
 * still, not once for each plane the draw ranks, and its checks measure
 * the solid's volume where it is, without copying the model through its
 * saved form. Counts, not wall-clock.
 */
import { describe, expect, it, vi } from 'vitest';
import { loadKernel } from '../../kernel/index';
import { meshVerbContext } from '../commands/MeshHistory';
import { drawPolyline } from '../verbs/lineVerb';
import { meshGLToHalfEdge } from '../half-edge/MeshGLConverter';
import { computeSignedVolume } from '../half-edge/MeshValidator';
import { closedShellsCopy } from '../half-edge/RadialEdgeOps';

vi.mock('../half-edge/LocalReach', async (importOriginal) => {
    const mod = await importOriginal<typeof import('../half-edge/LocalReach')>();
    return { ...mod, halfEdgesNearBox: vi.fn(mod.halfEdgesNearBox) };
});
vi.mock('../half-edge/DisjointShells', async (importOriginal) => {
    const mod = await importOriginal<typeof import('../half-edge/DisjointShells')>();
    return { ...mod, solidPartOf: vi.fn(mod.solidPartOf) };
});
import { halfEdgesNearBox } from '../half-edge/LocalReach';
import { solidPartOf } from '../half-edge/DisjointShells';

/** A closed slab `n` by `n` by 1, its top and bottom gently bumped so no two triangles merge. */
function bumpySlab(n: number): { numProp: number; vertProperties: Float64Array; triVerts: Uint32Array } {
    const p: number[] = [], t: number[] = [];
    const at = (layer: number, i: number, j: number): number => layer * (n + 1) * (n + 1) + i * (n + 1) + j;
    for (const layer of [0, 1]) {
        for (let i = 0; i <= n; i++) {
            for (let j = 0; j <= n; j++) {
                const rim = i === 0 || j === 0 || i === n || j === n;
                p.push(i, j, layer + (rim ? 0 : 0.05 * Math.sin(i * 1.3) * Math.cos(j * 0.7 + layer)));
            }
        }
    }
    for (let i = 0; i < n; i++) {
        for (let j = 0; j < n; j++) {
            t.push(at(1, i, j), at(1, i + 1, j), at(1, i + 1, j + 1), at(1, i, j), at(1, i + 1, j + 1), at(1, i, j + 1));
            t.push(at(0, i, j), at(0, i + 1, j + 1), at(0, i + 1, j), at(0, i, j), at(0, i, j + 1), at(0, i + 1, j + 1));
        }
    }
    const rim: [number, number][] = [];
    for (let i = 0; i < n; i++) rim.push([i, 0]);
    for (let j = 0; j < n; j++) rim.push([n, j]);
    for (let i = n; i > 0; i--) rim.push([i, n]);
    for (let j = n; j > 0; j--) rim.push([0, j]);
    for (let k = 0; k < rim.length; k++) {
        const [i, j] = rim[k], [i2, j2] = rim[(k + 1) % rim.length];
        t.push(at(0, i, j), at(0, i2, j2), at(1, i2, j2), at(0, i, j), at(1, i2, j2), at(1, i, j));
    }
    return { numProp: 3, vertProperties: new Float64Array(p), triVerts: new Uint32Array(t) };
}

describe('a line on a large connected solid', () => {
    it('a fin on the rim of a 50 by 50 slab', { timeout: 120_000 }, async () => {
        await loadKernel();
        const mesh = meshGLToHalfEdge(bumpySlab(50), { mergeCoplanar: false });
        const ctx = meshVerbContext(mesh);
        const reads = vi.mocked(halfEdgesNearBox);
        const copies = vi.mocked(solidPartOf);
        reads.mockClear();
        copies.mockClear();
        const r = await drawPolyline(ctx, { points: [[10, 0, 1], [10, 0, 1.5], [11, 0, 1.5], [11, 0, 1]] });
        expect(r.ok).toBe(true);
        let read = 0;
        for (const result of reads.mock.results) if (result.type === 'return' && result.value) read += result.value.length;
        // About twice the model's half-edges (it was 27 times: the
        // model's faces read in slabs through the whole solid, again for
        // each plane the draw ranked).
        expect(read).toBeLessThan(4 * mesh.halfEdges.size);
        // The fin is an attached sheet: the solid's volume is summed over
        // its own faces where they are, the same number the copy of the
        // solid alone gives, and no copy is made for it.
        copies.mockClear();
        const volume = computeSignedVolume(mesh);
        expect(copies).not.toHaveBeenCalled();
        expect(volume).toBe(computeSignedVolume(closedShellsCopy(mesh)));
        expect(volume).toBeGreaterThan(2499);
    });
});
