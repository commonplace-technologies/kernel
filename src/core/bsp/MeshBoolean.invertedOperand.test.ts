/**
 * Clean refusals (decision): a Boolean on a solid turned inside out (its
 * faces facing in, so its signed volume is negative) is refused as an
 * inverted operand, with a reason that says so, by either engine. It used
 * to come back as a `numerical-failure` from the BSP engine and as
 * `input:not-closed` from the exact one.
 */
import { beforeAll, describe, expect, it } from 'vitest';
import { Vector3 } from '../math/linear';
import { HalfEdgeMesh } from '../half-edge/HalfEdgeMesh';
import { addCuboidShell } from '../half-edge/CuboidBuilder';
import { reverseFaceWindingByComponent } from '../half-edge/FaceWinding';
import { computeSignedVolume } from '../half-edge/MeshValidator';
import { loadExactBooleanEngine, meshDifference, meshIntersection, meshUnion } from './MeshBoolean';

beforeAll(async () => { await loadExactBooleanEngine(); }, 60_000);

function box(min: [number, number, number], max: [number, number, number]): HalfEdgeMesh {
    const m = new HalfEdgeMesh();
    addCuboidShell(m, { min: new Vector3(...min), max: new Vector3(...max) });
    return m;
}

function insideOut(m: HalfEdgeMesh): HalfEdgeMesh {
    reverseFaceWindingByComponent([...m.faces.values()]);
    return m;
}

describe('a Boolean on an inside-out solid is refused as an inverted operand', () => {
    for (const exactFirst of [false, true]) {
        it(`${exactFirst ? 'exact engine first' : 'BSP engine'}: either operand, every operation`, () => {
            const host = () => box([0, 0, 0], [4, 4, 4]);
            const cutter = () => box([1, 1, 1], [3, 3, 6]);
            expect(computeSignedVolume(insideOut(host()))).toBeLessThan(0);
            for (const op of [meshUnion, meshDifference, meshIntersection]) {
                for (const [a, b] of [[insideOut(host()), cutter()], [host(), insideOut(cutter())]]) {
                    const r = op(a, b, { exactFirst });
                    expect(r.ok).toBe(false);
                    if (r.ok) continue;
                    expect(r.reason).toBe('inverted-operand');
                    expect(r.detail).toMatch(/inside out/);
                }
            }
            // The same operands the right way out still cut.
            const r = meshDifference(host(), cutter(), { exactFirst });
            expect(r.ok).toBe(true);
        }, 60_000);
    }
});
