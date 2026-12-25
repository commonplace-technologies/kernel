/**
 * Two Booleans the motion check found refused in one frame and answered
 * in another (fuzz hunt bucket fb9ff3ce53, seed-92 rerun), each a cut
 * read beside a face's edge.
 *
 * - A loft wall tangent to the flat end of a rounded part along one of its
 *   rulings cuts the part's round wall in a curve that touches the wall's
 *   rim circle, the two within the tolerance over a stretch far longer than
 *   two curves touching usually stay together (they bend nearly alike).
 *   The roots read along that stretch never settled to one touch.
 * - Two twisted boxes (every side a bilinear patch) whose sides share an
 *   end ruling cross along a line from that ruling. Solves near the shared
 *   ruling stop settling short of it, so the trace of the crossing could
 *   not end the line there, and the march read it in pieces.
 *
 * The same operands in two frames (moved, and as the scene had them) must
 * give the same volumes, and each frame's volumes must agree with the
 * operands'.
 */
import { beforeAll, describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { HalfEdgeMesh } from '../half-edge/HalfEdgeMesh';
import { meshFromJSON } from '../half-edge/HalfEdgeMeshIO';
import { validateMesh } from '../half-edge/MeshValidator';
import { computeMassProperties } from '../half-edge/MassProperties';
import { loadKernel } from '../kernelLoad';
import { exactBoolean } from './ExactBoolean';
import { withOperandWeld } from './BooleanScale';

beforeAll(async () => {
    await loadKernel();
}, 120_000);

type Frame = 'moved' | 'here';
type Volumes = Record<'union' | 'intersection' | 'difference' | 'a' | 'b', number>;

function operands(fixture: string, frame: Frame): [HalfEdgeMesh, HalfEdgeMesh] {
    const d = JSON.parse(readFileSync(new URL(`./${fixture}`, import.meta.url), 'utf-8'))[frame];
    const a = new HalfEdgeMesh(), b = new HalfEdgeMesh();
    meshFromJSON(a, d.a);
    meshFromJSON(b, d.b);
    return [a, b];
}

function volumes(fixture: string, frame: Frame): Volumes {
    const out: Partial<Volumes> = {};
    for (const op of ['union', 'intersection', 'difference'] as const) {
        const [a, b] = operands(fixture, frame);
        const r = withOperandWeld([a, b], () => exactBoolean(a, b, op));
        if (r.kind !== 'exact') throw new Error(`${frame} ${op} refused at ${r.stage}: ${r.reason} — ${r.message}`);
        expect(validateMesh(r.mesh, '+1', { expectClosed: true })).toEqual([]);
        out[op] = computeMassProperties(r.mesh).volume!;
    }
    const [a, b] = operands(fixture, frame);
    out.a = computeMassProperties(a).volume!;
    out.b = computeMassProperties(b).volume!;
    return out as Volumes;
}

function expectFramesAgree(fixture: string): void {
    const moved = volumes(fixture, 'moved'), here = volumes(fixture, 'here');
    for (const v of [moved, here]) {
        expect(Math.abs(v.a - v.difference - v.intersection) / v.a).toBeLessThan(1e-7);
        expect(Math.abs(v.a + v.b - v.union - v.intersection) / v.a).toBeLessThan(1e-7);
    }
    for (const op of ['union', 'intersection', 'difference'] as const) expect(Math.abs(moved[op] - here[op]) / here.a).toBeLessThan(1e-8);
}

describe('cuts read beside a face edge, the same in every frame', () => {
    it('a curve touching a rim circle over a long stretch', () => {
        expectFramesAgree('ExactBoolean.cylinderTouchingRim.fixture.json');
    }, 300_000);

    it('a line crossing two twisted boxes from an end ruling they share', () => {
        expectFramesAgree('ExactBoolean.twistedBoxesCrossingAtSharedEdge.fixture.json');
    }, 300_000);
});
