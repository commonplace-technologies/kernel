/**
 * The exact Boolean of a cylinder inside another and touching it, their
 * axes square (OCCT `bop*_simple` ZE8, ZE9). They meet in a figure of
 * eight: two loops through the touching point, each round the small
 * cylinder once, two ovals on the large one meeting at that point. The
 * solver traces it as one closed curve through the point twice, which
 * neither wall could take. Now it is split there into its two loops
 * (`SelfTouchSplit.ts`); a loop crossing the small wall's seam is started
 * again there (`reseatSurfaceIntersection`); and the second oval, through
 * the vertex the first is cut at, bounds a face of its own (a petal: the
 * large wall's loop passes the vertex twice). Where the first oval is a
 * hole, the fan at the touching point is sorted by the loops' real
 * directions there (`chartStepLeaving` skips the node a hair off the
 * split point).
 *
 * Where both walls' seams run through the touching point (OCCT ZE7) the
 * solver's curve is split into its loops before it is charted, each loop
 * from the point round to it on both seams.
 *
 * The difference leaves the large wall pinched at the touching point (a
 * vertex with two fans), and the reverse difference two pieces touching
 * there (OCCT `bopcut`/`boptuc` ZE7–ZF1). The tunnel is one shell
 * pinched at a point, kept since 2026-11-28 (ADR-110 ruling 5 as amended
 * 2026-11-25: rule 14 counts it on its cover). The two pieces are two
 * solids touching at a point only: kept since 2026-12-09 as two solids,
 * each with its own vertex there (`splitPinchBetweenShells`), as two
 * boxes united corner to corner are (ADR-034 property 4: a point touch
 * is kept, never shared).
 * Where the curve's two passes cross at a shallow angle (ZE7, the small
 * cylinder less the large one) the pair of nearest points lies off the
 * crossing; each pass is placed again at the crossing before the split.
 */
import { beforeAll, describe, expect, it } from 'vitest';
import { Vector3 } from '../math/linear';
import { validateMesh } from '../half-edge/MeshValidator';
import { buildMonogonSolid } from '../half-edge/DevelopedArcTrim.testutil';
import { loadDevelopedArcEvaluator } from '../half-edge/DevelopedArcCore';
import { loadHostPatchImpl } from '../half-edge/HostPatchCore';
import { loadCurveIntersectionSolver } from '../math/CurveIntersection';
import { loadFaceIntersectionSolver } from '../math/FaceIntersection';
import { exactBoolean } from './ExactBoolean';
import { loadExactBooleanEngine, meshDifference } from './MeshBoolean';
import { computeEulerPoincareCounts } from '../half-edge/MeshValidator';
import { pinchedVertices } from '../half-edge/PinchedVertices';
import { withOperandWeld } from './BooleanScale';
import { computeMassProperties } from '../half-edge/MassProperties';
import { loadFaceArea } from '../half-edge/FaceAreaCore';

beforeAll(async () => {
    await Promise.all([loadExactBooleanEngine(), loadDevelopedArcEvaluator(), loadCurveIntersectionSolver(), loadFaceIntersectionSolver(), loadHostPatchImpl(), loadFaceArea()]);
}, 120_000);

const T = 120_000;

/** Where the small cylinder (center x = `cx`) touches the large wall. */
const touch = (cx: number) => new Vector3(Math.sign(cx), 0, 2);

/** `8 ∫₀¹ s²(1 − s²)√(1 + s²) ds` by Simpson's rule: the common volume (see below). */
function commonVolume(): number {
    const n = 4000, h = 1 / n;
    const f = (s: number) => s * s * (1 - s * s) * Math.sqrt(1 + s * s);
    let sum = f(0) + f(1);
    for (let i = 1; i < n; i++) sum += (i % 2 ? 4 : 2) * f(i * h);
    return (8 * sum * h) / 3;
}

