/**
 * The `patch-intersection` end check (validator rule 28) widens each end by
 * its vertex's tolerance as ADR-126 D8 reads it: the vertex's own, or its
 * widest edge's (vertex ≥ edge, `vertexTolerance`), not only a tolerance
 * stored on the vertex itself, which `setVertexTolerance` never stores
 * where an edge already covers it. ABC 00062345: an imported curve ended
 * 2e-10 off a corner whose Bézier edge was tolerant to 6e-9; once a push
 * moved that corner's trims away, the check read a band of 5e-11 and
 * refused the pushed part (`offset.invalid-result`).
 */
import { beforeAll, describe, expect, it } from 'vitest';
import { Vector3 } from '../math/linear';
import { HalfEdgeMesh } from './HalfEdgeMesh';
import { loadDevelopedArcEvaluator } from './DevelopedArcCore';
import { patchIntersectionImplOrNull } from './PatchIntersectionCore';
import type { PatchIntersectionCurve } from './EdgeCurve';
import type { RailPairValue } from '../math/RailPairEval';
import { setEdgeTolerance } from './ToleranceOps';
import { TOLERANCES } from '../math/KernelTolerances';

beforeAll(async () => { await loadDevelopedArcEvaluator(); });

const P = (x: number, y: number, z: number): Vector3 => new Vector3(x, y, z);
const N = 9;
const ws = Array.from({ length: N }, (_, i) => i / (N - 1));

/** A level sheet z = 0.5 over [-1, 3]² meeting the half cylinder about (1, 1) of radius 1: a half circle. */
function halfCircle(): PatchIntersectionCurve {
    const sheet: RailPairValue = { railA: { type: 'segment', a: P(-1, -1, 0.5), b: P(3, -1, 0.5) }, railB: { type: 'segment', a: P(-1, 3, 0.5), b: P(3, 3, 0.5) } };
    const arc = (z: number) => ({ type: 'arc' as const, center: P(1, 1, z), radius: 1, normal: P(0, 0, 1), refAxis: P(1, 0, 0), startAngle: 0, sweepAngle: Math.PI });
    const cylinder: RailPairValue = { railA: arc(-3), railB: arc(3) };
    const points = ws.map((w) => P(1 + Math.cos(Math.PI * w), 1 + Math.sin(Math.PI * w), 0.5));
    return {
        type: 'patch-intersection',
        surfaces: [{ rails: sheet }, { rails: cylinder }],
        nodes: points.map((p, i) => [(p.x + 1) / 4, (p.y + 1) / 4, ws[i], (p.z + 3) / 6]),
        points,
    };
}

describe('rule 28 at an end whose vertex is as wide as its edge', () => {
    // The curve's end stands this far off the vertex: 30 times the band with no tolerance.
    const off = 30 * TOLERANCES.railSurfaceIncidenceRel * (4 + Math.hypot(2, 1, 0.5));
    function fixture() {
        const mesh = new HalfEdgeMesh();
        const c = halfCircle();
        const v0 = mesh.addVertex(c.points[0].clone());
        const { edge, vertex: v1 } = mesh.makeEdgeVertex(v0, c.points[N - 1].clone().add(P(0, 0, off)));
        edge.curve = c;
        edge.twin!.curve = c;
        // Another edge at the off end, a straight line on along -x.
        const { edge: beside } = mesh.makeEdgeVertex(v1, P(-1, 1, 0.5 + off));
        return { mesh, beside };
    }
    const runs = /patch-intersection does not run between its edge's vertices/;

    it('refuses the end when nothing there is tolerant', () => {
        const { mesh } = fixture();
        expect(patchIntersectionImplOrNull()!.validate(mesh).join('\n')).toMatch(runs);
    });

    it('accepts it within the tolerance of another edge at the vertex', () => {
        const { mesh, beside } = fixture();
        setEdgeTolerance(beside, 2 * off);
        expect(patchIntersectionImplOrNull()!.validate(mesh).join('\n')).not.toMatch(runs);
    });

    it('still refuses it past that tolerance', () => {
        const { mesh, beside } = fixture();
        setEdgeTolerance(beside, off / 3);
        expect(patchIntersectionImplOrNull()!.validate(mesh).join('\n')).toMatch(runs);
    });
});
