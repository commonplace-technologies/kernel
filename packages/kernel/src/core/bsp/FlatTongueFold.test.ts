/**
 * A tongue of a face with no width, its outline running out along a line and
 * back along it (ABC 00067462), crossed by the other solid is not cut, and
 * the exact engine refuses (`classify:seams-do-not-divide`). Folded into one
 * edge (`FlatTongueFold.ts`), the cut is made exactly.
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
import { foldFlatTongues } from './FlatTongueFold';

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

/**
 * A 2 x 1 x 1 block, its front in three faces: a lower and an upper left one,
 * and a right one with a tongue `w` wide between those two, from x = 1 back to
 * x = 0.4. The tongue's lower side ends at `x1`; its upper side is a straight
 * cubic, as in the imported part (two lines there are read as an outline that
 * runs back on itself).
 */
function blockWithTongue(x1: number, k: number, w = 0): HalfEdgeMesh {
    const unit: P[] = [
        [0, 0, 0], [1, 0, 0], [2, 0, 0], [2, 0, 1], [1, 0, 1], [0, 0, 1], [0, 1, 0], [2, 1, 0], [2, 1, 1], [0, 1, 1],
        [0, 0, 0.5], [0.4, 0, 0.5], [1, 0, 0.5], [x1, 0, 0.5 - w],
    ];
    const m = meshOf(unit.map((p) => p.map((x) => x * k) as P), [
        [0, 1, 13, 11, 10], [10, 11, 12, 4, 5], [1, 2, 3, 4, 12, 11, 13],
        [0, 10, 5, 9, 6], [2, 7, 8, 3], [0, 6, 7, 2, 1], [5, 4, 3, 8, 9], [6, 9, 8, 7],
    ]);
    const upper = m.halfEdges.get('t_h2_4')!, tip = upper.vertex.position, end = upper.twin!.vertex.position;
    const controls = [0, 1 / 3, 2 / 3, 1].map((t) => end.clone().lerp(tip, t)) as [Vector3, Vector3, Vector3, Vector3];
    for (const h of [upper, upper.twin!]) h.curve = { type: 'rational-bezier-cubic', controls, weights: [1, 1, 1, 1] };
    return m;
}

const box = (lo: P, hi: P, k: number): HalfEdgeMesh => {
    const m = new HalfEdgeMesh();
    addCuboidShell(m, { min: new Vector3(...lo).multiplyScalar(k), max: new Vector3(...hi).multiplyScalar(k) });
    return m;
};

describe('a tongue with no width is folded into one edge', () => {
    for (const k of [1, 1e-2]) for (const [name, x1] of [['ends beside its other side', 1], ['ends along its other side', 0.8]] as const) {
        it(`scale ${k}, its side ${name}`, () => {
            const block = blockWithTongue(x1, k), cutter = box([0.6, -0.5, 0.25], [3, 0.5, 0.75], k);
            expect(validateMesh(block, '+1', { expectClosed: true })).toEqual([]);
            const direct = withOperandWeld([block, cutter], () => exactBoolean(block, cutter, 'difference'));
            expect(direct.kind === 'refused' && `${direct.stage}:${direct.reason}`).toBe('classify:seams-do-not-divide');
            const r = meshDifference(block, cutter, { exactFirst: true });
            if (!r.ok) throw new Error('refused');
            expect(r.engine?.used).toBe('exact');
            expect(validateMesh(r.mesh, '+1', { expectClosed: true })).toEqual([]);
            expect(computeMassProperties(r.mesh)!.volume / k ** 3).toBeCloseTo(2 - 1.4 * 0.5 * 0.5, 9);
            expect(block.faces.size).toBe(8);
        });
    }

    it('one that has a width, or is clear of the other solid, stays', () => {
        const all = new Box3(new Vector3(-9, -9, -9), new Vector3(9, 9, 9));
        expect(foldFlatTongues(blockWithTongue(0.8, 1, 1e-3), all, toleranceContext.linear)).toBeNull();
        expect(foldFlatTongues(blockWithTongue(0.8, 1), new Box3(new Vector3(5, 5, 5), new Vector3(6, 6, 6)), toleranceContext.linear)).toBeNull();
        const folded = foldFlatTongues(blockWithTongue(0.8, 1), all, toleranceContext.linear)!;
        expect(validateMesh(folded, '+1', { expectClosed: true })).toEqual([]);
        expect(folded.vertices.size).toBe(14);
        expect(computeMassProperties(folded)!.volume).toBeCloseTo(2, 12);
    });
});
