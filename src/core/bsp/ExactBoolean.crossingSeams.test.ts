/**
 * The exact Boolean of a cone (a frustum) crossing a cylinder, axes square,
 * laid out as OpenCASCADE's `bop*_simple` ZK5, ZK7 and ZL1 lay them: the
 * cylinder's seam at +x, the cone along x, its seam ruling under (or over)
 * its axis. The two seam rulings meet on the curve where the cone leaves
 * the cylinder, so between two of the chart's samples the curve crosses
 * both closed bands' seams at one point. The chart puts a seam span for
 * each surface there (`surfaceIntersectionAlong`); before, it refused
 * (`imprint:surface-kind-unsupported`), in the cone-minus-cylinder order
 * only, where the curve's samples straddle the point.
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
import { loadExactBooleanEngine } from './MeshBoolean';
import { withOperandWeld } from './BooleanScale';
import { computeMassProperties } from '../half-edge/MassProperties';
import { loadFaceArea } from '../half-edge/FaceAreaCore';

beforeAll(async () => {
    await Promise.all([loadExactBooleanEngine(), loadDevelopedArcEvaluator(), loadCurveIntersectionSolver(), loadFaceIntersectionSolver(), loadHostPatchImpl(), loadFaceArea()]);
}, 120_000);

const T = 120_000;

/** The cylinder of every case: radius 4, height 8, on z, its seam at +x. */
const cylinder = () => buildMonogonSolid({ center: new Vector3(0, 0, 0), radius: 4, height: 8, seamAxis: new Vector3(1, 0, 0) }).mesh;

/**
 * `∫ (area of the cone's section outside the cylinder) dx` for ZK5's cone
 * (radius 2 at x = −5 to 1 at x = 5, axis at z = 4), which stays inside
 * the cylinder's height: a whole disk past |x| = 4, else the disk's two
 * segments past |y| = √(16 − x²). By Simpson's rule, with x = 4 sin θ
 * between ±4 (where the chord's half-width has an infinite slope).
 */
function zk5ConeOutside(): number {
    const radius = (x: number) => 2 - (x + 5) / 10;
    const segment = (r: number, w: number) => (w >= r ? 0 : r * r * Math.acos(w / r) - w * Math.sqrt(r * r - w * w));
    const simpson = (g: (x: number) => number, a: number, b: number, n: number) => {
        const h = (b - a) / n;
        let s = 0;
        for (let i = 0; i <= n; i++) s += g(a + i * h) * (i === 0 || i === n ? 1 : i % 2 ? 4 : 2);
        return s * h / 3;
    };
    const disk = (x: number) => Math.PI * radius(x) ** 2;
    const inside = (t: number) => { const x = 4 * Math.sin(t); return 2 * segment(radius(x), 4 * Math.cos(t)) * 4 * Math.cos(t); };
    return simpson(disk, -5, -4, 2000) + simpson(disk, 4, 5, 2000) + simpson(inside, -Math.PI / 2, Math.PI / 2, 20000);
}

describe('exact Boolean: a cone crossing a cylinder, both seams through one point of the curve', () => {
    // [case, base center, axis, base radius, height, top / base radius, seam, cone minus cylinder volume]
    // ZK7 and ZL1 reach past the cylinder's caps: their volumes are OpenCASCADE's measure of its own result.
    const cases = [
        ['ZK5', new Vector3(-5, 0, 4), new Vector3(1, 0, 0), 2, 10, 0.5, new Vector3(0, 0, -1), zk5ConeOutside()],
        ['ZK7', new Vector3(-5, 0, 4), new Vector3(1, 0, 0), 6, 10, 1 / 6, new Vector3(0, 0, -1), 193.8239570409396],
        ['ZL1', new Vector3(5, 0, 4), new Vector3(-1, 0, 0), 1, 8, 6, new Vector3(0, 0, 1), 86.23887971409303],
    ] as const;
    for (const [name, center, axis, radius, height, scale, seamAxis, want] of cases) {
        it(`${name}: the cone less the cylinder is exact`, () => {
            const cone = buildMonogonSolid({ center, axis, radius, height, scale, seamAxis }).mesh;
            const cyl = cylinder();
            const res = withOperandWeld([cone, cyl], () => exactBoolean(cone, cyl, 'difference'));
            if (res.kind !== 'exact') throw new Error(`refused at ${res.stage}: ${res.reason} — ${res.message}`);
            expect(validateMesh(res.mesh, '+1', { expectClosed: true })).toEqual([]);
            const volume = computeMassProperties(res.mesh).volume;
            if (volume === null) throw new Error('the result has no volume');
            expect(Math.abs(volume - want) / want).toBeLessThan(1e-6);
        }, T);
    }
});
