import { describe, expect, it } from 'vitest';
import { Vector3 } from '../math/linear';
import { developTorsal } from '../math/TorsalDevelopment';
import { railPoint, type RailCurveValue } from '../math/RailPairEval';
import { circularRailPair } from '../math/RailPairCircular';
import {
    planArcCreaseFold, planGraphCreaseFold,
    type ArcCreaseFold, type Cubic2, type GraphCreaseFold, type Vec2,
} from './CurvedFold';

const rad = (deg: number) => (deg * Math.PI) / 180;
const deg = (r: number) => (r * 180) / Math.PI;

function developsTo(railA: RailCurveValue, railB: RailCurveValue): { a: number; b: number } {
    const r = developTorsal({ a: (u) => railPoint(railA, u), b: (u) => railPoint(railB, u) });
    if (!r.ok) throw new Error(`${r.reason}: ${r.detail}`);
    return { a: r.development.railALength, b: r.development.railBLength };
}

/** The unit normal of the folded sheet at flat `p`, from the map (front: e × d of the flat). */
function foldedNormal(map: (p: Vec2) => Vector3 | null, p: Vec2, u: Vec2, v: Vec2, eps: number): Vector3 {
    const o = map(p)!, a = map([p[0] + eps * u[0], p[1] + eps * u[1]])!, b = map([p[0] + eps * v[0], p[1] + eps * v[1]])!;
    return a.sub(o).cross(b.sub(o)).normalize();
}

/** The dihedral fold across the crease at flat crease point `c`, `d` pointing into side 2. */
function foldAcross(map: (p: Vec2) => Vector3 | null, c: Vec2, d: Vec2, eps: number): number {
    const e: Vec2 = [d[1], -d[0]];
    const n1 = foldedNormal(map, [c[0] - 2 * eps * d[0], c[1] - 2 * eps * d[1]], e, d, eps);
    const n2 = foldedNormal(map, [c[0] + 2 * eps * d[0], c[1] + 2 * eps * d[1]], e, d, eps);
    return Math.acos(Math.max(-1, Math.min(1, n1.dot(n2))));
}

describe('planArcCreaseFold — an arc crease folds to two cones', () => {
    const base: { center: Vec2; radius: number; startAngle: number; sweepAngle: number; ground: 'inside' | 'outside' } = { center: [0, 0], radius: 1, startAngle: rad(30), sweepAngle: rad(90), ground: 'inside' };
    const plan = (foldDegrees: number, extra: Partial<typeof base> = {}): ArcCreaseFold => {
        const p = planArcCreaseFold({ ...base, ...extra, foldDegrees });
        if (!p.ok) throw new Error(p.reason);
        return p;
    };
    const flatAt = (r: number, f: number): Vec2 => {
        const a = base.startAngle + f * base.sweepAngle;
        return [r * Math.cos(a), r * Math.sin(a)];
    };

    it.each([20, 75, 120, -60])('fold %s°: both sides are cones that develop back to the drawn rings', (fold) => {
        const p = plan(fold);
        const inner = p.ring(0.4), crease = p.crease(), outer = p.ring(1.7);
        expect(circularRailPair({ railA: inner, railB: crease })).not.toBeNull();
        expect(circularRailPair({ railA: crease, railB: outer })).not.toBeNull();
        const din = developsTo(inner, crease), dout = developsTo(crease, outer);
        expect(din.a).toBeCloseTo(0.4 * base.sweepAngle, 9);
        expect(din.b).toBeCloseTo(base.sweepAngle, 9);
        expect(dout.b).toBeCloseTo(1.7 * base.sweepAngle, 9);
    });

    it('the map agrees with the rings and the crease, and keeps lengths along rulings', () => {
        const p = plan(75);
        for (const f of [0, 0.3, 0.8, 1]) {
            for (const r of [0.4, 1, 1.7]) expect(p.map(flatAt(r, f))!.distanceTo(railPoint(p.ring(r), f))).toBeLessThan(1e-12);
            // A ruling is straight and keeps its length.
            const a = p.map(flatAt(0.4, f))!, b = p.map(flatAt(0.7, f))!, c = p.map(flatAt(1, f))!;
            expect(a.distanceTo(c)).toBeCloseTo(0.6, 12);
            expect(a.distanceTo(b) + b.distanceTo(c)).toBeCloseTo(a.distanceTo(c), 12);
        }
    });

    it('folds by the asked angle all along the crease, mountain for positive, and holds the ground', () => {
        for (const fold of [40, -40, 130]) {
            const p = plan(fold);
            for (const f of [0.2, 0.5, 0.8]) {
                const a = base.startAngle + f * base.sweepAngle;
                const d: Vec2 = [Math.cos(a), Math.sin(a)];
                expect(deg(foldAcross(p.map, flatAt(1, f), d, 1e-5))).toBeCloseTo(Math.abs(fold), 2);
            }
            const far = p.map(flatAt(1.5, 0.5))!;
            expect(Math.sign(far.z)).toBe(fold > 0 ? -1 : 1);
            const held = flatAt(1, 0.5);
            expect(p.map(held)!.distanceTo(new Vector3(held[0], held[1], 0))).toBeLessThan(1e-12);
        }
    });

    it('holding the outside works the same way', () => {
        const p = plan(60, { ground: 'outside' });
        expect(p.side(flatAt(1.5, 0.5))).toBe(1);
        expect(p.side(flatAt(0.5, 0.5))).toBe(2);
        const held = flatAt(1, 0.5);
        expect(p.map(held)!.distanceTo(new Vector3(held[0], held[1], 0))).toBeLessThan(1e-12);
        expect(p.map(flatAt(0.5, 0.5))!.z).toBeLessThan(0);
    });

    it('refuses a fold that would wrap the arc, a flat fold and a fold of 180°', () => {
        const wraps = planArcCreaseFold({ ...base, sweepAngle: rad(300), foldDegrees: 120 });
        expect(wraps.ok === false && wraps.reason).toBe('arc-wraps');
        for (const f of [0, 180, -180]) {
            const r = planArcCreaseFold({ ...base, foldDegrees: f });
            expect(r.ok === false && r.reason).toBe('fold-out-of-range');
        }
    });

    it('a point outside the arc\'s span has no side', () => {
        expect(plan(60).side(flatAt(1, 1.5))).toBeNull();
    });
});

