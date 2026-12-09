/**
 * A straight cut between two points a curved cut already joins inside a
 * face is imprinted: the two close a region. The skip for "an edge
 * already joins the ends" held a line stretch to be that edge whatever
 * the edge's curve. ABC 00062695: a box face through a cylinder's cap
 * along its diameter took the wall's half-ellipse first, then skipped the
 * cap's diameter; the half-ellipse stayed a wire, the diameter on the
 * cylinder's side had no partner, and the subtract was refused
 * `imprint:unpartnered`.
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

/** Half an ellipse in the top, from (0.4, 0) round through (0, 0.25) to (−0.4, 0). */
function halfEllipse(): ImprintCurve {
    const curve: EllipseCurve = { type: 'ellipse', center: v(0, 0), axisU: new Vector3(0.4, 0, 0), axisV: new Vector3(0, 0.25, 0), startAngle: 0, sweepAngle: Math.PI };
    return { curve, start: v(0.4, 0), end: v(-0.4, 0) };
}

/** The chord back: (−0.4, 0) to (0.4, 0). */
const chord = (): ImprintCurve => ({ curve: { type: 'line' }, start: v(-0.4, 0), end: v(0.4, 0) });

/** Imprint each curve alone, over the live pieces of `top`, as `imprintSolids` does. */
function imprintOneByOne(mesh: HalfEdgeMesh, top: Face, curves: readonly ImprintCurve[]): void {
    let pieces: Face[] = [top];
    for (const c of curves) {
        const live = pieces.filter((f) => mesh.faces.get(f.id) === f);
        const res = imprint(mesh, [c], live);
        const next = new Set(live);
        for (const fr of res.faces) for (const p of fr.pieces) next.add(p);
        pieces = [...next];
    }
}

describe('a chord under a curve already imprinted between its ends', () => {
    for (const order of ['curve first', 'chord first'] as const) {
        it(`closes the region between them (${order})`, () => {
            const { mesh, top } = cuboid();
            imprintOneByOne(mesh, top, order === 'curve first' ? [halfEllipse(), chord()] : [chord(), halfEllipse()]);
            expect(validateMesh(mesh, '+1', { expectClosed: true })).toEqual([]);
            const island = [...mesh.faces.values()].find((f) => f !== top && f.innerLoops.length === 0
                && mesh.getFaceVertices(f, 'outer').every((p) => p.position.z === 0 && Math.abs(p.position.x) < 1));
            expect(island, 'the half-disc between the chord and the curve').toBeDefined();
            expect(mesh.getFaceHalfEdges(island!, 'outer').map((h) => h.curve.type).sort()).toEqual(['ellipse', 'line']);
            expect(top.innerLoops).toHaveLength(1);
            expect(eulerCounts(mesh).chi).toBe(2);
        });
    }
});