describe('exact Boolean: a cylinder inside another, touching it, axes square', () => {
    // Large: r 1 about the z axis, z ∈ [0, 4]. Small: r 0.5 along −y
    // through (±0.5, 2, 2), y ∈ [−2, 2]; it touches the large wall at
    // (±1, 0, 2). Inside the large one the small one holds, over its disc,
    // 2√(1 − x²) of y: ∫∫ 2√(1 − x²) dx dz = 4 ∫₀¹ (1 − x)√(x(1 + x)) dx,
    // which x = s² makes smooth.
    const common = commonVolume();
    // The touching point on the large wall's seam with the small wall's
    // seam underneath (OCCT's layout), and off both seams (the default
    // seams, touching on the far side), and both seams through the touching
    // point (OCCT ZE7: no chart of the whole curve can be built there, so
    // it is split into its loops first, `splitFaceCurveAtDoublePoint`).
    const layouts = [
        ['seams as OCCT lays them', 0.5, new Vector3(1, 0, 0), new Vector3(0, 0, -1)],
        ['default seams', -0.5, undefined, undefined],
        ['both seams through the touching point', 0.5, new Vector3(1, 0, 0), new Vector3(1, 0, 0)],
    ] as const;
    const cases = [
        ['intersection', common],
        ['union', 4 * Math.PI + Math.PI - common],
    ] as const;
    for (const [layout, cx, seamA, seamB] of layouts) {
        for (const [op, want] of cases) {
            it(`${layout}: ${op}`, () => {
                const a = buildMonogonSolid({ center: new Vector3(0, 0, 0), radius: 1, height: 4, seamAxis: seamA }).mesh;
                const b = buildMonogonSolid({ center: new Vector3(cx, 2, 2), axis: new Vector3(0, -1, 0), radius: 0.5, height: 4, seamAxis: seamB }).mesh;
                const res = withOperandWeld([a, b], () => exactBoolean(a, b, op));
                if (res.kind !== 'exact') throw new Error(`refused at ${res.stage}: ${res.reason} — ${res.message}`);
                expect(validateMesh(res.mesh, '+1', { expectClosed: true })).toEqual([]);
                const volume = computeMassProperties(res.mesh).volume;
                if (volume === null) throw new Error('the result has no volume');
                expect(Math.abs(volume - want) / want).toBeLessThan(1e-6);
            }, T);
        }
    }

    for (const [layout, cx, seamA, seamB] of layouts) {
        const operands = () => ({
            a: buildMonogonSolid({ center: new Vector3(0, 0, 0), radius: 1, height: 4, seamAxis: seamA }).mesh,
            b: buildMonogonSolid({ center: new Vector3(cx, 2, 2), axis: new Vector3(0, -1, 0), radius: 0.5, height: 4, seamAxis: seamB }).mesh,
        });
        // ADR-110 ruling 5, amended 2026-11-25: one shell pinched at
        // a point is kept, rule 14 counting it on its cover (each fan at the
        // touching point a vertex). Two solids touching only there stay
        // refused (decision as first ruled).
        it(`${layout}: large less small (a tunnel touching the wall) is kept, pinched at the touching point`, () => {
            const { a, b } = operands();
            const res = withOperandWeld([a, b], () => exactBoolean(a, b, 'difference'));
            if (res.kind !== 'exact') throw new Error(`refused at ${res.stage}: ${res.reason} — ${res.message}`);
            expect(validateMesh(res.mesh, '+1', { expectClosed: true })).toEqual([]);
            expect(pinchedVertices(res.mesh).length).toBeGreaterThan(0);
            const volume = computeMassProperties(res.mesh).volume!;
            const want = 4 * Math.PI - common;
            expect(Math.abs(volume - want) / want).toBeLessThan(1e-6);
            expect(meshDifference(a, b, { exactFirst: true }).ok).toBe(true);
        }, T);
        it(`${layout}: small less large (two pieces touching) is kept as two solids, the point not shared`, () => {
            const { a, b } = operands();
            const res = withOperandWeld([b, a], () => exactBoolean(b, a, 'difference'));
            if (res.kind !== 'exact') throw new Error(`refused at ${res.stage}: ${res.reason} — ${res.message}`);
            expect(validateMesh(res.mesh, '+1', { expectClosed: true })).toEqual([]);
            expect(pinchedVertices(res.mesh)).toEqual([]);
            expect(computeEulerPoincareCounts(res.mesh).C).toBe(2);
            const atTouch = [...res.mesh.vertices.values()].filter((v) => v.position.distanceTo(touch(cx)) < 1e-6);
            expect(atTouch.length).toBe(2);
            const volume = computeMassProperties(res.mesh).volume!;
            const want = Math.PI - common;
            expect(Math.abs(volume - want) / want).toBeLessThan(1e-6);
            const r = meshDifference(b, a, { exactFirst: true });
            expect(r.ok).toBe(true);
        }, T);
    }
});
