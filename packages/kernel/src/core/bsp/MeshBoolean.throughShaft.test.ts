/**
 * A box minus a shaft that goes right through it: the plainest Boolean with
 * a tunnel. Two things are pinned here.
 *
 * 1. The RESULT. Each mouth of the tunnel is a hole in one face (an inner
 *    loop), every other face is a plain quad, and no vertex is left on an
 *    edge of the box. Before the sliver fold fix (`MergeController`, pass 1)
 *    a zero-area sliver on one cap was folded into a shaft wall: that cap
 *    came back as one loop bridged to the hole along two overlapping edges,
 *    the wall as a quad with a spike out to the box's edge, and the box's
 *    edge with a vertex on it (V = 17). Validator-clean, and wrong.
 *
 * 2. What the compositor makes of it. With both mouths as inner loops the
 *    tunnel's walls meet the rest of the shell only across hole rims, and
 *    `getConnectedComponent` walked a face's outer loop only: from a cap it
 *    never reached the walls, so `findDisjointFaceShells` counted one shell
 *    as two and `getComposedAssembly` on a Context holding the solid went
 *    to compose it instead of handing it back (the scene graph's side:
 *    a host test).
 */
import { describe, expect, it } from 'vitest';
import { Matrix4, Vector3 } from '../math/linear';
import { HalfEdgeMesh } from '../half-edge/HalfEdgeMesh';
import { addCuboidShell } from '../half-edge/CuboidBuilder';
import { computeEulerPoincareCounts, computeSignedVolume, validateMesh } from '../half-edge/MeshValidator';
import { findDisjointFaceShells } from '../half-edge/DisjointShells';
import { meshDifference } from './MeshBoolean';

type V3 = [number, number, number];

function cuboid(min: V3, max: V3, frame: Matrix4): HalfEdgeMesh {
    const m = new HalfEdgeMesh();
    addCuboidShell(m, { min: new Vector3(...min), max: new Vector3(...max) });
    for (const v of m.vertices.values()) v.position.applyMatrix4(frame);
    return m;
}

const FRAMES: { name: string; frame: Matrix4 }[] = [
    { name: 'axis-aligned', frame: new Matrix4() },
    {
        name: 'tilted, off-origin',
        frame: new Matrix4()
            .makeRotationAxis(new Vector3(1, 2, 3).normalize(), 0.7)
            .setPosition(31, -17, 9),
    },
];

function drilled(frame: Matrix4): HalfEdgeMesh {
    const r = meshDifference(cuboid([0, 0, 0], [4, 4, 4], frame), cuboid([1, 1, -1], [2, 2, 5], frame));
    if (!r.ok) throw new Error(`Boolean failed: ${r.reason}`);
    return r.mesh;
}

describe('a box minus a through-shaft', () => {
    for (const { name, frame } of FRAMES) {
        it(`${name}: two holed caps, eight plain quads, no vertex left on a box edge`, () => {
            const mesh = drilled(frame);
            expect(validateMesh(mesh, '+1', { expectClosed: true })).toEqual([]);
            const { C, G } = computeEulerPoincareCounts(mesh);
            expect(C).toBe(1);
            expect(G).toBe(1);
            expect(computeSignedVolume(mesh)).toBeCloseTo(64 - 4, 6);
            // 8 box corners + 8 shaft corners; the bridged cap had a 17th.
            expect(mesh.vertices.size).toBe(16);
            expect(mesh.faces.size).toBe(10);
            const holed = [...mesh.faces.values()].filter((f) => f.innerLoops.length > 0);
            expect(holed.length).toBe(2);
            for (const f of mesh.faces.values()) {
                expect(f.innerLoops.length).toBeLessThanOrEqual(1);
                expect(mesh.getFaceVertices(f, 'outer').length).toBe(4);
                for (let i = 0; i < f.innerLoops.length; i++) {
                    expect(mesh.getFaceVertices(f, i).length).toBe(4);
                }
            }
        });

        it(`${name}: it is ONE shell from every start face`, () => {
            const mesh = drilled(frame);
            const every = new Set(mesh.faces.keys());
            for (const f of mesh.faces.values()) {
                const reached = [...mesh.getConnectedComponent(f.id)].filter((id) => mesh.faces.has(id));
                expect(new Set(reached)).toEqual(every);
            }
            expect(findDisjointFaceShells(mesh).length).toBe(1);
        });
    }
});
