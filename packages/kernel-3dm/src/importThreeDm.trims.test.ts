/**
 * The trim-curve reading of "Sew and trim", part 2: the openNURBS Brep
 * archive's trim table (`openNurbsBrepTrims.ts`), the exact conversion of
 * a NURBS curve to rational cubic Béziers (`importNurbs.ts`), and the
 * chains a trimmed face's loops are cut from (`readers/rhino3dmTrims.ts`),
 * with the `.3dm` importer's fixtures (rhino3dm).
 */
import { describe, it, expect, beforeAll } from 'vitest';
import { loadRhino3dm } from './rhino3dmLoad';

import { readOnBrepTrimTable } from './openNurbsBrepTrims';
import { chainDeviation, cutChain, toShellTrim, turnShellTrim } from '../../kernel/src/core/io/generated-import/readers/rhino3dmTrims';
import { axisMapOf, isoTrimChain, trimChain } from './rhino3dmTrimTable';
import { bezierPoint, nurbsCurveBeziers, nurbsCurvePoint, nurbsSurfacePoint, type ImportNurbsCurve } from '../../kernel/src/core/io/generated-import/importNurbs';
import { bumpSurface, trimmedBumpBrep } from './threeDmFixtures.testutil';
import type { ImportNurbsSurface, Vec3 } from '../../kernel/src/core/io/generated-import/ImportIR';

/* eslint-disable @typescript-eslint/no-explicit-any -- rhino3dm's runtime API */
let rh: any;
beforeAll(async () => { rh = await loadRhino3dm(); });

const bytesOf = (b64: string) => Uint8Array.from(atob(b64), (c) => c.charCodeAt(0));
const tableOf = (brep: any) => { const e = brep.encode(); return readOnBrepTrimTable(bytesOf(e.data), e.archive3dm); };

/** A full circle of radius 2 as a rational quadratic NURBS (openNURBS' own form). */
const circle = (): ImportNurbsCurve => {
    const r = Math.SQRT1_2, pts: Vec3[] = [[2, 0, 0], [2, 2, 0], [0, 2, 0], [-2, 2, 0], [-2, 0, 0], [-2, -2, 0], [0, -2, 0], [2, -2, 0], [2, 0, 0]];
    const q = Math.PI / 2;
    return { degree: 2, knots: [0, 0, 0, q, q, 2 * q, 2 * q, 3 * q, 3 * q, 4 * q, 4 * q, 4 * q], controls: pts, weights: pts.map((_, i) => (i % 2 ? r : 1)) };
};

/** The bicubic bump of `trimmedBumpBrep`, over [0, 1]², in the IR's form. */
const flat: ImportNurbsSurface = {
    degreeU: 3, degreeV: 3, countU: 4, countV: 4,
    controls: Array.from({ length: 16 }, (_, k) => [Math.floor(k / 4), k % 4, 0] as Vec3),
    weights: Array(16).fill(1), knotsU: [0, 0, 0, 0, 1, 1, 1, 1], knotsV: [0, 0, 0, 0, 1, 1, 1, 1],
};

