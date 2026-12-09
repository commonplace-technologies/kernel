/**
 * Plan 202 K2a: the four Bézier edge kinds are read through one
 * guard, one weights accessor and one constructor, and their JSON round
 * trip is unchanged.
 */
import { describe, it, expect } from 'vitest';
import { Vector3 } from '../math/linear';
import {
    bezierOfKind, bezierWeights, edgeCurveFromJSON, edgeCurveToJSON, isBezierKind, narrowestBezierKind,
    type BezierKindCurve,
} from './EdgeCurve';

const P = [new Vector3(0, 0, 0), new Vector3(1, 2, 0), new Vector3(3, 2, 1), new Vector3(4, 0, 0)];
const P5 = [...P, new Vector3(5, -1, 0)];

describe('Bézier kinds as one carrier (K2a)', () => {
    it('the guard takes the four kinds and nothing else', () => {
        for (const t of ['bezier-cubic', 'rational-bezier-cubic', 'bezier-general', 'rational-bezier-general']) {
            expect(isBezierKind({ type: t })).toBe(true);
        }
        for (const t of ['line', 'arc', 'ellipse', 'surface-trim', 'trim-rim', 'patch-intersection']) {
            expect(isBezierKind({ type: t })).toBe(false);
        }
    });

    it('the narrowest kind: cubic at four controls, rational with weights', () => {
        expect(narrowestBezierKind(P, null).type).toBe('bezier-cubic');
        expect(narrowestBezierKind(P, [1, 2, 2, 1]).type).toBe('rational-bezier-cubic');
        expect(narrowestBezierKind(P5, null).type).toBe('bezier-general');
        expect(narrowestBezierKind(P5, [1, 1, 2, 1, 1]).type).toBe('rational-bezier-general');
        expect(narrowestBezierKind(P5, null).controls.length - 1).toBe(4);
    });

    it('weights only on the rational kinds', () => {
        expect(bezierWeights(bezierOfKind('bezier-general', P, null))).toBeNull();
        expect(bezierWeights(bezierOfKind('rational-bezier-cubic', P, [1, 3, 3, 1]))).toEqual([1, 3, 3, 1]);
    });

    it('each kind writes the JSON it wrote before and reads back the same curve', () => {
        const curves: BezierKindCurve[] = [
            bezierOfKind('bezier-cubic', P, null),
            bezierOfKind('rational-bezier-cubic', P, [1, 0.5, 0.5, 1]),
            bezierOfKind('bezier-general', P5, null),
            bezierOfKind('rational-bezier-general', P5, [1, 2, 3, 2, 1]),
        ];
        for (const c of curves) {
            const json = edgeCurveToJSON(c);
            const w = bezierWeights(c);
            expect(json).toEqual({ type: c.type, controls: c.controls.map((p) => p.toArray()), ...(w ? { weights: [...w] } : {}) });
            expect(Object.keys(json)).toEqual(w ? ['type', 'controls', 'weights'] : ['type', 'controls']);
            expect(edgeCurveFromJSON(json)).toEqual(c);
        }
    });
});
