/**
 * ADR-309: a use is joined onto an edge by the same band anywhere in
 * space. The band was `radialJoinRel * max(1, |p|, length)`, so 1e5 from
 * the origin a fin edge 1e-5 off a box's upright was joined onto it,
 * while at the origin the same fin was kept apart (`TouchBand.joinScale`).
 */
import { describe, expect, it } from 'vitest';
import { Vector3 } from '../math/linear';
import { HalfEdgeMesh } from './HalfEdgeMesh';
import { addOrientedCuboidShell } from './CuboidBuilder';
import { addQuadSheet, halfFromTo, joinUse, vertexAt } from './RadialFixtures.testutil';

function finJoins(o: Vector3, off: number): boolean {
    const mesh = new HalfEdgeMesh();
    const p = (x: number, y: number, z: number) => o.clone().add(new Vector3(x, y, z));
    addOrientedCuboidShell(mesh, [p(0, 0, 0), p(2, 0, 0), p(2, 2, 0), p(0, 2, 0)], 2);
    const target = halfFromTo(mesh, vertexAt(mesh, p(2, 2, 0)), vertexAt(mesh, p(2, 2, 2)));
    const { vs } = addQuadSheet(mesh, [p(2 + off, 2, 0), p(2 + off, 2, 2), p(3.1, 1.6, 2), p(3.1, 1.6, 0)]);
    try { joinUse(mesh, target, halfFromTo(mesh, vs[0], vs[1])); return true; } catch { return false; }
}

describe('a use joins an edge by one band anywhere', () => {
    for (const o of [new Vector3(), new Vector3(1e5, -4e4, 2e3), new Vector3(-3e5, 2e5, 0)]) {
        it(`at ${o.x}, ${o.y}, ${o.z}`, () => {
            expect(finJoins(o, 0)).toBe(true);
            expect(finJoins(o, 1e-5)).toBe(false);
        });
    }
});
