import { describe, expect, it } from 'vitest';
import { paperFit } from './paperFitApi';
import { unfold } from '../../kernel/src/core/kernelApi';
import { validateMesh } from '@commonplace-technologies/kernel/step-support';
import type { SurfaceFitPatch } from './surfaceFitApi';
import { meshOf } from '../../kernel/src/core/half-edge/ModelTable';
import type { HalfEdgeMesh } from '../../kernel/src/core/half-edge/HalfEdgeMesh';

type P = { x: number; y: number; z: number };

/** A grid sheet (u, v) ↦ point over [0, 1]², `nu × nv` quads, counterclockwise from the side `f` faces. */
function grid(f: (u: number, v: number) => P, nu: number, nv = nu): { points: P[]; triangles: [number, number, number][] } {
    const points: P[] = [], triangles: [number, number, number][] = [];
    for (let i = 0; i <= nu; i++) for (let j = 0; j <= nv; j++) points.push(f(i / nu, j / nv));
    const at = (i: number, j: number) => i * (nv + 1) + j;
    for (let i = 0; i < nu; i++) for (let j = 0; j < nv; j++) triangles.push([at(i, j), at(i + 1, j), at(i + 1, j + 1)], [at(i, j), at(i + 1, j + 1), at(i, j + 1)]);
    return { points, triangles };
}

/** A box's six sides as a triangle soup: no corner shared by index. */
function boxSoup(a: number, b: number, c: number): SurfaceFitPatch {
    const points: P[] = [], triangles: [number, number, number][] = [];
    const quad = (p: P[]) => { const k = points.length; points.push(...p); triangles.push([k, k + 1, k + 2], [k, k + 2, k + 3]); };
    const v = (x: number, y: number, z: number): P => ({ x: x * a, y: y * b, z: z * c });
    quad([v(0, 0, 0), v(0, 1, 0), v(1, 1, 0), v(1, 0, 0)]);
    quad([v(0, 0, 1), v(1, 0, 1), v(1, 1, 1), v(0, 1, 1)]);
    quad([v(0, 0, 0), v(1, 0, 0), v(1, 0, 1), v(0, 0, 1)]);
    quad([v(0, 1, 0), v(0, 1, 1), v(1, 1, 1), v(1, 1, 0)]);
    quad([v(0, 0, 0), v(0, 0, 1), v(0, 1, 1), v(0, 1, 0)]);
    quad([v(1, 0, 0), v(1, 1, 0), v(1, 1, 1), v(1, 0, 1)]);
    return { points, triangles };
}

function laysFlat(mesh: HalfEdgeMesh): void {
    expect(validateMesh(mesh)).toEqual([]);
    expect(unfold(mesh, undefined, { exactOnly: true }).refused).toEqual([]);
}

