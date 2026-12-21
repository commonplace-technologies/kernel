/**
 * ADR-117 D2 / D6 — the Coons net: its boundaries are the four sides
 * exactly, its weights are those the ADR derives, and the frame classes
 * of the D6 table come back as the surfaces the table names (the test the
 * 2026-10-23 amendment says is owed).
 */
import { describe, it, expect } from 'vitest';
import { Vector3 } from './linear';
import type { ArcCurve, RationalBezierCubic } from '../half-edge/EdgeCurve';
import { LINE_CURVE } from '../half-edge/EdgeCurve';
import {
    coonsCenter,
    coonsNet,
    sideAsRationalCubic,
    splitCoonsFrame,
    splitRationalCubicAt,
    standardForm,
    translationNet,
    widerPair,
    type CoonsFrame,
    type CoonsNet,
} from './CoonsPatch';
import { pointOnRationalBezier } from './RationalBezierMath';
import { pointOnRationalBezierBicubic } from './RationalBezierSurfaceMath';
import { pointOnArc } from './ArcMath';

const v = (x: number, y: number, z: number) => new Vector3(x, y, z);
const S = (net: CoonsNet, u: number, w: number) =>
    pointOnRationalBezierBicubic({ type: 'rational-bezier-bicubic', controls: net.controls, weights: net.weights }, u, w);
const bez = (p0: Vector3, p1: Vector3, p2: Vector3, p3: Vector3): RationalBezierCubic => ({ type: 'rational-bezier-cubic', controls: [p0, p1, p2, p3], weights: [1, 1, 1, 1] });
const side = (c: Parameters<typeof sideAsRationalCubic>[0], a: Vector3, b: Vector3): RationalBezierCubic => {
    const r = sideAsRationalCubic(c, a, b);
    if (typeof r === 'string') throw new Error(r);
    return r;
};
const net = (f: CoonsFrame): CoonsNet => {
    const r = coonsNet(f);
    if (r.kind !== 'net') throw new Error(r.reason);
    return r.net;
};
const T = [0, 0.13, 0.5, 0.77, 1];

/** An arc from `a` to `b` in the plane of `a`, `b` and `up`, bulging toward `up` by angle `theta`. */
function arcBetween(a: Vector3, b: Vector3, up: Vector3, theta: number): ArcCurve {
    const chord = b.clone().sub(a);
    const half = chord.length() / 2;
    const r = half / Math.sin(theta / 2);
    const mid = a.clone().add(b).multiplyScalar(0.5);
    const inPlaneUp = up.clone().sub(chord.clone().multiplyScalar(up.dot(chord) / chord.lengthSq())).normalize();
    const center = mid.clone().addScaledVector(inPlaneUp, -r * Math.cos(theta / 2));
    const refAxis = a.clone().sub(center).normalize();
    const normal = refAxis.clone().cross(b.clone().sub(center).normalize()).normalize();
    return { type: 'arc', center, normal, radius: r, startAngle: 0, sweepAngle: theta, refAxis };
}

