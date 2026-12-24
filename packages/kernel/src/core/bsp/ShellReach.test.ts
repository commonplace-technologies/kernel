import { describe, expect, it } from 'vitest';
import { HalfEdgeMesh } from '../half-edge/HalfEdgeMesh';
import { Matrix4, Vector3 } from '../math/linear';
import { addCuboidShell } from '../half-edge/CuboidBuilder';
import { bakeRigidTransform } from '../scene/bakeRigidTransform';
import { shellReachReader } from './ShellReach';

// Two unit boxes as one mesh's shells, the second `gap` past the first in
// x, then both turned about z by `turn`: their axis-aligned boxes meet
// once the turn is large enough, their faces never come nearer.
function twoBoxes(gap: number, turn: number): { mesh: HalfEdgeMesh; shells: Set<string>[] } {
    const mesh = new HalfEdgeMesh();
    const shells = [0, 1 + gap].map((x0) => {
        const before = new Set(mesh.faces.keys());
        addCuboidShell(mesh, { min: new Vector3(x0, 0, 0), max: new Vector3(x0 + 1, 1, 1) });
        return new Set([...mesh.faces.keys()].filter((id) => !before.has(id)));
    });
    bakeRigidTransform(mesh, new Matrix4().makeRotationZ(turn));
    return { mesh, shells };
}

describe('ShellReach: whether two shells come within a distance, in any frame', () => {
    for (const turn of [0, Math.PI / 7, Math.PI / 4]) {
        it(`two boxes 0.25 apart, turned ${turn.toFixed(3)}: within 0.3, not within 0.2`, () => {
            const { mesh, shells } = twoBoxes(0.25, turn);
            const [p, q] = shells.map((faces) => ({ mesh, faces }));
            expect(shellReachReader(0.3)(p, q)).toBe(true);
            expect(shellReachReader(0.2)(p, q)).toBe(false);
        });
    }
    it('a box inside a larger one reaches it, however far their faces are', () => {
        const mesh = new HalfEdgeMesh();
        const shells = [[0, 10], [4, 5]].map(([lo, hi]) => {
            const before = new Set(mesh.faces.keys());
            addCuboidShell(mesh, { min: new Vector3(lo, lo, lo), max: new Vector3(hi, hi, hi) });
            return new Set([...mesh.faces.keys()].filter((id) => !before.has(id)));
        });
        const [outer, inner] = shells.map((faces) => ({ mesh, faces }));
        expect(shellReachReader(0.1)(outer, inner)).toBe(true);
        expect(shellReachReader(0.1)(inner, outer)).toBe(true);
    });

    // Boxes as one mesh's shells, then turned about z by `turn`.
    function boxes(spans: readonly [Vector3, Vector3][], turn: number): { mesh: HalfEdgeMesh; shells: Set<string>[] } {
        const mesh = new HalfEdgeMesh();
        const shells = spans.map(([min, max]) => {
            const before = new Set(mesh.faces.keys());
            addCuboidShell(mesh, { min, max });
            return new Set([...mesh.faces.keys()].filter((id) => !before.has(id)));
        });
        bakeRigidTransform(mesh, new Matrix4().makeRotationZ(turn));
        return { mesh, shells };
    }
    for (const turn of [0, Math.PI / 7]) {
        it(`a post standing 0.05 over the middle of a slab, turned ${turn.toFixed(3)}: within 0.06, not within 0.04`, () => {
            // No corner of either is near a corner of the other: the post's
            // feet lie over the slab's top face.
            const { mesh, shells } = boxes([
                [new Vector3(0, 0, 0), new Vector3(10, 10, 0.3)],
                [new Vector3(4, 4, 0.35), new Vector3(5, 5, 3)],
            ], turn);
            const [slab, post] = shells.map((faces) => ({ mesh, faces }));
            expect(shellReachReader(0.06)(slab, post)).toBe(true);
            expect(shellReachReader(0.06)(post, slab)).toBe(true);
            expect(shellReachReader(0.04)(slab, post)).toBe(false);
        });
        it(`two boxes corner to corner 0.05 apart on the diagonal, turned ${turn.toFixed(3)}: within 0.1, not within 0.04`, () => {
            const d = 0.05 / Math.sqrt(3);
            const { mesh, shells } = boxes([
                [new Vector3(0, 0, 0), new Vector3(1, 1, 1)],
                [new Vector3(1 + d, 1 + d, 1 + d), new Vector3(2, 2, 2)],
            ], turn);
            const [p, q] = shells.map((faces) => ({ mesh, faces }));
            expect(shellReachReader(0.1)(p, q)).toBe(true);
            expect(shellReachReader(0.04)(p, q)).toBe(false);
        });
    }
});
