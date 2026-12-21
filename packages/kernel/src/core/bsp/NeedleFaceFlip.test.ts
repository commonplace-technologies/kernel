/**
 * A needle triangle (its apex on its long side, closer than the linear
 * tolerance: a T-junction an STL closed with a sliver, Thingi10K 103283)
 * crossed by the other solid is not cut, and the exact engine refuses
 * (`classify:seams-do-not-divide`). Flipped out against the triangle
 * across its long side (`NeedleFaceFlip.ts`), the cut is made exactly.
 * A fan of needles is flipped out one needle at a time.
 */
import { beforeAll, describe, expect, it } from 'vitest';
import { Box3, Vector3 } from '../math/linear';
import { HalfEdgeMesh } from '../half-edge/HalfEdgeMesh';
import { addCuboidShell } from '../half-edge/CuboidBuilder';
import { validateMesh } from '../half-edge/MeshValidator';
import { computeMassProperties } from '../half-edge/MassProperties';
import { loadKernel } from '../kernelLoad';
import { toleranceContext } from '../ToleranceContext';
import { withOperandWeld } from './BooleanScale';
import { exactBoolean } from './ExactBoolean';
import { loadExactBooleanEngine, meshDifference } from './MeshBoolean';
import { flipNeedleTriangles } from './NeedleFaceFlip';

beforeAll(async () => {
    await loadKernel();
    await loadExactBooleanEngine();
});

type P = [number, number, number];

/** A closed mesh of flat faces from corner positions and loops (each wound outward). */
function meshOf(points: readonly P[], loops: readonly number[][]): HalfEdgeMesh {
    const id = (s: string) => `t_${s}`;
    const halfEdges: object[] = [], faces: object[] = [];
    const byEnds = new Map<string, string>();
    const outOf = new Map<number, string>();
    loops.forEach((loop, f) => loop.forEach((v, i) => byEnds.set(`${v},${loop[(i + 1) % loop.length]}`, id(`h${f}_${i}`))));
    loops.forEach((loop, f) => {
        const n = loop.length;
        faces.push({ id: id(`f${f}`), outerLoop: id(`h${f}_0`), innerLoops: [] });
        loop.forEach((v, i) => {
            const w = loop[(i + 1) % n];
            if (!outOf.has(v)) outOf.set(v, id(`h${f}_${i}`));
            halfEdges.push({
                id: id(`h${f}_${i}`), vertex: id(`v${w}`), twin: byEnds.get(`${w},${v}`),
                next: id(`h${f}_${(i + 1) % n}`), prev: id(`h${f}_${(i + n - 1) % n}`), face: id(`f${f}`),
            });
        });
    });
    const vertices = points.map((p, i) => ({ id: id(`v${i}`), position: p, halfEdge: outOf.get(i) }));
    const m = new HalfEdgeMesh();
    m.fromJSON({ vertices, halfEdges, faces } as never);
    for (const f of m.faces.values()) f.surface = { kind: 'planar' };
    return m;
}

/** The cube's side: 50, as the Thingi10K part, so that the operands' weld (about 1e-4) is wider than the needle. */
const S = 50;

/**
 * A cube whose top is four triangles: a needle `w` wide along the
 * diagonal from corner (0,0) to (1,1), its apex on the (1,0) side, closing the
 * T-junction of the two triangles below it against the one above.
 */
function cubeWithNeedle(w: number): HalfEdgeMesh {
    const e = w / Math.SQRT2 / S;
    const unit: P[] = [[0, 0, 0], [1, 0, 0], [1, 1, 0], [0, 1, 0], [0, 0, 1], [1, 0, 1], [1, 1, 1], [0, 1, 1], [0.5 + e, 0.5 - e, 1]];
    const points = unit.map((p) => p.map((x) => x * S) as P);
    return meshOf(points, [
        [0, 3, 2, 1], [0, 1, 5, 4], [1, 2, 6, 5], [2, 3, 7, 6], [3, 0, 4, 7],
        [4, 5, 8], [5, 6, 8], [4, 8, 6], [4, 6, 7],
    ]);
}

/**
 * A cube whose top holds a fan of three needles `w` wide round corner
 * (1,1): rim points at a quarter, half and three quarters of the diagonal
 * from (0,0), each `w` off it toward (1,0), every needle's long side
 * running to (1,1) along the next one's (an STL's slit closed by a fan,
 * Thingi10K 1505036). Only the outermost needle has a wide triangle
 * across its long side; the next one has one once that is flipped.
 */