describe('the Coons net (ADR-117 D2)', () => {
    it('a frame of four cubic Béziers: the boundaries are the sides exactly', () => {
        const p00 = v(0, 0, 0), p10 = v(3, 0, 0.5), p01 = v(0, 3, -0.2), p11 = v(3, 3, 1);
        const f: CoonsFrame = {
            bottom: bez(p00, v(1, -0.5, 1), v(2, 0.4, -1), p10),
            right: bez(p10, v(3.6, 1, 0.2), v(2.5, 2, 1.5), p11),
            top: bez(p01, v(1, 3.3, 0.8), v(2, 2.7, 0), p11),
            left: bez(p00, v(-0.4, 1, 0.5), v(0.3, 2, -1), p01),
        };
        const n = net(f);
        for (const t of T) {
            expect(S(n, t, 0).distanceTo(pointOnRationalBezier(f.bottom, t))).toBeLessThan(1e-12);
            expect(S(n, t, 1).distanceTo(pointOnRationalBezier(f.top, t))).toBeLessThan(1e-12);
            expect(S(n, 0, t).distanceTo(pointOnRationalBezier(f.left, t))).toBeLessThan(1e-12);
            expect(S(n, 1, t).distanceTo(pointOnRationalBezier(f.right, t))).toBeLessThan(1e-12);
        }
        expect(n.weights.every((w) => w === 1)).toBe(true);
    });

    it('four arc sides of 90°: the boundaries are the arcs, the inner weight is 2q − 1', () => {
        const p00 = v(0, 0, 0), p10 = v(2, 0, 0), p01 = v(0, 2, 0), p11 = v(2, 2, 0);
        const up = v(0, 0, 1);
        const theta = Math.PI / 2;
        const arcs = {
            bottom: arcBetween(p00, p10, up, theta), right: arcBetween(p10, p11, up, theta),
            top: arcBetween(p01, p11, up, theta), left: arcBetween(p00, p01, up, theta),
        };
        const f: CoonsFrame = {
            bottom: side(arcs.bottom, p00, p10), right: side(arcs.right, p10, p11),
            top: side(arcs.top, p01, p11), left: side(arcs.left, p00, p01),
        };
        const n = net(f);
        // Each boundary is on its arc: at its own radius from its center, in its plane.
        for (const t of T) {
            for (const [p, a] of [[S(n, t, 0), arcs.bottom], [S(n, t, 1), arcs.top], [S(n, 0, t), arcs.left], [S(n, 1, t), arcs.right]] as const) {
                expect(Math.abs(p.distanceTo(a.center) - a.radius)).toBeLessThan(1e-12);
                expect(Math.abs(p.clone().sub(a.center).dot(a.normal))).toBeLessThan(1e-12);
            }
        }
        const q = (1 + 2 * Math.cos(theta / 2)) / 3;
        expect(n.weights[1 * 4 + 1]).toBeCloseTo(2 * q - 1, 12);
        expect(n.weights[0]).toBe(1);
        // And the arc's midpoint is reached (the side is the whole arc, not a chord of it).
        expect(S(n, 0.5, 0).distanceTo(pointOnArc(arcs.bottom, 0.5))).toBeLessThan(1e-12);
    });

    it('arc sides of 160° have no patch: an inner weight is not positive', () => {
        const p00 = v(0, 0, 0), p10 = v(2, 0, 0), p01 = v(0, 2, 0), p11 = v(2, 2, 0);
        const up = v(0, 0, 1), theta = (160 * Math.PI) / 180;
        const r = coonsNet({
            bottom: side(arcBetween(p00, p10, up, theta), p00, p10), right: side(arcBetween(p10, p11, up, theta), p10, p11),
            top: side(arcBetween(p01, p11, up, theta), p01, p11), left: side(arcBetween(p00, p01, up, theta), p00, p01),
        });
        expect(r).toEqual({ kind: 'refused', reason: 'weight-not-positive' });
    });

    it('refuses an arc of a half-turn and sides that do not meet', () => {
        const a = v(0, 0, 0), b = v(2, 0, 0);
        expect(sideAsRationalCubic(arcBetween(a, b, v(0, 0, 1), Math.PI), a, b)).toBe('arc-too-wide');
        const l = (p: Vector3, q: Vector3) => side(LINE_CURVE, p, q);
        expect(coonsNet({ bottom: l(a, b), right: l(b, v(2, 2, 0)), top: l(v(0, 2, 0), v(2, 2, 0)), left: l(a, v(0, 2.5, 0)) }))
            .toEqual({ kind: 'refused', reason: 'corners-do-not-meet' });
    });

    it('a side given against its edge is turned to run from the corner it starts at', () => {
        const a = v(0, 0, 0), b = v(3, 0, 0);
        const c = side({ type: 'bezier-cubic', controls: [b.clone(), v(2, 1, 0), v(1, 1, 0), a.clone()] }, a, b);
        expect(c.controls[0].equals(a)).toBe(true);
        expect(c.controls[3].equals(b)).toBe(true);
    });

    it('standard form keeps the image and makes the end weights 1', () => {
        const c: RationalBezierCubic = { type: 'rational-bezier-cubic', controls: [v(0, 0, 0), v(1, 2, 0), v(2, 2, 1), v(3, 0, 0)], weights: [2, 0.7, 1.3, 0.5] };
        const s = standardForm(c);
        expect(s.weights[0]).toBe(1);
        expect(s.weights[3]).toBeCloseTo(1, 14);
        // Same image: each point of one is a point of the other (the parameter moves).
        for (const t of T) {
            const p = pointOnRationalBezier(s, t);
            let best = Infinity;
            for (let k = 0; k <= 20000; k++) best = Math.min(best, p.distanceTo(pointOnRationalBezier(c, k / 20000)));
            expect(best).toBeLessThan(1e-3);
        }
    });
});

