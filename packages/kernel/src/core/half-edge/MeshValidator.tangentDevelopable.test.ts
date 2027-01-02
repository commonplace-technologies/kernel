// Rule 7.6, the stored record of a tangent developable, report by report:
// each of the three kinds of directrix with a control point or a weight
// spoiled in one place only, a count that is one short, knots that are
// not clamped or fall, a ruling range with one end not a number, and a
// first form that overflows at one of the eight places it is sampled and
// at no other. Every case reads the whole of what the rule says.
import { describe, expect, it } from 'vitest';
import type { BezierCurve, RationalBezierCubic } from '../math/BezierMath';
import { Vector3 } from '../math/linear';
import type { NurbsCurveCubic } from '../math/NurbsMath';
import { rewriteFaceSurface } from './EdgeCurveCopy';
import { isTangentDevelopable } from './FaceSurface';
import { HalfEdgeMesh } from './HalfEdgeMesh';
import { validateMesh } from './MeshValidator';

const bezier = (): BezierCurve => ({
    type: 'bezier-cubic',
    controls: [new Vector3(0, 0, 0), new Vector3(1, 0, 1), new Vector3(2, 0, 1), new Vector3(3, 0, 0)],
});

const rational = (): RationalBezierCubic => ({
    type: 'rational-bezier-cubic',
    controls: [new Vector3(0, 0, 0), new Vector3(1, 0, 1), new Vector3(2, 0, 1), new Vector3(3, 0, 0)],
    weights: [1, 2, 2, 1],
});

const nurbs = (): NurbsCurveCubic => ({
    degree: 3,
    controls: [new Vector3(0, 0, 0), new Vector3(1, 0.3, 0.5), new Vector3(2, 0.5, 0.8), new Vector3(3, 0.3, 0.5), new Vector3(4, 0, 0)],
    weights: [1, 1, 2, 1, 1],
    knots: [0, 0, 0, 0, 0.5, 1, 1, 1, 1],
});

/** One span: four controls, the fewest a cubic can have. */
const nurbsOfFour = (): NurbsCurveCubic => ({
    degree: 3,
    controls: [new Vector3(0, 0, 0), new Vector3(1, 0, 1), new Vector3(2, 0, 1), new Vector3(3, 0, 0)],
    weights: [1, 1, 1, 1],
    knots: [0, 0, 0, 0, 1, 1, 1, 1],
});

interface Stored {
    directrix: { controls?: unknown; weights?: unknown; knots?: number[] };
    rulingRange: [number, number];
}
type Directrix = BezierCurve | RationalBezierCubic | NurbsCurveCubic;

/** What rule 7.6 says of a face built sound and then damaged, ids written `#`. */
function report(directrix: Directrix, damage: (s: Stored) => void = () => {}): string[] {
    const mesh = new HalfEdgeMesh();
    const face = mesh.makeTangentDevelopableFace(directrix, [0.1, 0.5]);
    if (!face || !isTangentDevelopable(face.surface)) throw new Error('the tangent developable was not built');
    rewriteFaceSurface<typeof face.surface>(face, (x) => damage(x as unknown as Stored));
    return validateMesh(mesh)
        .filter((p) => p.includes('tangent-developable'))
        .map((p) => p.replace(/^Face \S+:/, 'Face #:'));
}

const controlsOf = (s: Stored): Vector3[] => s.directrix.controls as Vector3[];
const weightsOf = (s: Stored): number[] => s.directrix.weights as number[];
const P = 'Face #: tangent-developable';
const SPOILED: Array<[string, (v: Vector3) => void, string]> = [
    ['x', (v) => { v.x = NaN; }, '(NaN, 0, 1)'],
    ['y', (v) => { v.y = Infinity; }, '(1, Infinity, 1)'],
    ['z', (v) => { v.z = -Infinity; }, '(1, 0, -Infinity)'],
];

describe('rule 7.6: a sound tangent developable', () => {
    it.each([['Bezier', bezier], ['rational', rational], ['NURBS', nurbs], ['NURBS of four controls', nurbsOfFour]] as const)(
        'says nothing of a %s directrix',
        (_name, make) => {
            expect(report(make())).toEqual([]);
        },
    );
});

