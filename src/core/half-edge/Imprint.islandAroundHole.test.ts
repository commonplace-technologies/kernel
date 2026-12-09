/**
 * A ring imprinted round a hole the imprint made earlier holds that hole.
 * The exact Boolean imprints a face's curves one at a time: on NIST FTC 06
 * (geometry only) a cutter box's face took a bore's section (a closed
 * curve, an island) before the part's outline round it (a ring of wires
 * closed into an island). The bore's hole stayed in the box face beside
 * the outline's hole, overlapping it (rule 8f), and the subtract was
 * refused `imprint:invalid`. The hole goes with the island that encloses it.
 */
import { beforeAll, describe, expect, it } from 'vitest';
import { Vector3 } from '../math/linear';
import type { EllipseCurve } from './EdgeCurve';
import type { Face, HalfEdgeMesh } from './HalfEdgeMesh';
import { imprint, type ImprintCurve } from './Imprint';
import { validateMesh } from './MeshValidator';
import { cuboid, eulerCounts } from './ImprintMonogon.testutil';
import { loadDevelopedArcEvaluator } from './DevelopedArcCore';
import { loadCurveIntersectionSolver } from '../math/CurveIntersection';

beforeAll(async () => { await Promise.all([loadDevelopedArcEvaluator(), loadCurveIntersectionSolver()]); });

const v = (x: number, y: number) => new Vector3(x, y, 0);

/** A closed ellipse in the top (z = 0), about (cx, cy): imprinted as two edges round an island. */
function ellipse(cx: number, cy: number): ImprintCurve {
    const curve: EllipseCurve = { type: 'ellipse', center: v(cx, cy), axisU: new Vector3(0.4, 0, 0), axisV: new Vector3(0, 0.25, 0), startAngle: 0, sweepAngle: 2 * Math.PI };
    const p = v(cx + 0.4, cy);
    return { curve, start: p, end: p.clone() };
}

/** A square's four sides, each its own curve, as the solid imprint hands them over. */
function square(h: number): ImprintCurve[] {
    const c = [v(-h, -h), v(h, -h), v(h, h), v(-h, h)];
    return c.map((p, i) => ({ curve: { type: 'line' }, start: p.clone(), end: c[(i + 1) % 4].clone() }));
}

/** Imprint each curve alone, over the live pieces of `top`, as `imprintSolids` does. */
function imprintOneByOne(mesh: HalfEdgeMesh, top: Face, curves: readonly ImprintCurve[]): Face[] {
    let pieces: Face[] = [top];
    for (const c of curves) {
        const live = pieces.filter((f) => mesh.faces.get(f.id) === f);
        const res = imprint(mesh, [c], live);
        const next = new Set(live);
        for (const fr of res.faces) for (const p of fr.pieces) next.add(p);
        pieces = [...next];
    }
    return pieces;
}

describe('an island imprinted round an earlier hole', () => {
    it('takes the hole: the host keeps only the island\'s own hole', () => {
        const { mesh, top } = cuboid();
        imprintOneByOne(mesh, top, [ellipse(0.2, 0.1), ...square(1)]);
        expect(validateMesh(mesh, '+1', { expectClosed: true })).toEqual([]);
        expect(top.innerLoops).toHaveLength(1);
        const island = [...mesh.faces.values()].find((f) => f !== top && f.innerLoops.length === 1);
        expect(island, 'the square island holds the ellipse\'s hole').toBeDefined();
        expect(mesh.getFaceHalfEdges(island!, 0).every((h) => h.curve.type === 'ellipse')).toBe(true);
        expect(eulerCounts(mesh).chi).toBe(2);
    });

    it('leaves a hole outside the island in the host', () => {
        const { mesh, top } = cuboid();
        imprintOneByOne(mesh, top, [ellipse(1.4, 1.4), ...square(1)]);
        expect(validateMesh(mesh, '+1', { expectClosed: true })).toEqual([]);
        expect(top.innerLoops).toHaveLength(2);
        expect(eulerCounts(mesh).chi).toBe(2);
    });
});
