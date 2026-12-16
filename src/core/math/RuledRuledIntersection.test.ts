/**
 * ADR-106 Phase 1 — the curve two rail-pair surfaces share.
 *
 * Ground truth is independent of the solver: a curve point is checked
 * against each surface's IMPLICIT equation (distance from a cylinder's
 * axis, a cone's radius at its height, a plane's equation), computed
 * here from the fixture's own numbers, never by asking the production
 * evaluator where the surface is. Every fixture runs in three frames:
 * axis-aligned, rotated and off-origin, and the same at building scale.
 */
import { describe, it, expect } from 'vitest';
import { Vector3 } from './linear';
import type { ArcCurve, BezierCurve } from '../half-edge/EdgeCurve';
import { type RailCurveValue, type RailPairValue, railPairPoint } from './RailPairSurface';
import {
    type RuledIntersectionBranch,
    type RuledIntersectionNode,
    type RuledIntersectionResult,
    meetRulings,
    prepareRuledPair,
    projectToRuledIntersection,
    ruledPairGradient,
    ruledPairResidual,
    traceRuledIntersection,
} from './RuledRuledIntersection';
import { evaluateRuledIntersectionSpan } from './RuledIntersectionSpan';

interface Frame {
    name: string;
    /** Model point → world. */
    P: (x: number, y: number, z: number) => Vector3;
    /** Model direction → world (unit length kept). */
    D: (x: number, y: number, z: number) => Vector3;
    /** Lengths are multiplied by this. */
    k: number;
    /** The size of the coordinates, for tolerances. */
    size: number;
}

function frame(name: string, k: number, angle: number, origin: Vector3): Frame {
    const axis = new Vector3(1, 2, 3).normalize();
    const D = (x: number, y: number, z: number): Vector3 => new Vector3(x, y, z).applyAxisAngle(axis, angle);
    return {
        name, k,
        P: (x, y, z) => D(x, y, z).multiplyScalar(k).add(origin),
        D,
        size: 10 * k + origin.length(),
    };
}

const FRAMES: Frame[] = [
    frame('axis-aligned', 1, 0, new Vector3(0, 0, 0)),
    frame('rotated, off-origin', 1, 0.7, new Vector3(40, -25, 12)),
    frame('building scale, rotated, off-origin', 25, 1.9, new Vector3(300, -200, 40)),
];

const seg = (a: Vector3, b: Vector3): RailCurveValue => ({ type: 'segment', a, b });

/** A circle of radius `r` about `center`, starting toward `ref`, turning about `normal`. */
function circle(center: Vector3, normal: Vector3, ref: Vector3, r: number): ArcCurve {
    return {
        type: 'arc', center, radius: r,
        normal: normal.clone().normalize(), refAxis: ref.clone().normalize(),
        startAngle: 0, sweepAngle: 2 * Math.PI,
    };
}

/** A solid of revolution's wall about a model axis, from `(base, r0)` to `(base + h·axis, r1)`. */
interface Wall {
    rails: RailPairValue;
    /** Distance of `p` from the wall, by its implicit equation. */
    off: (p: Vector3) => number;
}

function wall(
    f: Frame, base: [number, number, number], axis: [number, number, number], ref: [number, number, number],
    h: number, r0: number, r1 = r0,
): Wall {
    const b = f.P(...base);
    const a = f.D(...axis).normalize();
    // The reference direction, squared up against the axis.
    const x = f.D(...ref);
    x.addScaledVector(a, -x.dot(a)).normalize();
    const top = b.clone().addScaledVector(a, h * f.k);
    return {
        rails: { railA: circle(b, a, x, r0 * f.k), railB: circle(top, a, x, r1 * f.k) },
        off: (p) => {
            const w = p.clone().sub(b);
            const height = w.dot(a);
            const radial = w.addScaledVector(a, -height).length();
            const radiusHere = (r0 + (r1 - r0) * (height / (h * f.k))) * f.k;
            // Perpendicular distance to the cone's line, for a slope of (r1 − r0) / h.
            return Math.abs(radial - radiusHere) / Math.hypot(1, (r1 - r0) / h);
        },
    };
}