describe('rule 7.6a: a Bezier directrix', () => {
    it('with three controls', () => {
        expect(report(bezier(), (s) => { controlsOf(s).pop(); })).toEqual([
            `${P} directrix has 3 controls (expected 4 for a cubic Bezier).`,
        ]);
    });

    it('with five controls', () => {
        expect(report(bezier(), (s) => { controlsOf(s).push(new Vector3(4, 0, 0)); })).toEqual([
            `${P} directrix has 5 controls (expected 4 for a cubic Bezier).`,
        ]);
    });

    it('with no list of controls', () => {
        expect(report(bezier(), (s) => { delete s.directrix.controls; })).toEqual([
            `${P} directrix has no controls (expected 4 for a cubic Bezier).`,
        ]);
    });

    it('with controls that are a record of four, not a list', () => {
        expect(report(bezier(), (s) => { s.directrix.controls = { ...controlsOf(s), length: 4 }; })).toEqual([
            `${P} directrix has 4 controls (expected 4 for a cubic Bezier).`,
        ]);
    });

    it.each(SPOILED)('with only %s of the second control not a number', (_axis, spoil, printed) => {
        expect(report(bezier(), (s) => { spoil(controlsOf(s)[1]); })).toEqual([
            `${P} directrix control 1 has non-finite components ${printed}.`,
        ]);
    });

    it('with the first control and the last spoiled, each named', () => {
        expect(report(bezier(), (s) => { controlsOf(s)[0].x = NaN; controlsOf(s)[3].z = NaN; })).toEqual([
            `${P} directrix control 0 has non-finite components (NaN, 0, 0).`,
            `${P} directrix control 3 has non-finite components (3, 0, NaN).`,
        ]);
    });

    it('with a control that is missing', () => {
        expect(report(bezier(), (s) => { (controlsOf(s) as unknown[])[2] = null; })).toEqual([
            `${P} directrix control 2 has non-finite components (undefined, undefined, undefined).`,
        ]);
    });
});

describe('rule 7.6a: a rational Bezier directrix', () => {
    it('with three controls', () => {
        expect(report(rational(), (s) => { controlsOf(s).pop(); })).toEqual([
            `${P} rational directrix has 3 controls (expected 4 for a cubic).`,
        ]);
    });

    it('with no list of controls', () => {
        expect(report(rational(), (s) => { delete s.directrix.controls; })).toEqual([
            `${P} rational directrix has no controls (expected 4 for a cubic).`,
        ]);
    });

    it('with three weights', () => {
        expect(report(rational(), (s) => { weightsOf(s).pop(); })).toEqual([
            `${P} rational directrix has 3 weights (expected 4 for a cubic).`,
        ]);
    });

    it('with five weights', () => {
        expect(report(rational(), (s) => { weightsOf(s).push(1); })).toEqual([
            `${P} rational directrix has 5 weights (expected 4 for a cubic).`,
        ]);
    });

    it('with no list of weights', () => {
        expect(report(rational(), (s) => { delete s.directrix.weights; })).toEqual([
            `${P} rational directrix has no weights (expected 4 for a cubic).`,
        ]);
    });

    it.each(SPOILED)('with only %s of the second control not a number', (_axis, spoil, printed) => {
        expect(report(rational(), (s) => { spoil(controlsOf(s)[1]); })).toEqual([
            `${P} rational directrix control 1 has non-finite components ${printed}.`,
        ]);
    });

    it('with the first control spoiled', () => {
        expect(report(rational(), (s) => { controlsOf(s)[0].y = NaN; })).toEqual([
            `${P} rational directrix control 0 has non-finite components (0, NaN, 0).`,
        ]);
    });

    it('with a control that is missing', () => {
        expect(report(rational(), (s) => { (controlsOf(s) as unknown[])[3] = undefined; })).toEqual([
            `${P} rational directrix control 3 has non-finite components (undefined, undefined, undefined).`,
        ]);
    });

    it.each([[0, 0, '0'], [1, -1, '-1'], [2, NaN, 'NaN'], [3, Infinity, 'Infinity']] as const)(
        'with weight %i set to %s',
        (i, w, printed) => {
            expect(report(rational(), (s) => { weightsOf(s)[i] = w; })).toEqual([
                `${P} rational directrix weight ${i} = ${printed} is not a positive finite number.`,
            ]);
        },
    );

    it('says nothing of the smallest weight above nothing', () => {
        expect(report(rational(), (s) => { weightsOf(s)[1] = Number.MIN_VALUE; })).toEqual([]);
    });
});

