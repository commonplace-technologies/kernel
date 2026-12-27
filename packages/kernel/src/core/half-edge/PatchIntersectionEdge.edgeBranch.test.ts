/**
 * A `patch-intersection` curve that ends on an edge of the patch the other
 * surface holds too, where the two are tangent all along that edge (ABC
 * 00063470: a push's wall on the rim of a twisted side; the fixture is that
 * side's Bézier piece, the wall and the curve's last span). Beside its end
 * the plane across the chord meets the edge as well as the curve, and the
 * solve landed on the edge: in its last microns the curve ran off along the
 * rim and back, up to 2.7e-6 to the side 1e-7 from its end, so it crossed
 * the rim twice and the push was refused `imprint:unpartnered`.
 */
import { beforeAll, expect, it } from 'vitest';
import { Vector3 } from '../math/linear';
import { loadDevelopedArcEvaluator } from './DevelopedArcCore';
import type { PatchIntersectionCurve } from './EdgeCurve';
import fixture from './PatchIntersectionEdge.edgeBranch.fixture.json';
import { patchIntersectionImplOrNull } from './PatchIntersectionCore';

beforeAll(async () => { await loadDevelopedArcEvaluator(); });

const at = (p: { x: number; y: number; z: number }): Vector3 => new Vector3(p.x, p.y, p.z);
const segment = (r: { a: { x: number; y: number; z: number }; b: { x: number; y: number; z: number } }) => ({ type: 'segment' as const, a: at(r.a), b: at(r.b) });

it('stays beside its chord at an end where the surfaces also share an edge', () => {
    const points = fixture.points.map(at);
    const curve: PatchIntersectionCurve = {
        type: 'patch-intersection',
        surfaces: [
            { grid: { kind: 'nurbs-surface-bicubic', surface: {
                degreeU: 3, degreeV: 3, uCount: 4, vCount: 4,
                controls: fixture.controls.map(([x, y, z]) => new Vector3(x, y, z)), weights: new Array(16).fill(1),
                knotsU: [0, 0, 0, 0, 1, 1, 1, 1], knotsV: [0, 0, 0, 0, 1, 1, 1, 1],
            } } },
            { rails: { railA: segment(fixture.rails.railA), railB: segment(fixture.rails.railB) } },
        ],
        nodes: fixture.nodes as Array<[number, number, number, number]>, points,
    };
    const length = points[0].distanceTo(points[1]);
    const short = Array.from({ length: 1000 }, (_, i) => (i + 1) * 2e-6);
    const qs = patchIntersectionImplOrNull()!.pointsAt(curve, short.map((s) => 1 - s));
    // Never farther to the side than from the end itself.
    const worst = Math.max(...qs.map((q, i) => q.distanceTo(points[0].clone().lerp(points[1], 1 - short[i])) / (short[i] * length)));
    expect(worst).toBeLessThanOrEqual(1);
});
