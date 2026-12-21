import { describe, expect, it } from 'vitest';
import { Vector3 } from './linear';
import type { RailCurveValue } from './RailPairEval';
import { railPoint } from './RailPairScale';
import {
    RAIL_ROW_SAMPLES, railPairIsCone, railPairIsCylinder, railPairIsPlane, railPairIsTorsal,
    railRowsAreCone, railRowsAreCylinder, railRowsArePlane,
} from './RailPairRecognize';

const V = (x: number, y: number, z: number) => new Vector3(x, y, z);
const line = (a: Vector3, b: Vector3): RailCurveValue => ({ type: 'segment', a, b });
const cubic = (...p: Vector3[]): RailCurveValue => ({ type: 'bezier-cubic', controls: p as [Vector3, Vector3, Vector3, Vector3] });
const S = cubic(V(0, 0, 0), V(0.7, 0.45, 0), V(1.3, -0.45, 0), V(2, 0, 0));

describe('railPairIsPlane', () => {
    it('a line and a cubic in one plane', () => {
        expect(railPairIsPlane({ railA: line(V(0, -1, 0), V(2, -1, 0)), railB: S })).toBe(true);
    });

    it('the same pair tipped out of its plane is not, even by a hair above the resolution', () => {
        expect(railPairIsPlane({ railA: line(V(0, -1, 1e-6), V(2, -1, 0)), railB: S })).toBe(false);
    });
});

describe('railPairIsCylinder', () => {
    it('a space cubic and its copy moved along one direction', () => {
        const d = V(0.3, 1, 0.4);
        const c = [V(0, 0, 0), V(1, 1, 0), V(2, 1, 0.5), V(3, 0, 1)];
        expect(railPairIsCylinder({ railA: cubic(...c), railB: cubic(...c.map((p) => p.clone().add(d))) })).toBe(true);
    });

    it('a cubic and its shadow on a plane, the shadow cast along one direction (a folded crease\'s side)', () => {
        const c = [V(0, 0, 0.1), V(0.7, 0.45, 0.2), V(1.3, -0.45, -0.1), V(2, 0, 0)];
        expect(railPairIsCylinder({ railA: cubic(...c), railB: cubic(...c.map((p) => V(p.x, 1, p.z))) })).toBe(true);
    });

    it('two skew lines (a hyperbolic paraboloid) are not', () => {
        expect(railPairIsCylinder({ railA: line(V(0, 0, 0), V(2, 0, 0)), railB: line(V(0, 1, 1), V(2, 1, -1)) })).toBe(false);
    });

    it('a pair whose rulings all have no length is not', () => {
        expect(railPairIsCylinder({ railA: S, railB: S })).toBe(false);
    });

    it('a pinched pair, the rails crossing where a ruling has no length, is (a sweep round a tight corner)', () => {
        // A space cubic, and its copy moved along d by an amount that runs from −1 to +1: they cross at t = ½.
        const d = V(0.3, 1, 0.4);
        const c = [V(0, 0, 0), V(1, 1, 0), V(2, 1, 0.5), V(3, 0, 1)];
        const moved = c.map((p, i) => p.clone().addScaledVector(d, -1 + (2 * i) / 3));
        expect(railPairIsCylinder({ railA: cubic(...c), railB: cubic(...moved) })).toBe(true);
    });

    it('a pinched pair whose rulings turn is not', () => {
        const c = [V(0, 0, 0), V(1, 1, 0), V(2, 1, 0.5), V(3, 0, 1)];
        const moved = c.map((p, i) => p.clone().add(V(-1 + (2 * i) / 3, i === 3 ? 0.2 : 0, 0)));
        expect(railPairIsCylinder({ railA: cubic(...c), railB: cubic(...moved) })).toBe(false);
    });
});

describe('railPairIsCone', () => {
    const apex = V(0.4, -0.3, 5);
    const toward = (p: Vector3, k: number) => apex.clone().lerp(p, k);

    it('a space cubic and its image shrunk toward an apex (an oblique cone)', () => {
        const c = [V(0, 0, 0), V(1, 1, 0), V(2, 1, 0.5), V(3, 0, 1)];
        expect(railPairIsCone({ railA: cubic(...c), railB: cubic(...c.map((p) => toward(p, 0.4))) })).toBe(true);
    });

    it('a line and a cubic, each ruling\'s line through one apex at its own height', () => {
        // Rail B is rail A scaled toward the apex: rulings meet there whatever their lengths.
        const c = [V(-1, 0, 0), V(0, 2, 0), V(1, -1, 0), V(2, 0, 0)];
        expect(railPairIsCone({ railA: cubic(...c), railB: cubic(...c.map((p) => toward(p, 0.75))) })).toBe(true);
    });

    it('a cylinder (rulings parallel) is not a cone', () => {
        const c = [V(0, 0, 0), V(1, 1, 0), V(2, 1, 0.5), V(3, 0, 1)];
        expect(railPairIsCone({ railA: cubic(...c), railB: cubic(...c.map((p) => p.clone().add(V(0, 0, 2)))) })).toBe(false);
    });

    it('two skew lines are not a cone', () => {
        expect(railPairIsCone({ railA: line(V(0, 0, 0), V(2, 0, 0)), railB: line(V(0, 1, 1), V(2, 1, -1)) })).toBe(false);
    });
});