describe('paperFit', () => {
    it('fits half a cylinder as one cylinder face that unfolds exactly', () => {
        const half = grid((u, v) => ({ x: 1.5 * Math.cos(u * Math.PI), y: 1.5 * Math.sin(u * Math.PI), z: 2 * v }), 24, 6);
        const r = paperFit(half, { gap: 0.01 });
        if (!r.ok) throw new Error(r.error.message);
        expect(r.pieces).toHaveLength(1);
        const s = r.pieces[0].surface;
        expect(s.kind).toBe('cylinder');
        if (s.kind === 'cylinder') expect(s.radius).toBeCloseTo(1.5, 6);
        expect(r.pieces[0].asTriangles).toBeUndefined();
        expect(r.pieces[0].triangles).toHaveLength(half.triangles.length);
        expect(r.faceCount).toBe(1);
        expect(r.faceCount).toBe(1);
        expect(r.largestDistance).toBeLessThanOrEqual(0.01);
        laysFlat(meshOf(r.model));
    });

    it('welds a triangle soup box into six planes joined by glued seams', () => {
        const r = paperFit(boxSoup(2, 3, 1), { gap: 0.001 });
        if (!r.ok) throw new Error(r.error.message);
        expect(r.pieces.map((p) => p.surface.kind)).toEqual(Array(6).fill('plane'));
        expect(r.faceCount).toBe(6);
        // Measured at every point: the sheet is the box, so no more than the measure's margin.
        expect(r.largestDistance).toBeLessThanOrEqual(r.distances.margin);
        expect(r.distances.margin).toBeLessThanOrEqual(0.001 / 8);
        expect(r.leftOff).toBeUndefined();
        let glued = 0;
        for (const h of meshOf(r.model).halfEdges.values()) if (h.glued !== undefined) glued++;
        expect(glued).toBe(24);
        laysFlat(meshOf(r.model));
    });

    it('splits a bent sheet where the flat runs into the bend', () => {
        // Flat for x in [-2, 0], then a quarter turn of radius 1 about the line x = 0, y = 1.
        const bent = grid((u, v) => {
            const s = 3.5 * u - 2;
            if (s <= 0) return { x: s, y: 0, z: 2 * v };
            const t = s * (Math.PI / 2) / 1.5;
            return { x: Math.sin(t), y: 1 - Math.cos(t), z: 2 * v };
        }, 35, 4);
        const r = paperFit(bent, { gap: 0.005 });
        if (!r.ok) throw new Error(r.error.message);
        const kinds = r.pieces.map((p) => p.surface.kind).sort();
        expect(kinds).toEqual(['cylinder', 'plane']);
        const cyl = r.pieces.find((p) => p.surface.kind === 'cylinder')!.surface;
        if (cyl.kind === 'cylinder') expect(cyl.radius).toBeCloseTo(1, 3);
        // Every triangle of the input is in a piece.
        const all = new Set(r.pieces.flatMap((p) => p.triangles));
        expect(all.size).toBe(bent.triangles.length);
        expect(r.largestDistance).toBeLessThanOrEqual(0.005 + r.distances.margin);
        // The seam between the flat and the bend opens no wider than twice the gap.
        expect(r.distances.seam).toBeLessThanOrEqual(2 * 0.005 + r.distances.margin);
        laysFlat(meshOf(r.model));
    });

    it('leaves off a piece narrower than the gap, its neighbors\' sides beside it open', () => {
        // A 2 × 4 × 1 box with one edge cut by a chamfer 0.14 wide: the chamfer is a piece of its own (its edges are sharp),
        // narrower than the gap of 0.2, so it is left off; the box's sides stay one face each, and their sides
        // along the chamfer are open, not a hole that sends them to triangles.
        const c = 0.1, points: P[] = [], triangles: [number, number, number][] = [];
        const poly = (q: [number, number, number][]): void => {
            // Fan, turned counterclockwise seen from outside (the box is convex: away from its middle).
            const k = points.length, a = q[0], n = [0, 0, 0], mid = [1, 2, 0.5];
            for (let i = 1; i + 1 < q.length; i++) {
                const u = q[i].map((x, j) => x - a[j]), w = q[i + 1].map((x, j) => x - a[j]);
                n[0] += u[1] * w[2] - u[2] * w[1]; n[1] += u[2] * w[0] - u[0] * w[2]; n[2] += u[0] * w[1] - u[1] * w[0];
            }
            const out = n.reduce((t, x, j) => t + x * (a[j] - mid[j]), 0) > 0;
            for (const p of out ? q : [...q].reverse()) points.push({ x: p[0], y: p[1], z: p[2] });
            for (let i = 1; i + 1 < q.length; i++) triangles.push([k, k + i, k + i + 1]);
        };
        const end = (y: number): [number, number, number][] => [[0, y, 0], [2, y, 0], [2, y, 1 - c], [2 - c, y, 1], [0, y, 1]];
        poly(end(0)); poly(end(4));
        poly([[0, 0, 0], [2, 0, 0], [2, 4, 0], [0, 4, 0]]);
        poly([[0, 0, 1], [2 - c, 0, 1], [2 - c, 4, 1], [0, 4, 1]]);
        poly([[0, 0, 0], [0, 4, 0], [0, 4, 1], [0, 0, 1]]);
        poly([[2, 0, 0], [2, 4, 0], [2, 4, 1 - c], [2, 0, 1 - c]]);
        poly([[2, 0, 1 - c], [2, 4, 1 - c], [2 - c, 4, 1], [2 - c, 0, 1]]);
        const r = paperFit({ points, triangles }, { gap: 0.2, kinds: ['plane'] });
        if (!r.ok) throw new Error(r.error.message);
        expect(r.pieces.map((p) => p.surface.kind)).toEqual(Array(6).fill('plane'));
        expect(r.pieces.filter((p) => p.asTriangles)).toEqual([]);
        expect(r.faceCount).toBe(6);
        // The chamfer's two triangles (the last) are in no piece.
        expect(new Set(r.pieces.flatMap((p) => p.triangles))).toEqual(new Set(triangles.slice(0, -2).map((_, i) => i)));
        // `leftOff` lists them, and their share of the area.
        const areaOf = ([a, b, d]: [number, number, number]): number => {
            const [p, q, w] = [points[a], points[b], points[d]];
            const u = [q.x - p.x, q.y - p.y, q.z - p.z], v = [w.x - p.x, w.y - p.y, w.z - p.z];
            return Math.hypot(u[1] * v[2] - u[2] * v[1], u[2] * v[0] - u[0] * v[2], u[0] * v[1] - u[1] * v[0]) / 2;
        };
        const total = triangles.reduce((t, x) => t + areaOf(x), 0);
        expect(r.leftOff?.triangles).toEqual([triangles.length - 2, triangles.length - 1]);
        expect(r.leftOff?.area).toBeCloseTo((areaOf(triangles[triangles.length - 2]) + areaOf(triangles[triangles.length - 1])) / total, 9);
        // The chamfer, with its outline; leaving it off opens the closed box, and the box stays one sheet.
        expect(r.leftOff?.pieces).toHaveLength(1);
        const off = r.leftOff!.pieces[0];
        expect(off.triangles).toEqual([triangles.length - 2, triangles.length - 1]);
        expect(off.outline).toHaveLength(1);
        expect(off.outline[0]).toHaveLength(4);
        expect(off.opensHole).toBe(true);
        expect(r.leftOff?.splitsSheet).toBe(false);
        laysFlat(meshOf(r.model));
        // Kept, it is a piece of its own.
        const all = paperFit({ points, triangles }, { gap: 0.2, kinds: ['plane'], leaveOff: 'nothing' });
        if (!all.ok) throw new Error(all.error.message);
        expect(all.leftOff).toBeUndefined();
        expect(new Set(all.pieces.flatMap((p) => p.triangles)).size).toBe(triangles.length);
        expect(all.pieces).toHaveLength(7);
        laysFlat(meshOf(all.model));
    });

    it('says when leaving a narrow piece off splits the sheet', () => {
        // Two unit squares, one 0.5 above the other, joined by a ramp 0.1 wide at 45 degrees: the ramp is narrower
        // than the gap of 0.12, so it is left off and the sheet falls in two; kept, the sheet is one.
        const points: P[] = [], triangles: [number, number, number][] = [];
        const fan = (q: [number, number, number][]): void => {
            const k = points.length;
            for (const p of q) points.push({ x: p[0], y: p[1], z: p[2] });
            for (let i = 1; i + 1 < q.length; i++) triangles.push([k, k + i, k + i + 1]);
        };
        fan([[0, 0, 0], [1, 0, 0], [1, 1, 0], [0.55, 1, 0], [0.45, 1, 0], [0, 1, 0]]);
        fan([[0.45, 1, 0], [0.55, 1, 0], [0.55, 1.5, 0.5], [0.45, 1.5, 0.5]]);
        fan([[0, 2.5, 0.5], [0, 1.5, 0.5], [0.45, 1.5, 0.5], [0.55, 1.5, 0.5], [1, 1.5, 0.5], [1, 2.5, 0.5]]);
        const r = paperFit({ points, triangles }, { gap: 0.12, kinds: ['plane'] });
        if (!r.ok) throw new Error(r.error.message);
        expect(r.pieces).toHaveLength(2);
        expect(r.leftOff?.pieces).toHaveLength(1);
        expect(r.leftOff?.pieces[0].opensHole).toBe(false);
        expect(r.leftOff?.splitsSheet).toBe(true);
        const kept = paperFit({ points, triangles }, { gap: 0.12, kinds: ['plane'], leaveOff: 'nothing' });
        if (!kept.ok) throw new Error(kept.error.message);
        expect(kept.pieces).toHaveLength(3);
        expect(kept.leftOff).toBeUndefined();
    });

    it('measures between the mesh\'s corners, not only at them', () => {
        // A 24-sided prism whose corners lie on a cylinder of radius 100: the flat sides stand inside the cylinder
        // through the corners by up to 100 (1 − cos 7.5°) ≈ 0.856, so no cylinder is nearer than half that, 0.428,
        // to every point of the prism, however near it is at the corners.
        const n = 24, rows = 4, points: P[] = [], triangles: [number, number, number][] = [];
        for (let j = 0; j <= rows; j++) for (let i = 0; i < n; i++) {
            const a = (2 * Math.PI * i) / n;
            points.push({ x: 100 * Math.cos(a), y: 100 * Math.sin(a), z: (100 * j) / rows });
        }
        for (let j = 0; j < rows; j++) for (let i = 0; i < n; i++) {
            const a = j * n + i, b = j * n + ((i + 1) % n);
            triangles.push([a, b, b + n], [a, b + n, a + n]);
        }
        const r = paperFit({ points, triangles }, { gap: 0.6 });
        if (!r.ok) throw new Error(r.error.message);
        expect(r.pieces).toHaveLength(1);
        expect(r.pieces[0].surface.kind).toBe('cylinder');
        expect(r.pieces[0].asTriangles).toBeUndefined();
        expect(r.distances.fromMesh).toBeGreaterThanOrEqual(0.428 - r.distances.margin);
        expect(r.largestDistance).toBeLessThanOrEqual(0.6);
        expect(r.largestDistance).toBe(Math.max(r.distances.fromMesh, r.distances.fromSheet));
        // The rims: the sheet's open edges are circles, within the gap of the prism's polygons.
        expect(r.distances.outline).toBeLessThanOrEqual(0.6);
        laysFlat(meshOf(r.model));
        // With a gap under 0.428 no cylinder holds it: each side is its own plane.
        const flat = paperFit({ points, triangles }, { gap: 0.2 });
        if (!flat.ok) throw new Error(flat.error.message);
        expect(flat.pieces.every((p) => p.surface.kind === 'plane' || p.asTriangles)).toBe(true);
        expect(flat.largestDistance).toBeLessThanOrEqual(0.2);
    });

    it('builds a plane piece with a hole as one face with an inner loop', () => {
        // A flat sheet with a square boss standing up from its middle: the flat round the boss is one plane with a hole.
        const sheet = grid((u, v) => {
            const i = Math.round(6 * u), j = Math.round(6 * v), up = i >= 2 && i <= 4 && j >= 2 && j <= 4;
            return { x: 6 * u, y: 6 * v, z: up ? 1 : 0 };
        }, 6);
        const r = paperFit(sheet, { gap: 0.001 });
        if (!r.ok) throw new Error(r.error.message);
        expect(r.pieces.filter((p) => p.asTriangles)).toEqual([]);
        const holed = [...meshOf(r.model).faces.values()].filter((f) => f.innerLoops.length > 0);
        expect(holed).toHaveLength(1);
        expect(r.faceCount).toBe(r.pieces.length);
        laysFlat(meshOf(r.model));
    });

    it('builds a cylinder piece with a hole as one face with an inner loop', () => {
        // Half a cylinder with a bump pushed out of its middle: the cylinder round the bump has a hole.
        const half = grid((u, v) => {
            const i = Math.round(24 * u), j = Math.round(8 * v), out = i >= 10 && i <= 14 && j >= 3 && j <= 5;
            const r = out ? 1.8 : 1.5;
            return { x: r * Math.cos(u * Math.PI), y: r * Math.sin(u * Math.PI), z: 4 * v };
        }, 24, 8);
        // The gap is past the sag of a side of the grid's (an arc of a 24th of a turn): glued seams there hold.
        const r = paperFit(half, { gap: 0.02 });
        if (!r.ok) throw new Error(r.error.message);
        expect(r.pieces.filter((p) => p.asTriangles)).toEqual([]);
        const cyl = r.pieces.filter((p) => p.surface.kind === 'cylinder' && p.triangles.length > 100);
        expect(cyl).toHaveLength(1);
        expect([...meshOf(r.model).faces.values()].filter((f) => f.innerLoops.length > 0)).toHaveLength(1);
        laysFlat(meshOf(r.model));
    });

    it('builds a cone tip slit up to its apex as one face that unfolds exactly', () => {
        // A cone's tip, its apex a corner of the mesh: the piece is slit along a ruling out to that corner, and the
        // face is slit there (no slit of its own beside it).
        const n = 24, rings = 6, points: P[] = [{ x: 0, y: 0, z: 0 }], triangles: [number, number, number][] = [];
        for (let r = 1; r <= rings; r++) for (let i = 0; i < n; i++) {
            const a = (2 * Math.PI * i) / n, g = r / rings;
            points.push({ x: 0.5 * g * Math.cos(a), y: 0.5 * g * Math.sin(a), z: g });
        }
        const at = (r: number, i: number): number => (r === 0 ? 0 : 1 + (r - 1) * n + (i % n));
        for (let i = 0; i < n; i++) triangles.push([0, at(1, i), at(1, i + 1)]);
        for (let r = 1; r < rings; r++) for (let i = 0; i < n; i++) triangles.push([at(r, i), at(r + 1, i), at(r + 1, i + 1)], [at(r, i), at(r + 1, i + 1), at(r, i + 1)]);
        const r = paperFit({ points, triangles }, { gap: 0.02 });
        if (!r.ok) throw new Error(r.error.message);
        expect(r.pieces).toHaveLength(1);
        expect(r.pieces[0].surface.kind).toBe('cone');
        expect(r.pieces[0].asTriangles).toBeUndefined();
        expect(r.faceCount).toBe(1);
        laysFlat(meshOf(r.model));
    });

    it('draws a wide cone piece\'s outline on the mesh, not across a stretch it thinned', () => {
        // A square on a cone of half angle 80° (nearly flat), its near side 0.5 from the apex: that side turns
        // about 127° round the axis. A face's side is a line in (angle, place along the generator), which there
        // bows well off the chord between its ends, so thinning the outline must read the side as drawn.
        const c = 1 / Math.tan((80 * Math.PI) / 180), gap = 0.02;
        const m = grid((u, v) => { const x = 0.5 + 2 * u, y = -1 + 2 * v; return { x, y, z: c * Math.hypot(x, y) }; }, 12);
        const r = paperFit(m, { gap });
        if (!r.ok) throw new Error(r.error.message);
        expect(r.pieces.map((p) => p.surface.kind)).toEqual(['cone']);
        expect(r.pieces[0].asTriangles).toBeUndefined();
        // Before, the thinned near side stood 3.5 gaps off the mesh's outline.
        expect(r.distances.outline).toBeLessThanOrEqual(gap);
        expect(r.distances.fromMesh).toBeLessThanOrEqual(gap);
        // The measure settles on this smooth curved piece: before, it stopped at a bound of about 3 gaps.
        expect(r.distances.fromSheet).toBeLessThanOrEqual(gap);
        expect(r.distances.margin).toBeLessThanOrEqual(gap / 8);
        laysFlat(meshOf(r.model));
    }, 60_000);

    it('holds to the kinds it is given', () => {
        const half = grid((u, v) => ({ x: Math.cos(u * Math.PI), y: Math.sin(u * Math.PI), z: v }), 24, 4);
        const r = paperFit(half, { gap: 0.02, kinds: ['plane'] });
        if (!r.ok) throw new Error(r.error.message);
        expect(r.pieces.length).toBeGreaterThan(1);
        expect(r.pieces.every((p) => p.surface.kind === 'plane')).toBe(true);
        expect(r.largestDistance).toBeLessThanOrEqual(0.02);
        laysFlat(meshOf(r.model));
    });

    it('holds to the kinds it is given where a piece is flat', () => {
        // Without 'plane', a flat side is a cylinder or cone bent too little to stand off it, not a plane.
        for (const kinds of [['cylinder'], ['cone'], ['cylinder', 'cone']] as const) {
            const r = paperFit(boxSoup(1, 1, 1), { gap: 0.001, kinds });
            if (!r.ok) throw new Error(r.error.message);
            expect(r.pieces).toHaveLength(6);
            for (const p of r.pieces) {
                expect(kinds).toContain(p.surface.kind);
                expect(p.asTriangles).toBeUndefined();
            }
            expect(r.largestDistance).toBeLessThanOrEqual(0.001);
            laysFlat(meshOf(r.model));
        }
        // A prism's flat sides, cones only.
        const n = 48, rows = 4, points: P[] = [], triangles: [number, number, number][] = [];
        for (let j = 0; j <= rows; j++) for (let i = 0; i < n; i++) points.push({ x: 10 * Math.cos((2 * Math.PI * i) / n), y: 10 * Math.sin((2 * Math.PI * i) / n), z: j / rows });
        const at = (j: number, i: number): number => j * n + (i % n);
        for (let j = 0; j < rows; j++) for (let i = 0; i < n; i++) triangles.push([at(j, i), at(j, i + 1), at(j + 1, i + 1)], [at(j, i), at(j + 1, i + 1), at(j + 1, i)]);
        const r = paperFit({ points, triangles }, { gap: 0.05, kinds: ['cone'] });
        if (!r.ok) throw new Error(r.error.message);
        expect(r.pieces.every((p) => p.surface.kind === 'cone')).toBe(true);
        expect(r.largestDistance).toBeLessThanOrEqual(0.05);
    }, 60_000);

    it('refuses a mesh it cannot read, and a gap that is not positive', () => {
        const none = paperFit({ points: [], triangles: [] }, { gap: 0.1 });
        expect(!none.ok && none.error.code).toBe('invalid-mesh');
        // Three triangles on one edge.
        const fin = paperFit({
            points: [{ x: 0, y: 0, z: 0 }, { x: 1, y: 0, z: 0 }, { x: 0, y: 1, z: 0 }, { x: 0, y: -1, z: 0 }, { x: 0, y: 0, z: 1 }],
            triangles: [[0, 1, 2], [1, 0, 3], [0, 1, 4]],
        }, { gap: 0.1 });
        expect(!fin.ok && fin.error.code).toBe('invalid-mesh');
        const half = grid((u, v) => ({ x: u, y: v, z: 0 }), 2);
        const cost = paperFit(half, { gap: 0.1, seamCost: [1, 1] });
        expect(!cost.ok && cost.error.code).toBe('invalid-mesh');
        const outside = paperFit({ points: half.points, triangles: [[0, 1, 99]] }, { gap: 0.1 });
        expect(!outside.ok && outside.error.code).toBe('invalid-mesh');
        expect(() => paperFit(half, { gap: 0 })).toThrow(RangeError);
        expect(() => paperFit(half, { gap: 0.1, leaveOff: 'some' as 'nothing' })).toThrow(RangeError);
    });

    it('fails a mesh whose every piece is narrower than the gap', () => {
        const r = paperFit(grid((u, v) => ({ x: u, y: v, z: 0 }), 2), { gap: 2 });
        expect(!r.ok && r.error.code).toBe('failed');
    });
});
