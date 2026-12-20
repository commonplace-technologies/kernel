/**
 * A planar face whose holes have collinear edges triangulates to a
 * manifold soup (found by ADR-090 D6 / F1, 2026-09-30).
 *
 * `earcut` triangulates a polygon-with-holes but not conformingly: with two
 * holes on one line (columns in a row on a slab, windows on one sill) it
 * emitted a triangle whose edge ran straight through a hole corner — a
 * T-junction. The composer's own output then could not be fed back to it
 * ("manifold rejected positive as non-manifold"), which D6 needs: a placed
 * Context's composite is folded into its parent's.
 *
 * The holed faces come from the kernel's Boolean; manifold-3d reads the
 * soup directly as the oracle.
 */
import { describe, it, expect, beforeAll } from 'vitest';
import { Vector3 } from '../math/linear';
import { HalfEdgeMesh } from './HalfEdgeMesh';
import { addCuboidShell } from './CuboidBuilder';
import { halfEdgeToMeshGL } from './MeshGLConverter';
import { loadExactBooleanEngine } from '../bsp/MeshBoolean';
import { differenceOf, loadManifoldOracle, readMesh, unionOf } from './ManifoldOracle.testutil';

beforeAll(async () => {
    await Promise.all([loadManifoldOracle(), loadExactBooleanEngine()]);
}, 30_000);

/** manifold-3d reads the soup as one closed solid. */
function readsClosed(mesh: HalfEdgeMesh): void {
    const read = readMesh(mesh);
    expect(read.status).toBe('NoError');
    expect(read.components).toBe(1);
}

function box(min: [number, number, number], max: [number, number, number]): HalfEdgeMesh {
    const m = new HalfEdgeMesh();
    addCuboidShell(m, { min: new Vector3(...min), max: new Vector3(...max) });
    return m;
}

/** Directed edges used other than exactly once each way. */
function nonManifoldEdges(mesh: HalfEdgeMesh): number {
    const soup = halfEdgeToMeshGL(mesh, 101);
    const count = new Map<string, number>();
    const tv = soup.triVerts;
    for (let i = 0; i < tv.length; i += 3) {
        for (let k = 0; k < 3; k++) {
            const key = `${tv[i + k]}>${tv[i + (k + 1) % 3]}`;
            count.set(key, (count.get(key) ?? 0) + 1);
        }
    }
    let bad = 0;
    for (const [key, c] of count) {
        const [a, b] = key.split('>');
        if (c !== 1 || count.get(`${b}>${a}`) !== 1) bad++;
    }
    return bad;
}

describe('MeshGLConverter — holes with collinear edges', () => {
    it.each([
        ['two columns in a row on a slab', [[1, 1], [28.5, 1]]],
        ['three, two in a row', [[1, 1], [28.5, 1], [1, 18.5]]],
        ['four, two rows', [[1, 1], [28.5, 1], [1, 18.5], [28.5, 18.5]]],
    ] as const)('%s: the union is a manifold soup manifold-3d reads', (_label, cols) => {
        const slab = box([0, 0, 0], [30, 20, 0.3]);
        const columns = cols.map(([x, y]) => box([x, y, 0.3], [x + 0.5, y + 0.5, 3.5]));
        const first = unionOf([slab, ...columns]);
        const holed = [...first.faces.values()].filter((f) => f.innerLoops.length >= 2);
        expect(holed.length).toBeGreaterThan(0);
        expect(nonManifoldEdges(first)).toBe(0);
        readsClosed(first);
    });

    it('two windows on one sill through a wall', () => {
        const wall = box([0, 0, 0], [20, 0.3, 3]);
        const windows = [box([2, -1, 1], [4, 1, 2]), box([8, -1, 1], [10, 1, 2])];
        const first = differenceOf(wall, windows);
        expect(nonManifoldEdges(first)).toBe(0);
        const read = readMesh(first);
        expect(read.status).toBe('NoError');
        expect(read.genus).toBe(2);
    });

    it('control: a single hole triangulates exactly as earcut did (no centroid added)', () => {
        const slab = box([0, 0, 0], [30, 20, 0.3]);
        const first = unionOf([slab, box([5, 5, 0.3], [6, 6, 3])]);
        expect([...first.faces.values()].some((f) => f.innerLoops.length === 1)).toBe(true);
        const soup = halfEdgeToMeshGL(first, 101);
        // Every position is a mesh vertex: nothing was inserted.
        expect(soup.vertProperties.length / soup.numProp).toBe(first.vertices.size);
        expect(nonManifoldEdges(first)).toBe(0);
    });
});
