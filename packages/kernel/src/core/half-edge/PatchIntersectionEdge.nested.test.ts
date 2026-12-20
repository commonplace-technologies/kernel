/**
 * A `patch-intersection` curve on a surface whose rails are themselves
 * `patch-intersection` curves (a freeform shift's wall, carried as a
 * cutter in the exact Boolean): reading the outer curve solves the inner
 * ones inside its own Newton step. Each depth of the solve keeps its own
 * system and reads; before, the inner solve overwrote the outer one's and
 * the outer curve's points landed 4.7e-2 off it (ABC 00061859).
 */
import { beforeAll, describe, expect, it } from 'vitest';
import { Vector3 } from '../math/linear';
import { loadDevelopedArcEvaluator } from './DevelopedArcCore';
import { patchIntersectionImplOrNull } from './PatchIntersectionCore';
import type { PatchIntersectionCurve } from './EdgeCurve';
import type { RailCurveValue, RailPairValue } from '../math/RailPairEval';
import { fitRailToSamples } from '../math/RailPairSurface';
import { railPoint } from '../math/RailPairScale';

beforeAll(async () => { await loadDevelopedArcEvaluator(); });

const P = (x: number, y: number, z: number): Vector3 => new Vector3(x, y, z);
const N = 9;
const ws = Array.from({ length: N }, (_, i) => i / (N - 1));

/** The sheet over [-1, 3]² at heights z0 (x = -1) to z1 (x = 3). */
function sheet(z0: number, z1: number): RailPairValue {
    return { railA: { type: 'segment', a: P(-1, -1, z0), b: P(3, -1, z1) }, railB: { type: 'segment', a: P(-1, 3, z0), b: P(3, 3, z1) } };
}

/** The half circle about (1, 1) of radius 1, at height z. */
function arcAt(z: number): RailCurveValue {
    return { type: 'arc', center: P(1, 1, z), radius: 1, normal: P(0, 0, 1), refAxis: P(1, 0, 0), startAngle: 0, sweepAngle: Math.PI };
}

const onCircle = (w: number, z: number): Vector3 => P(1 + Math.cos(Math.PI * w), 1 + Math.sin(Math.PI * w), z);

/** The chart of `sheet(z0, z1)` meeting a half cylinder whose rails stand at `zA` and `zB`. */
function chart(z0: number, z1: number, cylinder: RailPairValue, zA: number, zB: number): PatchIntersectionCurve {
    const zAt = (x: number): number => z0 + ((x + 1) / 4) * (z1 - z0);
    const points = ws.map((w) => { const p = onCircle(w, 0); p.z = zAt(p.x); return p; });
    return {
        type: 'patch-intersection',
        surfaces: [{ rails: sheet(z0, z1) }, { rails: cylinder }],
        nodes: points.map((p, i) => [(p.x + 1) / 4, (p.y + 1) / 4, ws[i], (p.z - zA) / (zB - zA)]),
        points,
    };
}

describe('patch-intersection on a wall of patch-intersection rails', () => {
    it('reads points on both surfaces', () => {
        const impl = patchIntersectionImplOrNull();
        expect(impl).not.toBeNull();
        // The half cylinder as a ruled surface on two charts: its circles
        // where level sheets z = -2 and z = 2 cut a plain half cylinder.
        const plain: RailPairValue = { railA: arcAt(-3), railB: arcAt(3) };
        const wall: RailPairValue = {
            railA: chart(-2, -2, plain, -3, 3) as RailCurveValue,
            railB: chart(2, 2, plain, -3, 3) as RailCurveValue,
        };
        // A tilted sheet z = 0.3 + 0.2 (x + 1) meets it along an ellipse arc.
        const outer = chart(0.3, 1.1, wall, -2, 2);
        const ts = Array.from({ length: 33 }, (_, i) => i / 32);
        for (const q of impl!.pointsAt(outer, ts)) {
            expect(Math.abs(Math.hypot(q.x - 1, q.y - 1) - 1)).toBeLessThan(1e-9);
            expect(Math.abs(q.z - (0.3 + 0.2 * (q.x + 1)))).toBeLessThan(1e-9);
        }
    });

    it('fits as a rail with its ends on the rail edge\'s vertices', () => {
        // An imported vertex may stand off the chart's end within its band
        // (validator rule 28): the rail's end nodes go on the vertices, and
        // the samples between are matched exactly.
        const plain: RailPairValue = { railA: arcAt(-3), railB: arcAt(3) };
        const c = chart(0.3, 1.1, plain, -3, 3);
        const ts = Array.from({ length: 17 }, (_, i) => i / 16);
        const samples = patchIntersectionImplOrNull()!.pointsAt(c, ts);
        samples[0].z += 2.5e-10;
        samples[16].z -= 2.5e-10;
        const fwd = fitRailToSamples(c, samples, 1e-12);
        expect(fwd).not.toBeNull();
        expect(railPoint(fwd!, 0)).toEqual(samples[0]);
        expect(railPoint(fwd!, 1)).toEqual(samples[16]);
        const back = fitRailToSamples(c, [...samples].reverse(), 1e-12);
        expect(back).not.toBeNull();
        expect(railPoint(back!, 0)).toEqual(samples[16]);
    });
});