describe('openNURBS Brep archive: the trim table', () => {
    it('reads an untrimmed face\'s four boundary trims, each on its edge, in one outer loop', () => {
        const t = tableOf(rh.Brep.createFromSurface(bumpSurface(rh, 4)))!;
        expect(t).not.toBeNull();
        expect(t.faces).toHaveLength(1);
        expect(t.loops).toHaveLength(1);
        expect(t.loops[0].trims).toHaveLength(4);
        expect(t.trims.map((x) => x.type)).toEqual([1, 1, 1, 1]);
        expect(t.trims.map((x) => x.iso)).toEqual([4, 5, 6, 3]);
        expect(new Set(t.trims.map((x) => x.edge)).size).toBe(4);
        expect(t.trims.every((x) => x.curve >= 0 && t.curves[x.curve])).toBe(true);
    });

    it('reads the trimmed fixture\'s trims as lines round [0, 1]² of a [-1, 2]² surface', () => {
        const t = tableOf(trimmedBumpBrep(rh))!;
        expect(t.trims.map((x) => x.iso)).toEqual([0, 0, 0, 0]);
        const corners = t.loops[0].trims.map((ti) => bezierPoint(trimChain(t, ti, [1, 0, 1, 0])![0], 0));
        expect(corners.map((p) => [Math.round(p[0] * 1e9) / 1e9, Math.round(p[1] * 1e9) / 1e9])).toEqual([[0, 0], [1, 0], [1, 1], [0, 1]]);
    });

    it('maps a straight trim along a parameter line through a map that is not affine, and refuses one that bends it', () => {
        const t = tableOf(trimmedBumpBrep(rh))!;
        // Re-spaced in u, as a revolved surface's NURBS form re-spaces its angle.
        const respaced = (u: number, v: number): [number, number] => [u + 0.3 * u * u, 2 * v];
        const corners = t.loops[0].trims.map((ti) => {
            const c = isoTrimChain(t, ti, respaced)!;
            expect(c).toHaveLength(1);
            const [a, b] = [bezierPoint(c[0], 0), bezierPoint(c[0], 1)];
            // Straight: the middle on the chord.
            const m = bezierPoint(c[0], 0.5);
            expect(Math.hypot(m[0] - (a[0] + b[0]) / 2, m[1] - (a[1] + b[1]) / 2)).toBeLessThan(1e-12);
            return a.slice(0, 2).map((x) => Math.round(x * 1e9) / 1e9);
        });
        expect(corners).toEqual([[0, 0], [1.3, 0], [1.3, 2], [0, 2]]);
        // A map that bends the lines (u depends on v): the trims are not lines of the NURBS form.
        const bent = (u: number, v: number): [number, number] => [u + 0.2 * v * v, v];
        expect(t.loops[0].trims.some((ti) => isoTrimChain(t, ti, bent) === null)).toBe(true);
    });

    it('returns null for bytes that are not a Brep', () => {
        expect(readOnBrepTrimTable(new Uint8Array(64), 60)).toBeNull();
    });
});

describe('a NURBS curve as rational cubic Béziers', () => {
    it('cuts a rational quadratic circle into exact cubic pieces, one per span', () => {
        const c = circle();
        const z = nurbsCurveBeziers(c, 0, 2 * Math.PI)!;
        expect(z).toHaveLength(4);
        for (const piece of z) for (let i = 0; i <= 10; i++) {
            const p = bezierPoint(piece, i / 10);
            expect(Math.hypot(p[0], p[1])).toBeCloseTo(2, 12);
        }
        // A part of the circle, from inside one span to inside another.
        const part = nurbsCurveBeziers(c, 0.3, 2.1)!;
        expect(part).toHaveLength(2);
        const a = bezierPoint(part[0], 0), b = bezierPoint(part[1], 1), p = nurbsCurvePoint(c, 0.3), q = nurbsCurvePoint(c, 2.1);
        expect(a[0]).toBeCloseTo(p[0], 12);
        expect(a[1]).toBeCloseTo(p[1], 12);
        expect(b[0]).toBeCloseTo(q[0], 12);
        expect(b[1]).toBeCloseTo(q[1], 12);
    });

    it('refuses a degree above 3', () => {
        const c: ImportNurbsCurve = { degree: 4, knots: [0, 0, 0, 0, 0, 1, 1, 1, 1, 1], controls: Array.from({ length: 5 }, (_, i) => [i, 0, 0] as Vec3), weights: Array(5).fill(1) };
        expect(nurbsCurveBeziers(c, 0, 1)).toBeNull();
    });
});