describe('rule 7.6a: a NURBS directrix', () => {
    it('with three controls', () => {
        expect(report(nurbsOfFour(), (s) => { controlsOf(s).pop(); })).toEqual([
            `${P} NURBS directrix has 3 controls (need ≥ 4 for cubic).`,
        ]);
    });

    it('with a last knot past the clamped end', () => {
        expect(report(nurbs(), (s) => { s.directrix.knots![8] = 2; })).toEqual([
            `${P} NURBS directrix knot vector is not clamped at the end (knots[5]=1 vs knots[end]=2).`,
        ]);
    });

    it('with only the knot before the last off the end value', () => {
        expect(report(nurbs(), (s) => { s.directrix.knots![7] = 1.5; })).toEqual([
            `${P} NURBS directrix knot vector is not clamped at the end (knots[7]=1.5 vs knots[end]=1).`,
            `${P} NURBS directrix knot vector is not non-decreasing (knots[8]=1 < knots[7]=1.5).`,
        ]);
    });

    it('with only the fourth knot from the end off the end value', () => {
        expect(report(nurbs(), (s) => { s.directrix.knots![5] = 0.75; })).toEqual([
            `${P} NURBS directrix knot vector is not clamped at the end (knots[5]=0.75 vs knots[end]=1).`,
        ]);
    });

    it('with a first knot above the second', () => {
        expect(report(nurbs(), (s) => { s.directrix.knots![0] = 0.25; })).toEqual([
            `${P} NURBS directrix knot vector is not clamped at the start (knots[1]=0 vs knots[0]=0.25).`,
            `${P} NURBS directrix knot vector is not non-decreasing (knots[1]=0 < knots[0]=0.25).`,
        ]);
    });

    it('with only the fourth knot off the start value', () => {
        expect(report(nurbs(), (s) => { s.directrix.knots![3] = 0.25; })).toEqual([
            `${P} NURBS directrix knot vector is not clamped at the start (knots[3]=0.25 vs knots[0]=0).`,
        ]);
    });
});

describe('rule 7.6b: the ruling range', () => {
    it.each([
        ['the start', [NaN, 0.5], '[NaN, 0.5]'],
        ['the end', [0.1, Infinity], '[0.1, Infinity]'],
        ['both ends', [-Infinity, NaN], '[-Infinity, NaN]'],
    ] as const)('with %s not a number', (_name, range, printed) => {
        expect(report(bezier(), (s) => { s.rulingRange = [range[0], range[1]]; })).toEqual([
            `${P} sRange has non-finite components (${printed}).`,
        ]);
    });

    it('with no length', () => {
        expect(report(bezier(), (s) => { s.rulingRange = [0.5, 0.5]; })).toEqual([
            `${P} sRange has s_min >= s_max ([0.5, 0.5]).`,
        ]);
    });

    it('turned round', () => {
        expect(report(bezier(), (s) => { s.rulingRange = [0.5, 0.1]; })).toEqual([
            `${P} sRange has s_min >= s_max ([0.5, 0.1]).`,
        ]);
    });
});

