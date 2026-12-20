/**
 * ADR-098 P4 — the stretch route: one piece, flattened as rigidly as
 * possible, with an honest strain map.
 *
 * The strain the solver reports is re-checked here from the 3D triangles:
 * every flat edge against its 3D length. `σ₂ ≤ |flat|/|3D| ≤ σ₁` holds for
 * any edge of an affine map, so the independent edge strain can never
 * exceed the reported `max(σ₁ − 1, 1 − σ₂)`.
 */
import { describe, expect, it } from 'vitest';
import { Matrix4, Vector2, Vector3 } from '../math/linear';
import { HalfEdgeMesh, type Face } from '../half-edge/HalfEdgeMesh';
import { conjugateGradient, flattenArap, toCsr, type ArapResult } from './Arap';
import { stretchFlatten } from './StripSplit';
import { flatPieceOfFace, layoutFlatSheet, unwrapNet } from './FlatPattern';

const FRAMES: [string, Matrix4][] = [
    ['XY plane', new Matrix4()],
    ['tilted, off-origin, building scale', new Matrix4()
        .makeRotationAxis(new Vector3(1, 2, 3).normalize(), 0.9)
        .scale(new Vector3(10, 10, 10))
        .setPosition(250, -130, 12)],
];

/** A `(n+1) × (n+1)` grid over `S`, two counter-clockwise triangles a cell. */
function grid(S: (a: number, b: number) => Vector3, n: number) {
    const positions: Vector3[] = [];
    const chart: Vector2[] = [];
    for (let j = 0; j <= n; j++) for (let i = 0; i <= n; i++) {
        positions.push(S(i / n, j / n));
        chart.push(new Vector2(i / n, j / n));
    }
    const idx = (i: number, j: number) => j * (n + 1) + i;
    const triangles: Array<[number, number, number]> = [];
    for (let j = 0; j < n; j++) for (let i = 0; i < n; i++) {
        triangles.push([idx(i, j), idx(i + 1, j), idx(i + 1, j + 1)]);
        triangles.push([idx(i, j), idx(i + 1, j + 1), idx(i, j + 1)]);
    }
    return { positions, triangles, chart };
}

/** Worst relative edge-length mismatch, flat against 3D, over every triangle edge. */
function edgeStrain(positions: Vector3[], triangles: Array<[number, number, number]>, r: ArapResult): number {
    let worst = 0;
    for (const t of triangles) for (let k = 0; k < 3; k++) {
        const a = t[k], b = t[(k + 1) % 3];
        const d3 = positions[a].distanceTo(positions[b]);
        worst = Math.max(worst, Math.abs(r.flat[a].distanceTo(r.flat[b]) - d3) / d3);
    }
    return worst;
}

describe('ADR-098 P4 — conjugate gradient', () => {
    it('solves a symmetric positive definite system to the tolerance', () => {
        // Tridiagonal: 2 + shift on the diagonal, −1 off it.
        const n = 50;
        const rows = Array.from({ length: n }, (_, i) => {
            const m = new Map<number, number>([[i, 2.5]]);
            if (i > 0) m.set(i - 1, -1);
            if (i < n - 1) m.set(i + 1, -1);
            return m;
        });
        const A = toCsr(rows);
        const truth = Float64Array.from({ length: n }, (_, i) => Math.sin(i));
        const b = new Float64Array(n);
        for (let i = 0; i < n; i++) for (const [j, w] of rows[i]) b[i] += w * truth[j];
        const x = new Float64Array(n);
        const its = conjugateGradient(A, b, x, 500, 1e-12);
        expect(its).toBeLessThan(500);
        for (let i = 0; i < n; i++) expect(x[i]).toBeCloseTo(truth[i], 9);
    });
});

