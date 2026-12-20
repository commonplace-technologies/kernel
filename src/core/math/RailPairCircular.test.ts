import { describe, expect, it } from 'vitest';
import { Vector3 } from './linear';
import type { ArcCurve } from '../half-edge/EdgeCurve';
import { circularCoplanarRoot, circularRailPair } from './RailPairCircular';
import { projectToRailPair, projectToRailPairBySearch, railPairPoint, type RailPairValue } from './RailPairEval';

const arc = (center: Vector3, normal: Vector3, refAxis: Vector3, radius: number, startAngle: number, sweepAngle: number): ArcCurve =>
    ({ type: 'arc', center, normal, refAxis, radius, startAngle, sweepAngle });

/** A seeded generator: the cases are the same every run. */
function rng(seed: number): () => number {
    let x = seed >>> 0;
    return () => {
        x = (x * 1664525 + 1013904223) >>> 0;
        return x / 4294967296;
    };
}

function frame(r: () => number): { n: Vector3; e: Vector3; o: Vector3 } {
    const n = new Vector3(r() - 0.5, r() - 0.5, r() - 0.5).normalize();
    const t = Math.abs(n.x) < 0.9 ? new Vector3(1, 0, 0) : new Vector3(0, 1, 0);
    const e = t.sub(n.clone().multiplyScalar(t.dot(n))).normalize();
    return { n, e, o: new Vector3(r() * 10 - 5, r() * 10 - 5, r() * 10 - 5) };
}

/** Surfaces of every recognized shape, in random frames. */
function surfaces(): Array<{ name: string; s: RailPairValue; size: number }> {
    const r = rng(7);
    const out: Array<{ name: string; s: RailPairValue; size: number }> = [];
    for (let k = 0; k < 6; k++) {
        const { n, e, o } = frame(r);
        const R = 0.5 + 2 * r(), h = 0.5 + 3 * r();
        const top = o.clone().addScaledVector(n, h);
        const full = k % 2 === 0;
        const start = r() * 6, sweep = full ? 2 * Math.PI : 0.5 + 3 * r();
        out.push({ name: `cylinder ${k}`, size: R + h, s: { railA: arc(o, n, e, R, start, sweep), railB: arc(top, n.clone(), e.clone(), R, start, sweep) } });
        const R2 = 0.2 + 2 * r();
        out.push({ name: `frustum ${k}`, size: R + R2 + h, s: { railA: arc(o, n, e, R, start, sweep), railB: arc(top, n.clone(), e.clone(), R2, start, sweep) } });
        // The far rail written the other way round: normal reversed, angles negated.
        out.push({ name: `frustum flipped ${k}`, size: R + R2 + h, s: { railA: arc(o, n, e, R, start, sweep), railB: arc(top, n.clone().negate(), e.clone(), R2, -start, -sweep) } });
        out.push({ name: `cone ${k}`, size: R + h, s: { railA: arc(o, n, e, R, start, sweep), railB: { type: 'segment', a: top, b: top.clone() } } });
        out.push({ name: `cone apex first ${k}`, size: R + h, s: { railA: { type: 'segment', a: o.clone(), b: o.clone() }, railB: arc(top, n.clone(), e.clone(), R, start, sweep) } });
    }
    return out;
}