/** A flat rectangle through `c`, spanned by `ex` (half-width `a`) and `ey` (half-width `b`). */
function plate(f: Frame, c: [number, number, number], ex: [number, number, number], ey: [number, number, number], a: number, b: number): Wall {
    const C = f.P(...c);
    const X = f.D(...ex).normalize().multiplyScalar(a * f.k);
    const Y = f.D(...ey).normalize().multiplyScalar(b * f.k);
    const n = new Vector3().crossVectors(X, Y).normalize();
    const corner = (i: number, j: number): Vector3 => C.clone().addScaledVector(X, i).addScaledVector(Y, j);
    return {
        rails: { railA: seg(corner(-1, -1), corner(1, -1)), railB: seg(corner(-1, 1), corner(1, 1)) },
        off: (p) => Math.abs(p.clone().sub(C).dot(n)),
    };
}

function curves(r: RuledIntersectionResult): RuledIntersectionBranch[] {
    if (r.kind !== 'curves') throw new Error(`refused: ${r.reason} — ${r.message}`);
    return r.branches;
}

/** Every node, and three points inside every span. */
function samples(a: RailPairValue, b: RailPairValue, branch: RuledIntersectionBranch): RuledIntersectionNode[] {
    const pair = prepareRuledPair(a, b);
    const out: RuledIntersectionNode[] = [...branch.nodes];
    for (let k = 0; k + 1 < branch.nodes.length; k++) {
        for (const lambda of [0.25, 0.5, 0.75]) {
            const p = evaluateRuledIntersectionSpan(pair, branch, k, lambda);
            expect(p, `span ${k} at ${lambda}`).not.toBeNull();
            out.push(p!);
        }
    }
    return out;
}

function expectOnBoth(f: Frame, a: Wall, b: Wall, branch: RuledIntersectionBranch): void {
    const tol = 1e-11 * f.size;
    for (const p of samples(a.rails, b.rails, branch)) {
        expect(a.off(p.point)).toBeLessThan(tol);
        expect(b.off(p.point)).toBeLessThan(tol);
        expect(p.u).toBeGreaterThanOrEqual(0); expect(p.u).toBeLessThanOrEqual(1);
        expect(p.v).toBeGreaterThanOrEqual(0); expect(p.v).toBeLessThanOrEqual(1);
        expect(p.s).toBeGreaterThanOrEqual(0); expect(p.s).toBeLessThanOrEqual(1);
        expect(p.t).toBeGreaterThanOrEqual(0); expect(p.t).toBeLessThanOrEqual(1);
        // The stored parameters name that point on both surfaces.
        expect(railPairPoint(a.rails, p.u, p.v).distanceTo(p.point)).toBeLessThan(tol);
        expect(railPairPoint(b.rails, p.s, p.t).distanceTo(p.point)).toBeLessThan(tol);
    }
}