describe('planGraphCreaseFold — a drawn crease folds to two mirrored cylinders', () => {
    // An S-shaped crease across a 2 × 2 sheet, x from 0 to 2, rulings along y.
    const S: Cubic2 = [[0, 0], [0.7, 0.45], [1.3, -0.45], [2, 0]];
    const tol = 1e-6 * Math.hypot(2, 2);
    const plan = (foldDegrees: number, crease: readonly Cubic2[] = [S], extra: object = {}): GraphCreaseFold => {
        const p = planGraphCreaseFold({ crease, foldDegrees, tolerance: tol, rulingDirection: [0, 1], ...extra });
        if (!p.ok) throw new Error(`${p.reason} ${p.detail ?? ''}`);
        return p;
    };
    const onCrease = (t: number): Vec2 => {
        const s = 1 - t;
        return [0, 1].map((i) => s * s * s * S[0][i] + 3 * s * s * t * S[1][i] + 3 * s * t * t * S[2][i] + t * t * t * S[3][i]) as unknown as Vec2;
    };

    it.each([15, 60, 110, -60])('fold %s°: within tolerance, each side a developable ruled face between cubic rails', (fold) => {
        const p = plan(fold);
        expect(p.deviation).toBeLessThanOrEqual(tol);
        for (let k = 0; k < p.knots.length - 1; k++) {
            const crease = p.creasePiece(k);
            const width = p.knots[k + 1] - p.knots[k];
            const s1 = developsTo(p.crossRail(k, -1, 1), crease);
            const s2 = developsTo(crease, p.crossRail(k, 1, 2));
            expect(s1.a).toBeCloseTo(width, 5);
            expect(s2.b).toBeCloseTo(width, 5);
        }
    });

    it('the drawn crease, folded from either side, lies on the folded crease', () => {
        const p = plan(70);
        const samples: Vector3[] = [];
        for (let k = 0; k < p.knots.length - 1; k++) for (let i = 0; i <= 64; i++) samples.push(railPoint(p.creasePiece(k), i / 64));
        for (const t of [0.05, 0.3, 0.5, 0.71, 0.95]) {
            const c = onCrease(t);
            for (const dy of [-1e-9, 1e-9]) {
                const q = p.map([c[0], c[1] + dy])!;
                const near = Math.min(...samples.map((s) => s.distanceTo(q)));
                expect(near).toBeLessThan(2e-3); // sample spacing; exact check below
            }
        }
        // Exact: a crease piece's point is where its ruling meets the mirror plane on both sides.
        const k = 3, u = 0.4;
        const x = railPoint(p.creasePiece(k), u);
        const side1 = railPoint(p.crossRail(k, -1, 1), u), side2 = railPoint(p.crossRail(k, 1, 2), u);
        // x lies on the ruling of side 1 and on the ruling of side 2 (collinear triples).
        const on = (a: Vector3, b: Vector3, q: Vector3) => b.clone().sub(a).cross(q.clone().sub(a)).length();
        expect(on(side1, railPoint(p.crossRail(k, 1, 1), u), x)).toBeLessThan(1e-12);
        expect(on(side2, railPoint(p.crossRail(k, -1, 2), u), x)).toBeLessThan(1e-12);
    });

    it('folds by the asked angle at the reference point, mountain for positive, and holds the ground there', () => {
        for (const fold of [30, -30, 100]) {
            const p = plan(fold);
            const c = onCrease(0.5);
            expect(deg(foldAcross(p.map, c, [0, 1], 1e-5))).toBeCloseTo(Math.abs(fold), 1);
            expect(p.foldRange[0]).toBeLessThanOrEqual(Math.abs(fold) + 1e-9);
            expect(p.foldRange[1]).toBeGreaterThanOrEqual(Math.abs(fold) - 1e-9);
            const far = p.map([1, 0.9])!;
            expect(Math.sign(far.z)).toBe(fold > 0 ? -1 : 1);
            // Held exactly along the reference ruling on the ground side; the crease itself within the fit.
            expect(p.map([c[0], c[1] - 0.5])!.distanceTo(new Vector3(c[0], c[1] - 0.5, 0))).toBeLessThan(1e-12);
            expect(p.map(c)!.distanceTo(new Vector3(c[0], c[1], 0))).toBeLessThan(2 * tol);
        }
    });

    it('keeps lengths: along a ruling exactly, across rulings to the fit', () => {
        const p = plan(80);
        for (const x of [0.2, 1.1, 1.9]) {
            const a = p.map([x, -1])!, b = p.map([x, -0.5])!;
            expect(a.distanceTo(b)).toBeCloseTo(0.5, 12);
            const q = p.map([x, 0.8])!, r = p.map([x, 1])!;
            expect(q.distanceTo(r)).toBeCloseTo(0.2, 12);
        }
        // Across: the rail of the sheet's edge y = −1 is as long as the sheet is wide.
        let len = 0;
        for (let k = 0; k < p.knots.length - 1; k++) len += developsTo(p.crossRail(k, -1, 1), p.crossRail(k, -1.5, 1)).a;
        expect(len).toBeCloseTo(2, 5);
    });

    it('a default ruling direction is square to the chord, with the ground on the chord\'s right', () => {
        const p = planGraphCreaseFold({ crease: [S], foldDegrees: 45, tolerance: tol });
        expect(p.ok).toBe(true);
        if (!p.ok) return;
        expect(p.d[0]).toBeCloseTo(0, 12);
        expect(p.d[1]).toBeCloseTo(1, 12);
        expect(p.side([1, -0.8])).toBe(1);
        expect(p.side([1, 0.8])).toBe(2);
    });

    it('takes a tangent-continuous chain of cubics', () => {
        const a: Cubic2 = [[0, 0], [0.4, 0.3], [0.7, 0.3], [1, 0.2]];
        const b: Cubic2 = [[1, 0.2], [1.3, 0.1], [1.6, -0.2], [2, 0]];
        const p = plan(50, [a, b]);
        expect(p.deviation).toBeLessThanOrEqual(tol);
        expect(p.knots[0]).toBe(0);
        expect(p.knots).toContain(1);
    });

    it('refuses a crease that is not a graph across the rulings, a corner, and a fold too far for its slope', () => {
        const hook: Cubic2 = [[0, 0], [2.5, 0.5], [-0.5, 1], [2, 1.2]];
        const notGraph = planGraphCreaseFold({ crease: [hook], foldDegrees: 40, tolerance: tol, rulingDirection: [0, 1] });
        expect(notGraph.ok === false && notGraph.reason).toBe('crease-not-graph');
        const a: Cubic2 = [[0, 0], [0.3, 0.3], [0.7, 0.3], [1, 0.2]];
        const b: Cubic2 = [[1, 0.2], [1.3, 0.5], [1.6, -0.2], [2, 0]];
        const corner = planGraphCreaseFold({ crease: [a, b], foldDegrees: 40, tolerance: tol, rulingDirection: [0, 1] });
        expect(corner.ok === false && corner.reason).toBe('crease-corner');
        const steep = planGraphCreaseFold({ crease: [S], foldDegrees: 170, tolerance: tol, rulingDirection: [0, 1] });
        expect(steep.ok === false && steep.reason).toBe('too-steep');
        const flat = planGraphCreaseFold({ crease: [S], foldDegrees: 0, tolerance: tol });
        expect(flat.ok === false && flat.reason).toBe('fold-out-of-range');
    });

    it('a straight crease folds as a hinge: no bending, the fold the same everywhere', () => {
        const p = plan(90, [[[0, 0], [2 / 3, 0], [4 / 3, 0], [2, 0]]]);
        expect(p.foldRange[0]).toBeCloseTo(90, 9);
        expect(p.foldRange[1]).toBeCloseTo(90, 9);
        expect(p.map([0.3, -0.7])!.z).toBeCloseTo(0, 9);
        const q = p.map([0.3, 0.7])!;
        expect(Math.abs(q.z)).toBeCloseTo(0.7, 9);
    });
});
