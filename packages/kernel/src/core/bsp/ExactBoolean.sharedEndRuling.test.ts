/**
 * A Boolean the motion check found refused in one frame and answered in
 * another (fuzz hunt bucket fb9ff3ce53, seed-92 rerun): two twisted
 * boxes (every side a bilinear patch) sharing a corner, an edge of each
 * lying along an edge of the other.
 *
 * Where two sides' end rulings lie on one line, the trace of their
 * crossing met that line at a point where the sides are tangent: it could
 * not clip the curve there, and refused. The march took the pair instead
 * and read the shared line in pieces that differed from frame to frame,
 * and one frame refused (no exact form for a curve that turned onto the
 * line). The trace now ends a branch on a ruling both sides share, and the
 * shared end rulings are curves of the pair, whole.
 *
 * The same operands in two frames (moved, and as the scene had them)
 * must give the same volumes, and each frame's volumes must agree with
 * the operands'.
 */
import { beforeAll, describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { HalfEdgeMesh } from '../half-edge/HalfEdgeMesh';
import { meshFromJSON } from '../half-edge/HalfEdgeMeshIO';
import { validateMesh } from '../half-edge/MeshValidator';
import { computeMassProperties } from '../half-edge/MassProperties';
import { faceFaceCurvesNow } from '../math/FaceFaceIntersection';
import { loadKernel } from '../kernelLoad';
import { exactBoolean } from './ExactBoolean';
import { withOperandWeld } from './BooleanScale';

beforeAll(async () => {
    await loadKernel();
}, 120_000);

type Frame = 'moved' | 'here';

function operands(frame: Frame): [HalfEdgeMesh, HalfEdgeMesh] {
    const d = JSON.parse(readFileSync(new URL('./ExactBoolean.twistedBoxesSharingEdges.fixture.json', import.meta.url), 'utf-8'))[frame];
    const a = new HalfEdgeMesh(), b = new HalfEdgeMesh();
    meshFromJSON(a, d.a);
    meshFromJSON(b, d.b);
    return [a, b];
}

function volumes(frame: Frame): Record<'union' | 'intersection' | 'difference' | 'a' | 'b', number> {
    const out: Partial<Record<'union' | 'intersection' | 'difference' | 'a' | 'b', number>> = {};
    for (const op of ['union', 'intersection', 'difference'] as const) {
        const [a, b] = operands(frame);
        const r = withOperandWeld([a, b], () => exactBoolean(a, b, op));
        if (r.kind !== 'exact') throw new Error(`${frame} ${op} refused at ${r.stage}: ${r.reason} — ${r.message}`);
        expect(validateMesh(r.mesh, '+1', { expectClosed: true })).toEqual([]);
        out[op] = computeMassProperties(r.mesh).volume!;
    }
    const [a, b] = operands(frame);
    out.a = computeMassProperties(a).volume!;
    out.b = computeMassProperties(b).volume!;
    return out as Record<'union' | 'intersection' | 'difference' | 'a' | 'b', number>;
}

describe('two twisted boxes sharing a corner and the lines of two edges', () => {
    it('traces the crossing to the shared line, and the shared end rulings whole', () => {
        const [a, b] = operands('moved');
        const faces = new Map([...a.faces, ...b.faces]);
        // A side of each whose end rulings share a line, and which cross along a straight line that ends on it.
        const crossing = faceFaceCurvesNow(a.faces.get('z06mum9o_b5c')!, b.faces.get('z06mum9o_b3g')!, { faces });
        if (crossing.kind !== 'intersection') throw new Error(crossing.kind);
        expect(crossing.method).toBe('ruled-trace');
        const lengths = crossing.curves.map((c) => c.point(0).distanceTo(c.point(1))).sort((x, y) => x - y);
        expect(lengths.length).toBe(2);
        expect(lengths[0]).toBeCloseTo(0.5, 9);
        const line = crossing.curves.find((c) => c.point(0).distanceTo(c.point(1)) > 1)!;
        const p0 = line.point(0), d = line.point(1).sub(p0);
        for (let i = 1; i < 64; i++) {
            const q = line.point(i / 64);
            expect(q.clone().sub(p0).cross(d).length() / d.length()).toBeLessThan(1e-7);
        }
        // Two sides meeting only along a shared edge's line: that stretch, whole (A's edge, 1 long).
        const edge = faceFaceCurvesNow(a.faces.get('z06mum9o_b5f')!, b.faces.get('z06mum9o_b3j')!, { faces });
        if (edge.kind !== 'intersection') throw new Error(edge.kind);
        expect(edge.curves.length).toBe(1);
        expect(edge.curves[0].point(0).distanceTo(edge.curves[0].point(1))).toBeCloseTo(1, 9);
    }, 60_000);

    it('gives the same volumes in both frames, each agreeing with the operands', () => {
        const moved = volumes('moved'), here = volumes('here');
        for (const v of [moved, here]) {
            expect(Math.abs(v.a - v.difference - v.intersection) / v.a).toBeLessThan(1e-7);
            expect(Math.abs(v.a + v.b - v.union - v.intersection) / v.a).toBeLessThan(1e-7);
        }
        for (const op of ['union', 'intersection', 'difference'] as const) expect(Math.abs(moved[op] - here[op]) / here.a).toBeLessThan(1e-8);
    }, 300_000);
});