// The first form is sampled at the four corners of the face, the middle of
// the two long sides and the middle of the two ends. A directrix on the x
// axis with controls near the square root of the largest double overflows
// at one of those places and not at the others, so each is told apart.
describe('rule 7.6c: the first form, sampled', () => {
    const onAxis = (xs: number[]) => (s: Stored) => {
        s.directrix.controls = xs.map((x) => new Vector3(x, 0, 0));
    };
    const FORM = `${P} first-form has non-finite components at`;
    /** A cubic with no second derivative: its first form does not depend on the ruling. */
    const STRAIGHT = [0, 1, 2, 3];

    it('overflows first at the start of the directrix and the start of the range', () => {
        expect(report(bezier(), onAxis([1e160, 0, 0, 0]))).toEqual([`${FORM} (t=0, s=0.1).`]);
    });

    it('overflows first at the start of the directrix and the end of the range', () => {
        expect(report(bezier(), (s) => { onAxis([2e153, 0, 0, 0])(s); s.rulingRange = [0, 2]; })).toEqual([
            `${FORM} (t=0, s=2).`,
        ]);
    });

    it('overflows first at the end of the directrix and the start of the range', () => {
        expect(report(bezier(), onAxis([0, 0, 0, 1e160]))).toEqual([`${FORM} (t=1, s=0.1).`]);
    });

    it('overflows first at the end of the directrix and the end of the range', () => {
        expect(report(bezier(), (s) => { onAxis([0, 0, 0, 2e153])(s); s.rulingRange = [0, 1]; })).toEqual([
            `${FORM} (t=1, s=1).`,
        ]);
    });

    it('overflows first halfway along the directrix, at the start of the range', () => {
        // The tangent is small at both ends and huge between them.
        expect(report(bezier(), (s) => { onAxis([0, 0, 1e160, 1e160])(s); s.rulingRange = [0, 1e-9]; })).toEqual([
            `${FORM} (t=0.5, s=0).`,
        ]);
    });

    it('overflows first halfway along the directrix, at the end of the range', () => {
        const c = 1e153;
        expect(report(bezier(), (s) => { onAxis([1.5 * c, 2.75 * c, 1.25 * c, -c])(s); s.rulingRange = [0, 1]; })).toEqual([
            `${FORM} (t=0.5, s=1).`,
        ]);
    });

    it('reports a tangent too long to measure where the ruling cancels it in the other two numbers', () => {
        // At t = 0 and s = 1 the tangent and the ruling's share of the second
        // derivative sum to nothing: only the tangent's own length overflows.
        expect(report(bezier(), (s) => { onAxis([0, 1e160, 1.5e160, 1.5e160])(s); s.rulingRange = [1, 2]; })).toEqual([
            `${FORM} (t=0, s=1).`,
        ]);
    });

    it('stops with the middle of the range past the largest number', () => {
        expect(report(bezier(), (s) => { onAxis(STRAIGHT)(s); s.rulingRange = [1e308, 1.5e308]; })).toEqual([
            `${P} first-form sampling threw at (t=0, s=Infinity): firstFormTangentDevelopable: t and s must be finite (got t=0, s=Infinity).`,
        ]);
    });

    // Sound by the rule: finite at every place it samples, and not finite a
    // little outside the range, where a wrong sample would land.
    it('says nothing when the form overflows only past the end of the range, at the start of the directrix', () => {
        const a = 1e153;
        expect(report(bezier(), (s) => { onAxis([0, 0, a, 2 * a])(s); s.rulingRange = [1, 2]; })).toEqual([]);
    });

    it('says nothing when the form overflows only past the end of the range, at the end of the directrix', () => {
        const a = 1e153;
        expect(report(bezier(), (s) => { onAxis([2 * a, a, 0, 0])(s); s.rulingRange = [1, 2]; })).toEqual([]);
    });

    it('says nothing when the form overflows only well past a short range', () => {
        const a = 3e153;
        expect(report(bezier(), (s) => { onAxis([0, 0, a, 2 * a])(s); s.rulingRange = [0.1, 0.2]; })).toEqual([]);
        expect(report(bezier(), (s) => { onAxis([2 * a, a, 0, 0])(s); s.rulingRange = [0.1, 0.2]; })).toEqual([]);
    });

    it('says nothing when the form overflows only before the start of the range', () => {
        const b = 1.7e153;
        expect(report(bezier(), (s) => { onAxis([0, 2 * b, 3 * b, 4 * b])(s); s.rulingRange = [1, 2]; })).toEqual([]);
        const c = 1e153;
        expect(report(bezier(), (s) => { onAxis([-3 * c, -0.5 * c, 1.75 * c, 3.25 * c])(s); s.rulingRange = [-1, 3]; })).toEqual([]);
    });
});