describe('RailPairCircular: closed-form projection on circular cylinders and cones', () => {
    it('recognizes every circular shape, and not a pair out of step or off the axis', () => {
        for (const { name, s } of surfaces()) expect(circularRailPair(s), name).not.toBeNull();
        const { s } = surfaces()[0];
        const a = s.railA as ArcCurve, b = s.railB as ArcCurve;
        expect(circularRailPair({ railA: a, railB: { ...b, startAngle: b.startAngle + 0.1 } })).toBeNull();
        expect(circularRailPair({ railA: a, railB: { ...b, center: b.center.clone().addScaledVector(a.refAxis, 0.01) } })).toBeNull();
        expect(circularRailPair({ railA: a, railB: { ...b, sweepAngle: b.sweepAngle * 0.9 } })).toBeNull();
        // Both rails one circle: no surface.
        expect(circularRailPair({ railA: a, railB: { ...a } })).toBeNull();
    });

    it('to the resolution, also takes a far rail off its ring by rounding of a far apex, and projects as the search does', () => {
        const r = rng(13);
        for (const { name, s, size } of surfaces()) {
            if (s.railA.type !== 'arc' || s.railB.type !== 'arc') continue;
            const b = s.railB;
            // Off the axis by 1e-11 of the size: past the recognizer's rounding band, far inside the resolution.
            const off: RailPairValue = { railA: s.railA, railB: { ...b, center: b.center.clone().addScaledVector(s.railA.refAxis, 1e-11 * size) } };
            expect(circularRailPair(off), name).toBeNull();
            expect(circularRailPair(off, 'resolution'), name).not.toBeNull();
            for (let i = 0; i < 20; i++) {
                const p = railPairPoint(off, r(), r()).addScaledVector(new Vector3(r() - 0.5, r() - 0.5, r() - 0.5), 0.3 * size);
                const fast = projectToRailPair(off, p), slow = projectToRailPairBySearch(off, p);
                // Never farther than the search's foot, and its distance the stored rails' own, to the resolution.
                expect(fast.dist, `${name} #${i}`).toBeLessThanOrEqual(slow.dist + 1e-9 * size);
                expect(Math.abs(railPairPoint(off, fast.u, fast.v).distanceTo(p) - fast.dist), `${name} #${i}`).toBeLessThan(1e-9 * size);
            }
            // Off by a thousandth: not the frame rail's surface to the resolution.
            expect(circularRailPair({ railA: s.railA, railB: { ...b, center: b.center.clone().addScaledVector(s.railA.refAxis, 1e-3 * size) } }, 'resolution'), name).toBeNull();
        }
    });

    it('finds the foot the general search finds, inside, outside and beyond the patch', () => {
        const r = rng(11);
        let n = 0;
        for (const { name, s, size } of surfaces()) {
            for (let i = 0; i < 200; i++) {
                const u = r() * 1.4 - 0.2, v = r() * 1.6 - 0.3;
                const base = railPairPoint(s, Math.min(1, Math.max(0, u)), Math.min(1, Math.max(0, v)));
                const p = base.add(new Vector3(r() - 0.5, r() - 0.5, r() - 0.5).multiplyScalar(size * r()));
                const fast = projectToRailPair(s, p), slow = projectToRailPairBySearch(s, p);
                // Never farther than the search's foot; the search may stop in a worse basin, never a better one.
                expect(fast.dist, `${name} #${i}`).toBeLessThanOrEqual(slow.dist + 1e-9 * size);
                expect(Math.abs(railPairPoint(s, fast.u, fast.v).distanceTo(p) - fast.dist), `${name} #${i}`).toBeLessThan(1e-13 * size);
                if (fast.dist > slow.dist - 1e-9 * size) n++;
            }
        }
        // Mostly the same foot; where not, the search stopped in a worse
        // basin (its 97-ruling sweep is a heuristic) and the closed form's
        // point, checked on the surface above, is nearer.
        expect(n).toBeGreaterThan(0.95 * surfaces().length * 200);
    });

    it('reads a point on the surface as on it, to rounding', () => {
        const r = rng(3);
        for (const { name, s, size } of surfaces()) {
            for (let i = 0; i < 100; i++) {
                const p = railPairPoint(s, r(), r());
                expect(projectToRailPair(s, p).dist, `${name} #${i}`).toBeLessThan(1e-14 * size);
            }
        }
    });

    it('on a closed band, a point at the seam takes the side `near` asks for', () => {
        const { s } = surfaces()[0];
        const p = railPairPoint(s, 0, 0.5);
        expect(projectToRailPair(s, p, { u: 0.99, v: 0.5 }).u).toBe(1);
        expect(projectToRailPair(s, p, { u: 0.01, v: 0.5 }).u).toBe(0);
    });
});

describe('RailPairCircular: the coplanar ruling in closed form', () => {
    /** `g` of `RuledRuledIntersection`, ruling `x` of `s` against the line `P + λ·D`. */
    const g = (s: RailPairValue, P: Vector3, D: Vector3, x: number): number => {
        const a = railPairPoint(s, x, 0), b = railPairPoint(s, x, 1);
        return a.clone().sub(P).dot(D.clone().cross(b.sub(a)));
    };

    it('finds the sign change of g in a bracket, to rounding', () => {
        const r = rng(19);
        let hits = 0, tries = 0;
        for (const { name, s, size } of surfaces()) {
            const m = circularRailPair(s)!;
            for (let i = 0; i < 200; i++) {
                const P = railPairPoint(s, r(), r()).add(new Vector3(r() - 0.5, r() - 0.5, r() - 0.5).multiplyScalar(size));
                const D = new Vector3(r() - 0.5, r() - 0.5, r() - 0.5).multiplyScalar(size);
                const lo = r() * 0.8, hi = lo + 0.02 + r() * 0.2;
                const fa = g(s, P, D, lo), fb = g(s, P, D, hi);
                if ((fa >= 0) === (fb >= 0)) continue;
                tries++;
                const x = circularCoplanarRoot(m, P, D, lo, hi);
                if (x === null) continue;
                hits++;
                expect(x, `${name} #${i}`).toBeGreaterThanOrEqual(lo);
                expect(x, `${name} #${i}`).toBeLessThanOrEqual(hi);
                // A root: |g| within rounding of its terms' size.
                const scaleG = size * D.length() * size * 4;
                expect(Math.abs(g(s, P, D, x)), `${name} #${i}`).toBeLessThan(1e-12 * scaleG);
            }
        }
        expect(tries).toBeGreaterThan(100);
        // Only near-tangent lines are left to the iterative solve.
        expect(hits).toBeGreaterThan(0.98 * tries);
    });
});