describe('trim chains', () => {
    it('finds an affine map of each direction, and refuses one that is not', () => {
        expect(axisMapOf((u, v) => [2 * u + 1, 0.5 * v - 3], [0, 1], [0, 4])).toEqual([2, 1, 0.5, -3]);
        expect(axisMapOf((u, v) => [u * u, v], [0, 1], [0, 1])).toBeNull();
        expect(axisMapOf((u, v) => [u + 0.1 * v, v], [0, 1], [0, 1])).toBeNull();
    });

    it('cuts a chain where its image passes each point, and measures the pieces against their edges', () => {
        const line = (a: [number, number], b: [number, number]) => ({
            controls: [0, 1, 2, 3].map((i) => [a[0] + ((b[0] - a[0]) * i) / 3, a[1] + ((b[1] - a[1]) * i) / 3, 0]) as [Vec3, Vec3, Vec3, Vec3],
            weights: [1, 1, 1, 1] as [number, number, number, number],
        });
        // The flat patch maps (u, v) to (3u, 3v, 0).
        const chain = [line([0, 0], [0.5, 0]), line([0.5, 0], [1, 0])];
        const parts = cutChain(chain, flat, [[0.9, 0, 0], [2.4, 0, 0]], 1e-9)!;
        expect(parts).toHaveLength(3);
        expect(bezierPoint(parts[0][parts[0].length - 1], 1)[0]).toBeCloseTo(0.3, 9);
        expect(bezierPoint(parts[2][0], 0)[0]).toBeCloseTo(0.8, 9);
        expect(chainDeviation(parts[1], flat, [[0.9, 0, 0], [2.4, 0, 0]])).toBeLessThan(1e-9);
        expect(chainDeviation(parts[1], flat, [[0.9, 0.1, 0], [2.4, 0.1, 0]])).toBeCloseTo(0.1, 9);
        // A point off the image is refused.
        expect(cutChain(chain, flat, [[1, 1, 0]], 1e-6)).toBeNull();
    });

    it('cuts a straight trim along a side that winds round many times at each of its edge\'s joints', () => {
        // A strip whose side v = 0 is a spiral of nine turns, eight spans a turn (a thread's helix, ABC 00074548): the
        // side's image comes back past the same point every turn, so a coarse search lands on the turn beside it.
        const N = 75, R = 1, pitch = 0.05, turn = (2 * Math.PI) / 8;
        const controls: Vec3[] = [];
        for (let i = 0; i < N; i++) for (let j = 0; j < 4; j++) controls.push([(R + j * 0.1) * Math.cos(i * turn), (R + j * 0.1) * Math.sin(i * turn), (pitch * i) / 8]);
        const inner = Array.from({ length: N - 4 }, (_, k) => (k + 1) / (N - 3));
        const helix: ImportNurbsSurface = {
            degreeU: 3, degreeV: 3, countU: N, countV: 4, controls, weights: Array(4 * N).fill(1),
            knotsU: [0, 0, 0, 0, ...inner, 1, 1, 1, 1], knotsV: [0, 0, 0, 0, 1, 1, 1, 1],
        };
        const chain = [{ controls: [[0, 0, 0], [1 / 3, 0, 0], [2 / 3, 0, 0], [1, 0, 0]] as [Vec3, Vec3, Vec3, Vec3], weights: [1, 1, 1, 1] as [number, number, number, number] }];
        const joints = inner.map((u) => nurbsSurfacePoint(helix, u, 0));
        const parts = cutChain(chain, helix, joints, 1e-9)!;
        expect(parts).not.toBeNull();
        expect(parts).toHaveLength(joints.length + 1);
        parts.slice(0, -1).forEach((p, k) => expect(bezierPoint(p[p.length - 1], 1)[0]).toBeCloseTo(inner[k], 9));
    });

    it('turns a trim over: reversed, u and v exchanged', () => {
        const t = toShellTrim([{ controls: [[0, 0, 0], [1, 0, 0], [2, 1, 0], [3, 1, 0]], weights: [1, 2, 3, 4] }], 0.5);
        const back = turnShellTrim(t, true);
        expect(back.pieces[0].controls).toEqual([[1, 3], [1, 2], [0, 1], [0, 0]]);
        expect(back.pieces[0].weights).toEqual([4, 3, 2, 1]);
        expect(back.tolerance).toBe(0.5);
    });
});