describe.each(FRAMES)('ruled ∩ ruled — $name', (f) => {
    const big = (): Wall => wall(f, [0, 0, -4], [0, 0, 1], [1, 0, 0], 8, 2);

    it('a plane through a cylinder is one closed ellipse, joined across the seam', () => {
        const tilt = Math.PI / 6;
        const sheet = plate(f, [0, 0, 0.3], [1, 0, 0], [0, Math.cos(tilt), -Math.sin(tilt)], 5, 5);
        for (const [a, b] of [[sheet, big()], [big(), sheet]] as const) {
            const branches = curves(traceRuledIntersection(a.rails, b.rails));
            expect(branches).toHaveLength(1);
            const [br] = branches;
            expect(br.kind).toBe('curve');
            expect(br.closed).toBe(true);
            expect(br.ends).toBeNull();
            // The loop runs once round the cylinder: it closes across the seam,
            // so its two end nodes are one point with ruling parameters 0 and 1.
            const [first, last] = [br.nodes[0], br.nodes[br.nodes.length - 1]];
            expect(Math.abs(a === sheet ? last.s - first.s : last.u - first.u)).toBe(1);
            expect(br.nodes[0].point.distanceTo(br.nodes[br.nodes.length - 1].point)).toBeLessThan(1e-11 * f.size);
            expectOnBoth(f, a, b, br);
            // The ellipse: semi-axes R and R / cos(tilt) about the axis point in the plane.
            const center = f.P(0, 0, 0.3);
            const radii = samples(a.rails, b.rails, br).map((p) => p.point.distanceTo(center));
            expect(Math.min(...radii) / f.k).toBeCloseTo(2, 3);
            expect(Math.max(...radii) / f.k).toBeCloseTo(2 / Math.cos(tilt), 3);
        }
    });

    it('a narrow strip through a cylinder leaves two arcs, each from one rail of the strip to the other', () => {
        const tilt = Math.PI / 6;
        const strip = plate(f, [0, 0, 0.3], [1, 0, 0], [0, Math.cos(tilt), -Math.sin(tilt)], 5, 1);
        const cyl = big();
        const branches = curves(traceRuledIntersection(strip.rails, cyl.rails));
        expect(branches).toHaveLength(2);
        for (const br of branches) {
            expect(br.closed).toBe(false);
            const ends = br.ends!.map((e) => (e.kind === 'rail' ? `${e.surface}${e.rail}` : 'ruling')).sort();
            expect(ends).toEqual(['0A', '0B']);
            // The end nodes sit exactly on the strip's rails.
            const first = br.nodes[0], last = br.nodes[br.nodes.length - 1];
            expect([first.v, last.v].sort()).toEqual([0, 1]);
            expectOnBoth(f, strip, cyl, br);
        }
    });

    it('a small cylinder through a large one is two closed loops, with turning points', () => {
        const small = wall(f, [-5, 0.3, 0.4], [1, 0, 0], [0, 1, 0], 10, 1);
        const cyl = big();
        const holds = new Set<string>();
        for (const [a, b] of [[cyl, small], [small, cyl]] as const) {
            const branches = curves(traceRuledIntersection(a.rails, b.rails));
            expect(branches).toHaveLength(2);
            for (const br of branches) {
                expect(br.closed).toBe(true);
                expectOnBoth(f, a, b, br);
                for (const h of br.hold) holds.add(h);
                // The loop goes once round the small cylinder and turns
                // back twice on the large one: the large cylinder's ruling
                // parameter rises and falls along it.
                const big1 = br.nodes.map((n) => (a === cyl ? n.u : n.s));
                let rises = 0, falls = 0;
                for (let k = 1; k < big1.length; k++) {
                    if (big1[k] > big1[k - 1]) rises++;
                    else if (big1[k] < big1[k - 1]) falls++;
                }
                expect(rises).toBeGreaterThan(5);
                expect(falls).toBeGreaterThan(5);
            }
        }
        // Each order follows the curve by the small cylinder's parameter:
        // `s` held in one, `u` in the other.
        expect(holds.has('u')).toBe(true);
        expect(holds.has('s')).toBe(true);
    });

    it('a cylinder through a frustum is two closed loops on the cone', () => {
        const cone = wall(f, [0, 0, -3], [0, 0, 1], [1, 0, 0], 6, 2.5, 1);
        const small = wall(f, [-5, 0.2, 0.5], [1, 0, 0], [0, 0, 1], 10, 0.6);
        const branches = curves(traceRuledIntersection(cone.rails, small.rails));
        expect(branches).toHaveLength(2);
        for (const br of branches) {
            expect(br.closed).toBe(true);
            expectOnBoth(f, cone, small, br);
        }
    });

    it('two twisted quads share one open curve, which agrees with the closed-form quadratic', () => {
        const q = (x: number, y: number, z: number): Vector3 => f.P(x, y, z);
        const h1: RailPairValue = { railA: seg(q(-2, -2, 0), q(2, -2, 1.2)), railB: seg(q(-2, 2, 1), q(2, 2, -0.6)) };
        const h2: RailPairValue = { railA: seg(q(-1.5, 0.3, -2), q(1.8, -0.4, -2)), railB: seg(q(-1.2, -1, 2.5), q(1.5, 1.6, 2.5)) };
        const branches = curves(traceRuledIntersection(h1, h2));
        expect(branches).toHaveLength(1);
        const [br] = branches;
        expect(br.closed).toBe(false);
        const pair = prepareRuledPair(h1, h2);
        const A = (s: RailPairValue, u: number): Vector3 => (s.railA as { a: Vector3; b: Vector3 }).a.clone().lerp((s.railA as { b: Vector3 }).b, u);
        const B = (s: RailPairValue, u: number): Vector3 => (s.railB as { a: Vector3; b: Vector3 }).a.clone().lerp((s.railB as { b: Vector3 }).b, u);
        for (const p of samples(h1, h2, br)) {
            expect(railPairPoint(h1, p.u, p.v).distanceTo(railPairPoint(h2, p.s, p.t))).toBeLessThan(1e-11 * f.size);
            // With straight rails `g(u, ·)` is a quadratic in `s`; `p.s` must be one of its roots.
            const a0 = A(h2, 0), a1 = A(h2, 1).sub(a0);
            const d0 = B(h2, 0).sub(A(h2, 0)), d1 = B(h2, 1).sub(A(h2, 1)).sub(d0);
            const P = A(h1, p.u), d = B(h1, p.u).sub(P), w = a0.clone().sub(P);
            const x0 = d.clone().cross(d0), x1 = d.clone().cross(d1);
            const c0 = w.dot(x0), c1 = w.dot(x1) + a1.dot(x0), c2 = a1.dot(x1);
            const disc = Math.sqrt(c1 * c1 - 4 * c2 * c0);
            const roots = [(-c1 + disc) / (2 * c2), (-c1 - disc) / (2 * c2)];
            expect(Math.min(...roots.map((r) => Math.abs(r - p.s)))).toBeLessThan(1e-9);
            expect(Math.abs(ruledPairResidual(pair, p.u, p.s))).toBeLessThan(1e-9 * f.size ** 3);
        }
        // Each end is named, and the named parameter is exactly on its bound.
        const ends = br.ends!;
        const tips = [br.nodes[0], br.nodes[br.nodes.length - 1]];
        ends.forEach((e, i) => {
            const n = tips[i];
            if (e.kind === 'rail') expect(e.surface === 0 ? n.v : n.t).toBe(e.rail === 'A' ? 0 : 1);
            else expect(e.surface === 0 ? n.u : n.s).toBe(e.at);
        });
    });

    it('a curve that reaches a rail exactly on a grid line is still one branch', () => {
        // The second sheet's ruling at 5/6 meets the first sheet's far
        // rail: a grid node of the trace sits ON that rail, at every
        // resolution. The clipped end must take that node's place; a
        // zero-length span after it cannot be followed, and used to leave
        // the trace unsettled for good.
        const q = (x: number, y: number, z: number): Vector3 => f.P(x, y, z);
        const sheet: RailPairValue = { railA: seg(q(-2, -2, 0), q(2, -2, 1.2)), railB: seg(q(-2, 2, 1), q(2, 2, -0.6)) };
        const across: RailPairValue = { railA: seg(q(-1.2, -3, -3), q(-1.5, 3, -3)), railB: seg(q(-0.9, -3, 3), q(-1.6, 3, 3)) };
        const branches = curves(traceRuledIntersection(sheet, across));
        expect(branches).toHaveLength(1);
        const [br] = branches;
        expect(br.ends!.map((e) => (e.kind === 'rail' ? `${e.surface}${e.rail}` : 'ruling')).sort()).toEqual(['0A', '0B']);
        expect([br.nodes[0].v, br.nodes[br.nodes.length - 1].v].sort()).toEqual([0, 1]);
        // No two consecutive nodes are the same point.
        for (let k = 0; k + 1 < br.nodes.length; k++) {
            expect(br.nodes[k].point.distanceTo(br.nodes[k + 1].point)).toBeGreaterThan(1e-9 * f.size);
        }
        for (const p of samples(sheet, across, br)) {
            expect(railPairPoint(sheet, p.u, p.v).distanceTo(railPairPoint(across, p.s, p.t))).toBeLessThan(1e-11 * f.size);
        }
    });

    it('a Bézier-railed wall through a skew cylinder: no closed form, same exactness', () => {
        const bz = (z: number): BezierCurve => ({
            type: 'bezier-cubic',
            controls: [f.P(-4, 1.2, z), f.P(-1, -3 + 0.2 * z, z), f.P(1, 3, z), f.P(4, -0.8, z)],
        });
        const sheet: RailPairValue = { railA: bz(-3), railB: bz(3) };
        const cyl = wall(f, [-5, 0.6, 0.3], [1, 0.15, 0.1], [0, 1, 0], 10, 1.3);
        const branches = curves(traceRuledIntersection(sheet, cyl.rails));
        expect(branches.length).toBeGreaterThan(0);
        for (const br of branches) {
            for (const p of samples(sheet, cyl.rails, br)) {
                expect(cyl.off(p.point)).toBeLessThan(1e-11 * f.size);
                expect(railPairPoint(sheet, p.u, p.v).distanceTo(p.point)).toBeLessThan(1e-11 * f.size);
            }
        }
    });

    it('walls extruded the same way meet along straight rulings (parallel rulings)', () => {
        const a = wall(f, [0, 0, 0], [0, 0, 1], [1, 0, 0], 4, 2);
        const b = wall(f, [2.5, 0, 1], [0, 0, 1], [0, 1, 0], 5, 1.5);
        const r = traceRuledIntersection(a.rails, b.rails);
        const branches = curves(r);
        expect(r.kind === 'curves' && r.resolution).toBe(0);
        expect(branches).toHaveLength(2);
        const up = f.D(0, 0, 1);
        for (const br of branches) {
            expect(br.kind).toBe('ruling');
            expect(br.hold).toEqual(['ruling']);
            const [lo, hi] = br.nodes;
            // From the second wall's base (z = 1) to the first wall's top (z = 4).
            expect(hi.point.clone().sub(lo.point).dot(up) / f.k).toBeCloseTo(3, 9);
            expect(hi.point.clone().sub(lo.point).cross(up).length()).toBeLessThan(1e-11 * f.size);
            expect(br.ends).toEqual([
                { kind: 'rail', surface: 1, rail: 'A' },
                { kind: 'rail', surface: 0, rail: 'B' },
            ]);
            expectOnBoth(f, a, b, br);
        }
    });

    it('two branches closer together than a coarse grid cell are found by the finer levels', () => {
        // A plate just under the top of a cylinder cuts it along two
        // rulings 1.2 / 96 apart in the cylinder's parameter, centered on
        // 25 / 96. Both fall inside one cell of the 48-cell grid, which
        // therefore sees no sign change and reports nothing; the 96- and
        // 192-cell grids both find the pair, and only then is it returned.
        const top = (2 * Math.PI * 25) / 96;
        const half = (2 * Math.PI * 0.6) / 96;
        const cyl = wall(f, [-5, 0, 0], [1, 0, 0], [0, Math.sin(top), Math.cos(top)], 10, 2);
        const sheet = plate(f, [0, 0, 2 * Math.cos(half)], [1, 0, 0], [0, 1, 0], 3, 3);
        const r = traceRuledIntersection(sheet.rails, cyl.rails);
        const branches = curves(r);
        expect(r.kind === 'curves' && r.resolution).toBe(192);
        expect(branches).toHaveLength(2);
        const along = f.D(1, 0, 0);
        for (const br of branches) {
            expect(br.closed).toBe(false);
            expect(br.ends).toEqual([
                { kind: 'end-ruling', surface: 0, at: 0 },
                { kind: 'end-ruling', surface: 0, at: 1 },
            ]);
            expectOnBoth(f, sheet, cyl, br);
            const run = br.nodes[br.nodes.length - 1].point.clone().sub(br.nodes[0].point);
            expect(run.dot(along) / f.k).toBeCloseTo(6, 9);
            expect(run.cross(along).length()).toBeLessThan(1e-11 * f.size);
        }
    });

    it('surfaces that do not meet give no branch', () => {
        const a = big();
        const b = wall(f, [9, 0, -4], [0, 0.2, 1], [1, 0, 0], 8, 1);
        expect(curves(traceRuledIntersection(a.rails, b.rails))).toEqual([]);
    });

    it('refuses the same surface twice: coincident-surfaces', () => {
        const a = big();
        const r = traceRuledIntersection(a.rails, big().rails);
        expect(r.kind).toBe('refused');
        if (r.kind === 'refused') expect(r.reason).toBe('coincident-surfaces');
    });

    it('refuses equal cylinders on crossing axes, where the curve crosses itself: near-tangent', () => {
        const a = big();
        const b = wall(f, [-5, 0, 0], [1, 0, 0], [0, 1, 0], 10, 2);
        const r = traceRuledIntersection(a.rails, b.rails);
        expect(r.kind).toBe('refused');
        if (r.kind !== 'refused') return;
        expect(r.reason).toBe('near-tangent');
        // The place it names is one of the two poles, where the cylinders touch.
        const poles = [f.P(0, 2, 0), f.P(0, -2, 0)];
        expect(Math.min(...poles.map((p) => p.distanceTo(r.at!))) / f.k).toBeLessThan(0.2);
    });

    it('is deterministic, and leaves its inputs as they were', () => {
        const small = wall(f, [-5, 0.3, 0.4], [1, 0, 0], [0, 1, 0], 10, 1);
        const cyl = big();
        const before = JSON.stringify([cyl.rails, small.rails]);
        const first = traceRuledIntersection(cyl.rails, small.rails);
        const second = traceRuledIntersection(cyl.rails, small.rails);
        expect(JSON.stringify(second)).toBe(JSON.stringify(first));
        expect(JSON.stringify([cyl.rails, small.rails])).toBe(before);
    });

    it('a span evaluates to its own nodes at its ends, and the same point every time', () => {
        const small = wall(f, [-5, 0.3, 0.4], [1, 0, 0], [0, 1, 0], 10, 1);
        const cyl = big();
        const pair = prepareRuledPair(cyl.rails, small.rails);
        const [br] = curves(traceRuledIntersection(cyl.rails, small.rails));
        for (const k of [0, 1, Math.floor(br.nodes.length / 2), br.nodes.length - 2]) {
            expect(evaluateRuledIntersectionSpan(pair, br, k, 0)!.point.distanceTo(br.nodes[k].point)).toBe(0);
            expect(evaluateRuledIntersectionSpan(pair, br, k, 1)!.point.distanceTo(br.nodes[k + 1].point)).toBe(0);
            const once = evaluateRuledIntersectionSpan(pair, br, k, 0.37)!;
            // Evaluate elsewhere in between: the answer must not depend on history.
            evaluateRuledIntersectionSpan(pair, br, (k + 3) % (br.nodes.length - 1), 0.9);
            const again = evaluateRuledIntersectionSpan(pair, br, k, 0.37)!;
            expect(again.point.equals(once.point)).toBe(true);
        }
        expect(evaluateRuledIntersectionSpan(pair, br, br.nodes.length - 1, 0.5)).toBeNull();
    });

    it('a point pushed off the curve projects back onto both surfaces', () => {
        const small = wall(f, [-5, 0.3, 0.4], [1, 0, 0], [0, 1, 0], 10, 1);
        const cyl = big();
        const pair = prepareRuledPair(cyl.rails, small.rails);
        const [br] = curves(traceRuledIntersection(cyl.rails, small.rails));
        const nudge = f.D(0.6, -0.5, 0.62).normalize().multiplyScalar(2e-3 * f.k);
        for (const k of [1, 5, 11, 17]) {
            const on = evaluateRuledIntersectionSpan(pair, br, k % (br.nodes.length - 1), 0.4)!;
            const back = projectToRuledIntersection(pair, on.point.clone().add(nudge), 0.1 * f.k);
            expect(back).not.toBeNull();
            expect(cyl.off(back!.point)).toBeLessThan(1e-11 * f.size);
            expect(small.off(back!.point)).toBeLessThan(1e-11 * f.size);
            expect(back!.point.distanceTo(on.point) / f.k).toBeLessThan(2e-2);
        }
        // Far from the curve there is nothing to project onto.
        expect(projectToRuledIntersection(pair, f.P(0, 0, 3.9), 0.1 * f.k)).toBeNull();
    });
});

