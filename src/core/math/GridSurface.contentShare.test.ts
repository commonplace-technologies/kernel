/**
 * Copies of a grid surface and of a trim read each other's work: one
 * evaluator per surface's numbers (`gridSurfaceEval`), trims compared by
 * value (`sameTrimValue`), and `trimUVsOf`'s answers kept by value, so a
 * copy of a document (`fromJSON`, a Boolean's operands, an edit's
 * snapshot) does not place its edges on their surfaces again.
 */
import { describe, expect, it } from 'vitest';
import { Vector3 } from './linear';
import type { NurbsSurfaceFaceSurface, RationalBezierBicubicPatchFaceSurface } from '../half-edge/FaceSurface';
import type { ParametricTrimCurve } from '../half-edge/ParametricTrim';
import { sameTrimValue, trimAt, trimUVsOf } from '../half-edge/ParametricTrimEval';
import { gridSurfaceEval } from './GridSurface';

function patch(lift = 0): RationalBezierBicubicPatchFaceSurface {
    const controls: Vector3[] = [], weights: number[] = [];
    for (let i = 0; i < 4; i++) {
        for (let j = 0; j < 4; j++) {
            controls.push(new Vector3(i, j, ((i - 1.5) * (j - 1.5)) / 3 + lift));
            weights.push(1 + 0.1 * ((i + j) % 2));
        }
    }
    return { kind: 'rational-bezier-bicubic-patch', controls, weights };
}

function copyOf(g: RationalBezierBicubicPatchFaceSurface): RationalBezierBicubicPatchFaceSurface {
    return { kind: g.kind, controls: g.controls.map((p) => p.clone()), weights: [...g.weights] };
}

function trim(): ParametricTrimCurve {
    return {
        type: 'parametric-rational-bezier-cubic',
        pieces: [
            { controls: [[0.1, 0.2], [0.4, 0.1], [0.6, 0.5], [0.9, 0.7]], weights: [1, 0.9, 1.1, 1] },
            { controls: [[0.9, 0.7], [0.8, 0.8], [0.5, 0.9], [0.2, 0.8]], weights: [1, 1, 1, 1] },
        ],
        tolerance: 1e-9,
    };
}

function trimCopy(t: ParametricTrimCurve): ParametricTrimCurve {
    return {
        type: t.type,
        pieces: t.pieces.map((p) => ({
            controls: p.controls.map((q) => [q[0], q[1]] as const) as unknown as typeof p.controls,
            weights: [...p.weights] as unknown as typeof p.weights,
        })),
        tolerance: t.tolerance,
    };
}

/** Points along the trim's image, a little off it (as a tolerant edge's are). */
function edgePoints(g: RationalBezierBicubicPatchFaceSurface, t: ParametricTrimCurve): Vector3[] {
    const surf = gridSurfaceEval(g);
    return Array.from({ length: 9 }, (_, k) => {
        const q = trimAt(t, k / 8);
        return surf.point(q[0], q[1]).add(new Vector3(0, 0, k % 2 ? 1e-7 : -1e-7));
    });
}

describe('grid surfaces and trims by value', () => {
    it('descriptors holding the same numbers read one evaluator; a moved one reads its own', () => {
        const a = patch(), b = copyOf(a);
        expect(gridSurfaceEval(b)).toBe(gridSurfaceEval(a));
        expect(gridSurfaceEval(patch(1))).not.toBe(gridSurfaceEval(a));
        // A transform moves a descriptor in place: it reads afresh, the copy keeps its own.
        const before = gridSurfaceEval(a);
        for (const p of a.controls as Vector3[]) p.z += 2;
        expect(gridSurfaceEval(a)).not.toBe(before);
        expect(gridSurfaceEval(b)).toBe(before);
        expect(gridSurfaceEval(a).point(0.3, 0.6).z - gridSurfaceEval(b).point(0.3, 0.6).z).toBeCloseTo(2, 12);
    });

    it('a NURBS surface edited in place in any one number reads afresh', () => {
        const nurbs = (): NurbsSurfaceFaceSurface => {
            const controls: Vector3[] = [], weights: number[] = [];
            for (let i = 0; i < 2; i++) for (let j = 0; j < 4; j++) { controls.push(new Vector3(i, j, (j * j) / 4)); weights.push(1); }
            return { kind: 'nurbs-surface', surface: { degreeU: 1, degreeV: 3, countU: 2, countV: 4, controls, weights, knotsU: [0, 0, 1, 1], knotsV: [0, 0, 0, 0, 1, 1, 1, 1] } };
        };
        const edits: Array<(g: NurbsSurfaceFaceSurface) => void> = [
            (g) => { g.surface.controls[7].z += 1e-9; },
            (g) => { (g.surface.weights as number[])[3] = 1.5; },
            (g) => { const k = g.surface.knotsV as number[]; k[0] = k[1] = k[2] = k[3] = -1; },
        ];
        for (const edit of edits) {
            const g = nurbs(), before = gridSurfaceEval(g);
            expect(gridSurfaceEval(g)).toBe(before);
            edit(g);
            expect(gridSurfaceEval(g)).not.toBe(before);
        }
    });

    it('-0 and 0 are different numbers to the shared evaluator', () => {
        const a = patch();
        const b = copyOf(a);
        (b.controls[0] as Vector3).x = -0;
        expect(Object.is(a.controls[0].x, 0)).toBe(true);
        expect(gridSurfaceEval(b)).not.toBe(gridSurfaceEval(a));
    });

    it('trims compare by their pieces', () => {
        const t = trim();
        expect(sameTrimValue(t, trimCopy(t))).toBe(true);
        expect(sameTrimValue(t, { ...trimCopy(t), tolerance: 1e-3 })).toBe(true);
        const moved = trimCopy(t);
        (moved.pieces[1].controls as unknown as number[][])[2] = [0.5, 0.91];
        expect(sameTrimValue(t, moved)).toBe(false);
        expect(sameTrimValue(t, null)).toBe(false);
        expect(sameTrimValue(null, null)).toBe(true);
    });

    it("a copy's trim reads the original's (u, v), equal number for number", () => {
        const g = patch(3), t = trim();
        const pts = edgePoints(g, t);
        const first = trimUVsOf(g, t, pts);
        const copy = trimUVsOf(copyOf(g), trimCopy(t), pts.map((p) => p.clone()));
        expect(copy).toEqual(first);
        // The answer handed out is a copy: changing it changes no later answer.
        copy[3][0] = 42;
        expect(trimUVsOf(copyOf(g), trimCopy(t), pts.map((p) => p.clone()))).toEqual(first);
        // The search ends on the trim's ends.
        expect(first[0]).toEqual(trimAt(t, 0));
        expect(first[first.length - 1]).toEqual(trimAt(t, 1));
    });
});