describe('railPairIsTorsal', () => {
    // A space cubic and its tangent as a cubic (the derivative, degree-elevated):
    // `along(s)` is the curve carried `s` along its own tangents, a rail on its
    // tangent developable, whose edge of regression is the curve (s = 0).
    const C = [V(0, 0, 0), V(1, 1, 0), V(2, 1, 0.5), V(3, 0, 1)];
    const D = [0, 1, 2].map((i) => C[i + 1].clone().sub(C[i]).multiplyScalar(3));
    const T = [D[0], D[0].clone().add(D[1].clone().multiplyScalar(2)).divideScalar(3), D[1].clone().multiplyScalar(2).add(D[2]).divideScalar(3), D[2]];
    const along = (s: number) => cubic(...C.map((p, i) => p.clone().addScaledVector(T[i], s)));

    it('a band of a tangent developable clear of its edge of regression', () => {
        expect(railPairIsTorsal({ railA: along(0.1), railB: along(0.4) })).toBe(true);
        expect(railPairIsTorsal({ railA: along(-0.4), railB: along(-0.1) })).toBe(true);
    });

    it.each([
        ['across the edge of regression', -0.3, 0.3],
        ['with the edge for a rail', 0, 0.4],
        ['just over the edge', -0.05, 0.4],
    ])('a band %s is not (a singular point on the face)', (_n, a, b) => {
        expect(railPairIsTorsal({ railA: along(a), railB: along(b) })).toBe(false);
    });

    it('a general cylinder and cone are; two skew lines are not', () => {
        expect(railPairIsTorsal({ railA: cubic(...C), railB: cubic(...C.map((p) => p.clone().add(V(0.3, 1, 0.4)))) })).toBe(true);
        expect(railPairIsTorsal({ railA: cubic(...C), railB: cubic(...C.map((p) => V(0.4, -0.3, 5).lerp(p, 0.4))) })).toBe(true);
        expect(railPairIsTorsal({ railA: line(V(0, 0, 0), V(2, 0, 0)), railB: line(V(0, 1, 1), V(2, 1, -1)) })).toBe(false);
    });

    it('a band twisted off the developable by a hair above the resolution is not', () => {
        const b = along(0.4) as Extract<RailCurveValue, { type: 'bezier-cubic' }>;
        const twisted = cubic(b.controls[0], b.controls[1], b.controls[2].clone().add(V(0, 0, 1e-6)), b.controls[3]);
        expect(railPairIsTorsal({ railA: along(0.1), railB: twisted })).toBe(false);
    });
});

describe('the readings off two rows of ruling ends', () => {
    // A rail with no by-value form (a curve where two surfaces meet) is
    // read through the face's own rulings, sampled off its rail edges.
    const rowsOf = (a: RailCurveValue, b: RailCurveValue) => {
        const ts = Array.from({ length: RAIL_ROW_SAMPLES }, (_, i) => i / (RAIL_ROW_SAMPLES - 1));
        return [ts.map((t) => railPoint(a, t)), ts.map((t) => railPoint(b, t))] as const;
    };
    const c = [V(0, 0, 0), V(1, 1, 0), V(2, 1, 0.5), V(3, 0, 1)];

    it('agree with the pair readings', () => {
        const d = V(0.3, 1, 0.4);
        const moved = cubic(...c.map((p) => p.clone().add(d)));
        expect(railRowsAreCylinder(...rowsOf(cubic(...c), moved))).toBe(true);
        expect(railRowsArePlane(...rowsOf(line(V(0, -1, 0), V(2, -1, 0)), S))).toBe(true);
        const apex = V(0.4, -0.3, 5);
        expect(railRowsAreCone(...rowsOf(cubic(...c), cubic(...c.map((p) => apex.clone().lerp(p, 0.4)))))).toBe(true);
    });

    it('a twisted pair is none of them', () => {
        const rows = rowsOf(line(V(0, 0, 0), V(2, 0, 0)), line(V(0, 1, 1), V(2, 1, -1)));
        expect(railRowsArePlane(...rows)).toBe(false);
        expect(railRowsAreCylinder(...rows)).toBe(false);
        expect(railRowsAreCone(...rows)).toBe(false);
    });

    it('rows of different lengths are not read', () => {
        const [a, b] = rowsOf(cubic(...c), cubic(...c.map((p) => p.clone().add(V(0, 1, 0)))));
        expect(railRowsAreCylinder(a, b.slice(1))).toBe(false);
    });
});
