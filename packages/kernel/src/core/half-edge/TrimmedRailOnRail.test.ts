/**
 * ADR-126 D7 on a `trimmed-rail` face: what a cut leaves of a wall built
 * on a tolerant edge as its rail may still border the pieces of that edge
 * that run along a rail (`liesOnRail`, read by `mayBorderTolerantEdge`),
 * and no other edge of it.
 */
import { beforeAll, describe, expect, it } from 'vitest';
import { Vector3 } from '../math/linear';
import { HalfEdgeMesh } from './HalfEdgeMesh';
import { LINE_CURVE, type ArcCurve } from './EdgeCurve';
import { loadDevelopedArcEvaluator } from './DevelopedArcCore';
import { handFace } from '../math/CurveSurfaceIntersection.testutil';
import { railPairPoint, type RailPairValue } from '../math/RailPairSurface';
import { liesOnRail } from './TrimmedRailOnRail';
import { mayBorderTolerantEdge } from './ToleranceOps';

beforeAll(async () => { await loadDevelopedArcEvaluator(); });

const R = 2, H = 4;
const arc = (z: number, from = 0, to = 1): ArcCurve => ({
    type: 'arc', center: new Vector3(0, 0, z), normal: new Vector3(0, 0, 1), refAxis: new Vector3(1, 0, 0),
    radius: R, startAngle: from * 1.5 * Math.PI, sweepAngle: (to - from) * 1.5 * Math.PI,
});

/** The rectangle `[0.2, 0.6] × [0, vb]` of a 270° band: its first edge on rail A, its third at `v = vb`. */
function rect(vb: number) {
    const mesh = new HalfEdgeMesh();
    const rails: RailPairValue = { railA: arc(0), railB: arc(H) };
    const S = (u: number, v: number) => railPairPoint(rails, u, v);
    const face = handFace(
        mesh, [S(0.2, 0), S(0.6, 0), S(0.6, vb), S(0.2, vb)],
        () => ({ kind: 'trimmed-rail', rails, sourceKind: 'ruled' }),
        { curves: [arc(0, 0.2, 0.6), LINE_CURVE, arc(vb * H, 0.6, 0.2), LINE_CURVE] },
    );
    return { mesh, face, ring: mesh.getFaceHalfEdges(face, 'outer') };
}

describe('a tolerant edge beside a trimmed-rail face', () => {
    it('may border it where it runs along a rail, on either rail', () => {
        for (const vb of [0.5, 1]) {
            const { mesh, face, ring } = rect(vb);
            const along = ring.filter((h) => liesOnRail(face, h));
            // The edge on rail A; and at v = 1, the edge on rail B too.
            expect(along.length).toBe(vb === 1 ? 2 : 1);
            for (const h of along) expect(mayBorderTolerantEdge(mesh, h)).toBe(true);
        }
    });

    it('may not border it across the band or along a section that is no rail', () => {
        const { mesh, face, ring } = rect(0.5);
        const off = ring.filter((h) => !liesOnRail(face, h));
        // Two rulings and the section at v = 0.5.
        expect(off.length).toBe(3);
        for (const h of off) expect(mayBorderTolerantEdge(mesh, h)).toBe(false);
    });
});
