/**
 * The exact Boolean of a cylinder inside another and touching it (OCCT
 * `bopcommon_simple` ZE8, see `ExactBoolean.selfTouching.test.ts`) does not
 * hang on rounding. Every projection onto a rail pair is nudged by one ulp
 * (up, then down): the result must be the same.
 *
 * It did: where the curve the two walls share crosses the small wall's
 * seam, the chart placed the crossing by where the projections' `u`
 * jumped a turn, which they do only once the far side is nearer by their
 * tie band, so the vertex cut there stood 4e-9 off the seam on one side or
 * the other, as rounding fell. Off it on the far side, the wall's piece
 * read it a turn away, and the two operands' seams were split at different
 * points (`imprint:unpartnered`). The crossing is now found on the seam
 * ruling itself (`SurfaceIntersectionAlong.ts`).
 */
import { beforeAll, describe, expect, it, vi } from 'vitest';
import { Vector3 } from '../math/linear';

vi.mock('../math/RailPairSurface', async (original) => {
    const m = await original<typeof import('../math/RailPairSurface')>();
    const nudge = (x: number): number => {
        const dir = process.env.ULP_NUDGE === 'down' ? -1 : process.env.ULP_NUDGE === 'up' ? 1 : 0;
        return Math.min(1, Math.max(0, x * (1 + dir * Number.EPSILON)));
    };
    return {
        ...m,
        projectToRailPair: (...args: Parameters<typeof m.projectToRailPair>) => {
            const r = m.projectToRailPair(...args);
            return { ...r, u: nudge(r.u), v: nudge(r.v) };
        },
    };
});

import { validateMesh } from '../half-edge/MeshValidator';
import { buildMonogonSolid } from '../half-edge/DevelopedArcTrim.testutil';
import { loadDevelopedArcEvaluator } from '../half-edge/DevelopedArcCore';
import { loadHostPatchImpl } from '../half-edge/HostPatchCore';
import { loadCurveIntersectionSolver } from '../math/CurveIntersection';
import { loadFaceIntersectionSolver } from '../math/FaceIntersection';
import { exactBoolean } from './ExactBoolean';
import { withOperandWeld } from './BooleanScale';

beforeAll(async () => {
    await Promise.all([loadDevelopedArcEvaluator(), loadCurveIntersectionSolver(), loadFaceIntersectionSolver(), loadHostPatchImpl()]);
}, 120_000);

const T = 120_000;

describe('exact Boolean: a cylinder touching another inside, projections nudged an ulp', () => {
    const layouts = [
        ['seams as OCCT lays them', 0.5, new Vector3(1, 0, 0), new Vector3(0, 0, -1)],
        ['default seams', -0.5, undefined, undefined],
    ] as const;
    for (const nudge of ['up', 'down'] as const) {
        for (const [layout, cx, seamA, seamB] of layouts) {
            it(`${layout}, nudged ${nudge}: intersection`, () => {
                vi.stubEnv('ULP_NUDGE', nudge);
                try {
                    const a = buildMonogonSolid({ center: new Vector3(0, 0, 0), radius: 1, height: 4, seamAxis: seamA }).mesh;
                    const b = buildMonogonSolid({ center: new Vector3(cx, 2, 2), axis: new Vector3(0, -1, 0), radius: 0.5, height: 4, seamAxis: seamB }).mesh;
                    const res = withOperandWeld([a, b], () => exactBoolean(a, b, 'intersection'));
                    if (res.kind !== 'exact') throw new Error(`refused at ${res.stage}: ${res.reason} — ${res.message}`);
                    expect(validateMesh(res.mesh, '+1', { expectClosed: true })).toEqual([]);
                } finally {
                    vi.unstubAllEnvs();
                }
            }, T);
        }
    }
});
