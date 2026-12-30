/**
 * Two half cylinders (fuzz hunt bucket fb9ff3ce53, run 110): A of radius
 * 1.25 about a y-parallel axis, B of radius 0.75 about an x-parallel one,
 * B's top ruling tangent to A's wall at a point of A's top edge. Their
 * section curve has two branches crossing at that point, and each is
 * solved to its own end there, up to 2.7e-5 apart along B's ruling (the
 * touch's lens). A's edge along the first branch, read at its end, ran
 * onto the second, so the second branch's cut was read as meeting that
 * edge at its own start: no vertex of A's wall lay there, the cut was
 * dropped, and B's copy of it went unpaired (`imprint:unpartnered`). A
 * crossing at an end of an edge's span now lies within the tolerance of
 * the vertex there (`crossingWithinEnds`).
 */
import { beforeAll, describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { Matrix4, Vector3 } from '../math/linear';
import { HalfEdgeMesh } from '../half-edge/HalfEdgeMesh';
import { meshFromJSON } from '../half-edge/HalfEdgeMeshIO';
import { validateMesh } from '../half-edge/MeshValidator';
import { computeMassProperties } from '../half-edge/MassProperties';
import { loadKernel } from '../kernelLoad';
import { bakeRigidTransform } from '../scene/bakeRigidTransform';
import { exactBoolean } from './ExactBoolean';
import { withOperandWeld } from './BooleanScale';

beforeAll(async () => {
    await loadKernel();
}, 120_000);

function operands(turned: boolean): [HalfEdgeMesh, HalfEdgeMesh] {
    const d = JSON.parse(readFileSync(new URL('./ExactBoolean.touchOnEdge.fixture.json', import.meta.url), 'utf-8'));
    const a = new HalfEdgeMesh(), b = new HalfEdgeMesh();
    meshFromJSON(a, d.a);
    meshFromJSON(b, d.b);
    if (turned) {
        const m = new Matrix4().makeRotationAxis(new Vector3(1, 2, 3).normalize(), 0.7).setPosition(0.3, -0.2, 0.1);
        bakeRigidTransform(a, m);
        bakeRigidTransform(b, m);
    }
    return [a, b];
}

function volumeOf(op: 'union' | 'intersection' | 'difference', turned: boolean): number {
    const [a, b] = operands(turned);
    const r = withOperandWeld([a, b], () => exactBoolean(a, b, op));
    if (r.kind !== 'exact') throw new Error(`refused at ${r.stage}: ${r.reason} — ${r.message}`);
    expect(validateMesh(r.mesh, '+1', { expectClosed: true })).toEqual([]);
    return computeMassProperties(r.mesh).volume!;
}

describe('two half cylinders touching at a point of one\'s edge', () => {
    for (const turned of [false, true]) {
        it(`every operation is exact${turned ? ', the pair turned' : ''}, and the volumes agree`, () => {
            const [a, b] = operands(turned);
            const va = computeMassProperties(a).volume!, vb = computeMassProperties(b).volume!;
            const diff = volumeOf('difference', turned), common = volumeOf('intersection', turned), all = volumeOf('union', turned);
            expect(Math.abs(diff + common - va) / va).toBeLessThan(1e-6);
            expect(Math.abs(all - (va + vb - common)) / all).toBeLessThan(1e-6);
            expect(Math.abs(diff - 4.21178131783) / diff).toBeLessThan(1e-6);
        }, 120_000);
    }
});