describe('the D6 frame classes', () => {
    it('a planar frame fills flat', () => {
        const p00 = v(0, 0, 0), p10 = v(3, 0, 0), p01 = v(0, 2, 0), p11 = v(3, 2, 0);
        const n = net({
            bottom: bez(p00, v(1, -0.5, 0), v(2, 0.5, 0), p10), right: side(LINE_CURVE, p10, p11),
            top: bez(p01, v(1, 2.4, 0), v(2, 1.8, 0), p11), left: side(LINE_CURVE, p00, p01),
        });
        for (const s of T) for (const t of T) expect(Math.abs(S(n, s, t).z)).toBeLessThan(1e-12);
    });

    it('two straight opposite sides: the ruled surface between the other two (rational sides too)', () => {
        const p00 = v(0, 0, 0), p10 = v(3, 0, 0), p01 = v(0.5, 0, 2), p11 = v(2.5, 0.4, 2.2);
        const bottom = side(arcBetween(p00, p10, v(0, 1, 0), Math.PI / 2), p00, p10);
        const top = bez(p01, v(1, 1.5, 2.6), v(2, -1, 2.4), p11);
        const n = net({ bottom, top, left: side(LINE_CURVE, p00, p01), right: side(LINE_CURVE, p10, p11) });
        const b = standardForm(bottom), t = standardForm(top);
        // Each `u` line of the patch is the straight ruling from the bottom side to the top.
        for (const s of T) {
            const a = pointOnRationalBezier(b, s), c = pointOnRationalBezier(t, s);
            const dir = c.clone().sub(a).normalize();
            for (const w of T) {
                const p = S(n, s, w).sub(a);
                expect(p.clone().sub(dir.clone().multiplyScalar(p.dot(dir))).length()).toBeLessThan(1e-12);
            }
        }
    });

    it('opposite sides translates of each other: the translation surface, for polynomial sides', () => {
        const p00 = v(0, 0, 0);
        const a = bez(p00, v(1, 0.5, 0.8), v(2, -0.3, -0.4), v(3, 0, 0.2));
        const bLeft = bez(p00, v(0.3, 1, 0.6), v(-0.2, 2, -0.5), v(0, 3, 0.1));
        const tA = bLeft.controls[3].clone(), tB = a.controls[3].clone();
        const shift = (c: RationalBezierCubic, d: Vector3) => {
            const [p0, p1, p2, p3] = c.controls.map((p) => p.clone().add(d));
            return bez(p0, p1, p2, p3);
        };
        const n = net({ bottom: a, top: shift(a, tA), left: bLeft, right: shift(bLeft, tB) });
        for (const s of T) {
            for (const w of T) {
                const want = pointOnRationalBezier(a, s).add(pointOnRationalBezier(bLeft, w));
                expect(S(n, s, w).distanceTo(want)).toBeLessThan(1e-12);
            }
        }
    });

    it('opposite sides translates with arc sides: the Coons blend is not the translation surface; translationNet is', () => {
        // Bottom and top a 90° arc and its translate up z; left and right a
        // 60° arc and its translate along x. The translation surface would be
        // a(u) + b(v) − P00; the homogeneous Coons blend of rational sides is
        // not, because the sides' weights do not cancel in its interior.
        const p00 = v(0, 0, 0), p10 = v(2, 0, 0);
        const a = side(arcBetween(p00, p10, v(0, 1, 0), Math.PI / 2), p00, p10);
        const p01 = v(0, 0, 2);
        const bArc = side(arcBetween(p00, p01, v(-1, 0, 0), Math.PI / 3), p00, p01);
        const shift = (c: RationalBezierCubic, d: Vector3): RationalBezierCubic => {
            const [p0, p1, p2, p3] = c.controls.map((p) => p.clone().add(d));
            return { ...c, controls: [p0, p1, p2, p3] };
        };
        const n = net({ bottom: a, top: shift(a, p01), left: bArc, right: shift(bArc, p10) });
        const sa = standardForm(a), sb = standardForm(bArc);
        let worst = 0;
        for (const s of T) for (const w of T) {
            worst = Math.max(worst, S(n, s, w).distanceTo(pointOnRationalBezier(sa, s).add(pointOnRationalBezier(sb, w))));
        }
        // Exact on the boundary, off it inside.
        expect(worst).toBeGreaterThan(1e-3);
        expect(worst).toBeLessThan(0.1);

        // The tensor-product net is that surface exactly, with the same four sides.
        const t = translationNet(a, bArc);
        for (const s of T) for (const w of T) {
            expect(S(t, s, w).distanceTo(pointOnRationalBezier(sa, s).add(pointOnRationalBezier(sb, w)))).toBeLessThan(1e-12);
        }
        for (const s of T) {
            expect(S(t, s, 0).distanceTo(pointOnRationalBezier(sa, s))).toBeLessThan(1e-12);
            expect(S(t, s, 1).distanceTo(pointOnRationalBezier(sa, s).add(p01))).toBeLessThan(1e-12);
            expect(S(t, 0, s).distanceTo(pointOnRationalBezier(sb, s))).toBeLessThan(1e-12);
            expect(S(t, 1, s).distanceTo(pointOnRationalBezier(sb, s).add(p10))).toBeLessThan(1e-12);
        }
        expect(t.weights.every((w) => w > 0)).toBe(true);
    });
});