describe('ruled ∩ ruled — the reduction itself', () => {
    const f = FRAMES[1];
    const a = wall(f, [0, 0, -4], [0, 0, 1], [1, 0, 0], 8, 2);
    const b = wall(f, [-5, 0.3, 0.4], [1, 0.1, 0], [0, 1, 0], 10, 1);
    const pair = prepareRuledPair(a.rails, b.rails);

    it('the gradient is the derivative of the residual', () => {
        const h = 1e-6;
        for (const [u, s] of [[0.13, 0.71], [0.5, 0.25], [0.82, 0.4]]) {
            const { gu, gs } = ruledPairGradient(pair, u, s);
            const nu = (ruledPairResidual(pair, u + h, s) - ruledPairResidual(pair, u - h, s)) / (2 * h);
            const ns = (ruledPairResidual(pair, u, s + h) - ruledPairResidual(pair, u, s - h)) / (2 * h);
            const size = Math.abs(gu) + Math.abs(gs);
            expect(Math.abs(gu - nu)).toBeLessThan(1e-6 * size);
            expect(Math.abs(gs - ns)).toBeLessThan(1e-6 * size);
        }
    });

    it('rulings that are parallel have no meeting point', () => {
        const up = wall(f, [3, 0, -4], [0, 0, 1], [1, 0, 0], 8, 1);
        const m = meetRulings(prepareRuledPair(a.rails, up.rails), 0.2, 0.6);
        expect(m.sinSq).toBeLessThan(1e-20);
        expect(Number.isNaN(m.v)).toBe(true);
        expect(Number.isNaN(m.t)).toBe(true);
        expect(prepareRuledPair(a.rails, up.rails).parallel).toBe(true);
        expect(pair.parallel).toBe(false);
        expect(pair.closed1 && pair.closed2).toBe(true);
    });
});