function cubeWithNeedleFan(w: number): HalfEdgeMesh {
    const e = w / Math.SQRT2 / S;
    const rim = (t: number): P => [t + e, t - e, 1];
    const unit: P[] = [[0, 0, 0], [1, 0, 0], [1, 1, 0], [0, 1, 0], [0, 0, 1], [1, 0, 1], [1, 1, 1], [0, 1, 1], rim(0.25), rim(0.5), rim(0.75)];
    const points = unit.map((p) => p.map((x) => x * S) as P);
    return meshOf(points, [
        [0, 3, 2, 1], [0, 1, 5, 4], [1, 2, 6, 5], [2, 3, 7, 6], [3, 0, 4, 7],
        [4, 8, 6], [8, 9, 6], [9, 10, 6],
        [4, 5, 8], [8, 5, 9], [9, 5, 10], [10, 5, 6],
        [4, 6, 7],
    ]);
}

function box(min: P, max: P): HalfEdgeMesh {
    const m = new HalfEdgeMesh();
    addCuboidShell(m, { min: new Vector3(...min).multiplyScalar(S), max: new Vector3(...max).multiplyScalar(S) });
    return m;
}

const cutterBox = () => new Box3(new Vector3(0.3, -0.5, 0.5).multiplyScalar(S), new Vector3(0.7, 1.5, 1.5).multiplyScalar(S));

describe('a needle triangle narrower than the tolerance', () => {
    const cutter = () => box([0.3, -0.5, 0.5], [0.7, 1.5, 1.5]);

    it('is a valid solid, refused by the exact engine as it stands', () => {
        const a = cubeWithNeedle(1e-5), b = cutter();
        expect(validateMesh(a, '+1', { expectClosed: true })).toEqual([]);
        const r = withOperandWeld([a, b], () => exactBoolean(a, b, 'difference'));
        expect(r.kind === 'refused' && `${r.stage}:${r.reason}`).toBe('classify:seams-do-not-divide');
    });

    it('is flipped out against the triangle across its long side, no point moved', () => {
        const a = cubeWithNeedle(1e-5);
        const flipped = withOperandWeld([a, cutter()], () => flipNeedleTriangles(a, cutterBox(), toleranceContext.linear));
        expect(flipped).not.toBeNull();
        if (!flipped) return;
        expect(flipped.faces.size).toBe(a.faces.size);
        expect([...flipped.vertices.values()].map((v) => v.position.toArray())).toEqual([...a.vertices.values()].map((v) => v.position.toArray()));
        expect(validateMesh(flipped, '+1', { expectClosed: true })).toEqual([]);
    });

    it('is cut exactly once flipped, the cut-away volume taken', () => {
        const r = meshDifference(cubeWithNeedle(1e-5), cutter(), { exactFirst: true });
        expect(r.ok).toBe(true);
        if (!r.ok) return;
        expect(r.engine?.used).toBe('exact');
        expect(validateMesh(r.mesh, '+1', { expectClosed: true })).toEqual([]);
        expect(computeMassProperties(r.mesh).volume).toBeCloseTo((1 - 0.4 * 0.5) * S ** 3, 3);
    });

    it('leaves a triangle wider than the tolerance as it is', () => {
        const a = cubeWithNeedle(0.5);
        expect(withOperandWeld([a, cutter()], () => flipNeedleTriangles(a, cutterBox(), toleranceContext.linear))).toBeNull();
    });
});

describe('a fan of needles round one corner', () => {
    const cutter = () => box([0.3, -0.5, 0.5], [0.7, 1.5, 1.5]);

    it('is a valid solid, refused by the exact engine as it stands', () => {
        const a = cubeWithNeedleFan(1e-5), b = cutter();
        expect(validateMesh(a, '+1', { expectClosed: true })).toEqual([]);
        const r = withOperandWeld([a, b], () => exactBoolean(a, b, 'difference'));
        expect(r.kind === 'refused' && `${r.stage}:${r.reason}`).toBe('classify:seams-do-not-divide');
    });

    it('is flipped out a needle at a time, from the outside in, no point moved', () => {
        const a = cubeWithNeedleFan(1e-5);
        const flipped = withOperandWeld([a, cutter()], () => flipNeedleTriangles(a, cutterBox(), toleranceContext.linear));
        expect(flipped).not.toBeNull();
        if (!flipped) return;
        expect(flipped.faces.size).toBe(a.faces.size);
        expect([...flipped.vertices.values()].map((v) => v.position.toArray())).toEqual([...a.vertices.values()].map((v) => v.position.toArray()));
        expect(validateMesh(flipped, '+1', { expectClosed: true })).toEqual([]);
        // No needle is left: flipping again finds none.
        expect(withOperandWeld([flipped, cutter()], () => flipNeedleTriangles(flipped, cutterBox(), toleranceContext.linear))).toBeNull();
    });

    it('is cut exactly once flipped, the cut-away volume taken', () => {
        const r = meshDifference(cubeWithNeedleFan(1e-5), cutter(), { exactFirst: true });
        expect(r.ok).toBe(true);
        if (!r.ok) return;
        expect(r.engine?.used).toBe('exact');
        expect(validateMesh(r.mesh, '+1', { expectClosed: true })).toEqual([]);
        expect(computeMassProperties(r.mesh).volume).toBeCloseTo((1 - 0.4 * 0.5) * S ** 3, 3);
    });
});