describe('the guided split (ADR-117 D2, option A)', () => {
    const p00 = v(0, 0, 0), p10 = v(2, 0, 0.3), p01 = v(0, 2, -0.2), p11 = v(2, 2, 0.1);
    const up = v(0, 0, 1);
    const arcs = {
        bottom: arcBetween(p00, p10, up, (100 * Math.PI) / 180), right: arcBetween(p10, p11, up, (60 * Math.PI) / 180),
        top: arcBetween(p01, p11, up, (120 * Math.PI) / 180), left: arcBetween(p00, p01, up, (40 * Math.PI) / 180),
    };
    const frame: CoonsFrame = {
        bottom: side(arcs.bottom, p00, p10), right: side(arcs.right, p10, p11),
        top: side(arcs.top, p01, p11), left: side(arcs.left, p00, p01),
    };

    it('a rational cubic split at t is the curve: each half runs over its part of the arc', () => {
        const [a, b] = splitRationalCubicAt(frame.bottom, 0.5);
        for (const t of T) {
            expect(pointOnRationalBezier(a, t).distanceTo(pointOnRationalBezier(frame.bottom, t / 2))).toBeLessThan(1e-12);
            expect(pointOnRationalBezier(b, t).distanceTo(pointOnRationalBezier(frame.bottom, 0.5 + t / 2))).toBeLessThan(1e-12);
        }
        // The arc's rational cubic is symmetric, so t = ½ is the arc's midpoint.
        expect(pointOnRationalBezier(a, 1).distanceTo(pointOnArc(arcs.bottom, 0.5))).toBeLessThan(1e-12);
    });

    it('the Coons center is the Cartesian blend at (½, ½): the polynomial fill\'s center', () => {
        const q00 = v(0, 0, 0), q10 = v(3, 0, 0.5), q01 = v(0, 3, -0.2), q11 = v(3, 3, 1);
        const f: CoonsFrame = {
            bottom: bez(q00, v(1, -0.5, 1), v(2, 0.4, -1), q10),
            right: bez(q10, v(3.6, 1, 0.2), v(2.5, 2, 1.5), q11),
            top: bez(q01, v(1, 3.3, 0.8), v(2, 2.7, 0), q11),
            left: bez(q00, v(-0.4, 1, 0.5), v(0.3, 2, -1), q01),
        };
        expect(coonsCenter(f).distanceTo(S(net(f), 0.5, 0.5))).toBeLessThan(1e-12);
        // With arc sides the rational fill's middle moves off it; the center is still defined.
        expect(Number.isFinite(coonsCenter(frame).length())).toBe(true);
    });

    it('splits the wider pair across an arc through both midpoints and the center; the halves fill to the frame', () => {
        expect(widerPair(frame)).toBe('u');
        const split = splitCoonsFrame(frame, 'u');
        if (typeof split === 'string') throw new Error(split);
        expect(split.divider.type).toBe('arc');
        if (split.divider.type !== 'arc') return;
        const d = split.divider;
        const center = coonsCenter(frame);
        for (const p of [split.from, center, split.to]) expect(Math.abs(p.distanceTo(d.center) - d.radius)).toBeLessThan(1e-12);
        expect(split.from.distanceTo(pointOnArc(arcs.bottom, 0.5))).toBeLessThan(1e-12);
        expect(split.to.distanceTo(pointOnArc(arcs.top, 0.5))).toBeLessThan(1e-12);
        const [left, right] = split.halves.map(net);
        for (const t of T) {
            // Each half's sides are on the frame's arcs (its net reparametrizes them).
            const onCircle = (p: Vector3, arc: ArcCurve) => Math.max(Math.abs(p.distanceTo(arc.center) - arc.radius), Math.abs(p.clone().sub(arc.center).dot(arc.normal)));
            expect(onCircle(S(left, t, 0), arcs.bottom)).toBeLessThan(1e-12);
            expect(onCircle(S(right, t, 1), arcs.top)).toBeLessThan(1e-12);
            expect(onCircle(S(left, 1, t), d)).toBeLessThan(1e-12);
            // The halves meet along the divider exactly.
            expect(S(left, 1, t).distanceTo(S(right, 0, t))).toBeLessThan(1e-12);
        }
    });

    it('a divider through three points in line is a line', () => {
        const flat: CoonsFrame = {
            bottom: side(LINE_CURVE, v(0, 0, 0), v(2, 0, 0)), right: side(LINE_CURVE, v(2, 0, 0), v(2, 2, 0)),
            top: side(LINE_CURVE, v(0, 2, 0), v(2, 2, 0)), left: side(LINE_CURVE, v(0, 0, 0), v(0, 2, 0)),
        };
        const split = splitCoonsFrame(flat, 'v');
        if (typeof split === 'string') throw new Error(split);
        expect(split.divider.type).toBe('line');
        expect(split.from.distanceTo(v(0, 1, 0))).toBeLessThan(1e-12);
        expect(split.to.distanceTo(v(2, 1, 0))).toBeLessThan(1e-12);
    });
});

