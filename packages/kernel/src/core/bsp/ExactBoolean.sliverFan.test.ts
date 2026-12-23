/**
 * A cut across a fan of sliver triangles narrower than the imprint's band
 * (an STL soup's triangles meeting at an apex, Thingi10K 61201). The cut
 * crosses each sliver in a stretch shorter than the band; once every such
 * stretch was read as a point, the slivers stayed uncut and joined across
 * the other solid's boundary (`classify:seams-do-not-divide`), or a cut
 * point snapped onto a vertex on the sliver's other side (the cut across
 * it then a point). Each crossing is now kept and laid on both operands.
 */
import { beforeAll, describe, expect, it } from 'vitest';
import { HalfEdgeMesh } from '../half-edge/HalfEdgeMesh';
import { validateMesh } from '../half-edge/MeshValidator';
import { computeMassProperties } from '../half-edge/MassProperties';
import { loadKernel } from '../kernelLoad';
import { withOperandWeld } from './BooleanScale';
import { exactBoolean } from './ExactBoolean';
import { loadExactBooleanEngine } from './MeshBoolean';

beforeAll(async () => {
    await loadKernel();
    await loadExactBooleanEngine();
});

type P = [number, number, number];

/** A closed mesh of flat faces from corner positions and loops (each wound outward). */
function meshOf(points: readonly P[], loops: readonly number[][]): HalfEdgeMesh {
    const id = (s: string) => `s_${s}`;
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

const S = 50;

/**
 * A cube of side `S` whose top is a fan of triangles from its corner
 * (S, S): to rim points along its y = 0 side every 5, with three points
 * `gap` apart at x = 20 (two slivers), then along its x = 0 side.
 */
function cubeWithFan(gap: number): HalfEdgeMesh {
    const points: P[] = [[0, 0, 0], [S, 0, 0], [S, S, 0], [0, S, 0], [S, S, S]];
    const rim: number[] = [];
    const add = (p: P): void => { rim.push(points.length); points.push(p); };
    for (let x = S; x >= 0; x -= 5) {
        add([x, 0, S]);
        if (x === 20) { add([20 - gap, 0, S]); add([20 - 2 * gap, 0, S]); }
    }
    for (let y = 5; y < S; y += 5) add([0, y, S]);
    add([0, S, S]);
    const apex = 4, last = rim.length - 1;
    const loops: number[][] = [[0, 3, 2, 1]];
    for (let i = 0; i < last; i++) loops.push([apex, rim[i + 1], rim[i]]);
    // The sides, each running the rim the opposite way to the fan: y = 0, x = S, y = S, x = 0.
    loops.push([...rim.filter((k) => points[k][1] === 0), 0, 1]);
    loops.push([1, 2, apex, rim[0]]);
    loops.push([2, 3, rim[last], apex]);
    loops.push([...rim.filter((k) => points[k][0] === 0), 3, 0]);
    return meshOf(points, loops);
}

/** A box from `min` to `max`. */
function box(min: P, max: P): HalfEdgeMesh {
    const [a, b, c] = min, [d, e, f] = max;
    return meshOf(
        [[a, b, c], [d, b, c], [d, e, c], [a, e, c], [a, b, f], [d, b, f], [d, e, f], [a, e, f]],
        [[0, 3, 2, 1], [4, 5, 6, 7], [0, 1, 5, 4], [1, 2, 6, 5], [2, 3, 7, 6], [3, 0, 4, 7]],
    );
}

describe('exact subtract across a fan of slivers narrower than the band', () => {
    it.each([1e-4, 2e-4])('slivers %s wide at the rim: cut exactly', (gap) => {
        const a = cubeWithFan(gap);
        expect(validateMesh(a, '+1', { expectClosed: true })).toEqual([]);
        const b = box([S - 6, -10, S - 1], [S + 10, S + 10, S + 1]);
        const r = withOperandWeld([a, b], () => exactBoolean(a, b, 'difference'));
        expect(r.kind, JSON.stringify(r).slice(0, 300)).toBe('exact');
        if (r.kind !== 'exact') return;
        expect(validateMesh(r.mesh, '+1', { expectClosed: true })).toEqual([]);
        // The box takes x ∈ [44, 50], z ∈ [49, 50] across the whole cube; it crosses each sliver 1.7 × gap × 0.2 long.
        expect(computeMassProperties(r.mesh).volume).toBeCloseTo(S ** 3 - 6 * S, 6);
    });
});