describe.each(FRAMES)('ADR-098 P4 — ARAP, %s', (_n, M) => {
    it('a flat sheet from a scrambled seed comes back an isometry', () => {
        const { positions, triangles, chart } = grid((a, b) => new Vector3(4 * a, 3 * b, 0).applyMatrix4(M), 8);
        // Shear and squash the seed: ARAP must undo it.
        const seed = chart.map((c) => new Vector2(c.x + 0.3 * c.y, 0.5 * c.y));
        const r = flattenArap({ positions, triangles, seed });
        expect(r.orientationPreserved).toBe(true);
        expect(r.maxStrain).toBeLessThan(1e-6);
        expect(edgeStrain(positions, triangles, r)).toBeLessThan(1e-6);
    });

    it('a developable patch (a cylinder band) flattens with no strain', () => {
        const R = 3;
        const { positions, triangles, chart } = grid(
            (a, b) => new Vector3(R * Math.cos(2 * a), R * Math.sin(2 * a), 4 * b).applyMatrix4(M), 10);
        const r = flattenArap({ positions, triangles, seed: chart });
        expect(r.maxStrain).toBeLessThan(1e-6);
    });

    it.each([0.5, 1.5, 3])('a hypar lifted %s: less strain than its seed, no flips, reported honestly', (h) => {
        const L = 4;
        const { positions, triangles, chart } = grid(
            (a, b) => new Vector3(L * a, L * b, h * a * b).applyMatrix4(M), 12);
        const seed = chart.map((c) => c.clone().multiplyScalar(L * M.getMaxScaleOnAxis()));
        const before = flattenArap({ positions, triangles, seed, iterations: 0 });
        const after = flattenArap({ positions, triangles, seed });
        expect(after.orientationPreserved).toBe(true);
        expect(after.maxStrain).toBeLessThan(before.maxStrain);
        expect(after.maxStrain).toBeGreaterThan(0);
        // The independent measure never exceeds the reported one.
        expect(edgeStrain(positions, triangles, after)).toBeLessThanOrEqual(after.maxStrain + 1e-12);
    });

    it('strain is the same at every scale and placement (relative)', () => {
        const run = (N: Matrix4) => {
            const { positions, triangles, chart } = grid((a, b) => new Vector3(4 * a, 4 * b, a * b).applyMatrix4(N), 8);
            return flattenArap({ positions, triangles, seed: chart.map((c) => c.clone().multiplyScalar(4 * N.getMaxScaleOnAxis())) }).maxStrain;
        };
        expect(run(M)).toBeCloseTo(run(new Matrix4()), 4);
    });
});

/** A hyperbolic paraboloid: a quad with one corner lifted by `h`. */
function hypar(M: Matrix4, L: number, h: number): { mesh: HalfEdgeMesh; face: Face } {
    const mesh = new HalfEdgeMesh();
    const pts = [new Vector3(0, 0, 0), new Vector3(L, 0, 0), new Vector3(L, L, h), new Vector3(0, L, 0)].map((p) => p.applyMatrix4(M));
    const vs = pts.map((p) => mesh.addVertex(p));
    for (let i = 0; i < 4; i++) mesh.makeFaceEdge(vs[i], vs[(i + 1) % 4]);
    return { mesh, face: [...mesh.faces.values()].at(-1)! };
}

describe.each(FRAMES)('ADR-098 P4 — the stretch route in the flat pattern, %s', (_n, M) => {
    it('stretchFlatten lays a hypar out as one piece with a strain map', () => {
        const { face } = hypar(M, 4, 1);
        const st = stretchFlatten(face)!;
        expect(st.orientationPreserved).toBe(true);
        expect(st.loops).toHaveLength(1);
        expect(st.triangles.length).toBe(st.triangleStrain.length);
        expect(st.maxStretch).toBeGreaterThanOrEqual(0);
        expect(st.maxCompression).toBeGreaterThanOrEqual(0);
        expect(Math.max(st.maxStretch, st.maxCompression)).toBeCloseTo(st.strain.relative, 12);
        // All four corners anchor, so the piece can hinge into a net.
        expect(st.anchors.size).toBe(4);
    });

    it('the stretch route gives one approximate piece with no folds; rigid still splits', () => {
        const { mesh, face } = hypar(M, 4, 1);
        const p = flatPieceOfFace(mesh, face, { route: 'stretch' });
        if (typeof p === 'string') throw new Error(p);
        expect(p.exact).toBe(false);
        expect(p.strips).toBeUndefined();
        expect(p.folds).toBeUndefined();
        expect(p.strainMap!.triangles.length).toBeGreaterThan(0);
        const rigid = flatPieceOfFace(mesh, face);
        if (typeof rigid === 'string') throw new Error(rigid);
        expect(rigid.strips).toBeGreaterThan(1);
        expect(rigid.strainMap).toBeUndefined();
    });

    it('the sheet draws the strain map, in ink', () => {
        const { mesh, face } = hypar(M, 4, 1);
        const net = unwrapNet(mesh, [face], true, { route: 'stretch' });
        const svg = layoutFlatSheet(net.islands).svg;
        expect(svg).toMatch(/data-strain="/);
        expect(svg).not.toMatch(/fill="#/);
    });
});

describe('ADR-098 P4 — the stretch route leaves every other face alone', () => {
    it('a flat quad is still planar and exact', () => {
        const { mesh, face } = hypar(new Matrix4(), 4, 0);
        const p = flatPieceOfFace(mesh, face, { route: 'stretch' });
        if (typeof p === 'string') throw new Error(p);
        expect(p.kind).toBe('planar');
        expect(p.strainMap).toBeUndefined();
    });
});
