/**
 * ADR-026 Phase 4c slice 4c-1 — RuledDevelopment property tests.
 *
 * Every fixture is built in a local frame (axis, seam direction, origin)
 * and run in three frames — the canonical axis-aligned one, a tilted +
 * plan-rotated + translated one, and a second arbitrary one — and at
 * three scales (R = 0.01, R = 5, R = 20–50). The surface `S(u, v)` the
 * tests measure against is evaluated with `ArcMath.pointOnArc`, NOT the
 * module's own rail evaluator, and the closed-form geodesics are read
 * off 3D positions, not off `D`.
 */
import { describe, expect, it } from 'vitest';
import { Vector3 } from './linear';
import type { ArcCurve } from '../half-edge/EdgeCurve';
import { pointOnArc } from './ArcMath';
import { TOLERANCES } from './KernelTolerances';
import {
    DEVELOPMENT_REL,
    canonicalU,
    checkDiscAdmissible,
    classifyDevelopment,
    classifyDevelopmentCached,
    developPoint,
    developedPartials,
    reverseArc,
    undevelopPoint,
    type ConicalDevelopment,
    type CylindricalDevelopment,
    type DevelopmentRails,
    type RuledDevelopment,
} from './RuledDevelopment';

// ─── Deterministic RNG ──────────────────────────────────────────

function rng(seed: number): () => number {
    let s = seed >>> 0;
    return () => {
        s = (s + 0x6d2b79f5) >>> 0;
        let t = s;
        t = Math.imul(t ^ (t >>> 15), t | 1);
        t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
        return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
}

// ─── Frames ─────────────────────────────────────────────────────

interface Frame {
    name: string;
    origin: Vector3;
    axis: Vector3; // unit, the cylinder / cone axis
    x: Vector3; // unit ⟂ axis: angle-0 direction of the seam
    y: Vector3; // axis × x
}

function makeFrame(name: string, origin: Vector3, axisRaw: Vector3, seamRaw: Vector3): Frame {
    const axis = axisRaw.clone().normalize();
    const x = seamRaw.clone().addScaledVector(axis, -seamRaw.dot(axis)).normalize();
    const y = new Vector3().crossVectors(axis, x);
    return { name, origin, axis, x, y };
}

/** Frames, with the translation scaled by the fixture's size `s`. */
function frames(s: number): Frame[] {
    return [
        makeFrame('axis-aligned', new Vector3(0, 0, 0), new Vector3(0, 0, 1), new Vector3(1, 0, 0)),
        makeFrame(
            'tilted + plan-rotated + off-origin',
            new Vector3(7.3 * s, -4.1 * s, 2.9 * s),
            new Vector3(0.31, -0.52, 0.8),
            new Vector3(Math.cos(1.1), Math.sin(1.1), 0.2),
        ),
        makeFrame(
            'near-horizontal axis, seam at 250°',
            new Vector3(-3.3 * s, 11.7 * s, -6.2 * s),
            new Vector3(0.97, 0.12, -0.21),
            new Vector3(Math.cos(4.36), 0.4, Math.sin(4.36)),
        ),
    ];
}

/** A circle arc of radius r in the frame's plane at axial height z. */
function frameArc(
    f: Frame,
    r: number,
    z: number,
    start: number,
    sweep: number,
    opts: { flipNormal?: boolean; centerOffset?: Vector3; tilt?: number } = {},
): ArcCurve {
    let normal = f.axis.clone();
    let refAxis = f.x.clone();
    if (opts.tilt) {
        // Tilt the circle's plane about the frame's y axis.
        const c = Math.cos(opts.tilt);
        const s = Math.sin(opts.tilt);
        normal = f.axis.clone().multiplyScalar(c).addScaledVector(f.x, s);
        refAxis = f.x.clone().multiplyScalar(c).addScaledVector(f.axis, -s);
    }
    const center = f.origin.clone().addScaledVector(f.axis, z);
    if (opts.centerOffset) center.add(opts.centerOffset);
    if (opts.flipNormal) {
        // Same geometric circle, mirrored parameter basis: normal → −n,
        // angle → −angle, so the point at t is unchanged.
        return { type: 'arc', center, normal: normal.negate(), radius: r, startAngle: -start, sweepAngle: -sweep, refAxis };
    }
    return { type: 'arc', center, normal, radius: r, startAngle: start, sweepAngle: sweep, refAxis };
}

// ─── Surface helpers (independent of the module) ────────────────

function surfacePoint(rails: DevelopmentRails, u: number, v: number): Vector3 {
    const at = (r: DevelopmentRails['railA'], t: number): Vector3 =>
        r.kind === 'arc' ? pointOnArc(r.arc, t) : r.at(t);
    return new Vector3().addScaledVector(at(rails.railA, u), 1 - v).addScaledVector(at(rails.railB, u), v);
}

function surfacePartials(rails: DevelopmentRails, u: number, v: number): { su: Vector3; sv: Vector3 } {
    const h = 1e-6;
    const su = surfacePoint(rails, u + h, v).sub(surfacePoint(rails, u - h, v)).divideScalar(2 * h);
    const sv = surfacePoint(rails, u, v + h).sub(surfacePoint(rails, u, v - h)).divideScalar(2 * h);
    return { su, sv };
}

/** Outward normal at (u, v): the chart normal flipped away from the axis. */
function outwardNormal(rails: DevelopmentRails, f: Frame, u: number, v: number): Vector3 {
    const { su, sv } = surfacePartials(rails, u, v);
    const n = su.cross(sv).normalize();
    const p = surfacePoint(rails, u, v).sub(f.origin);
    const radial = p.addScaledVector(f.axis, -p.dot(f.axis));
    return n.dot(radial) < 0 ? n.negate() : n;
}

/** Angle of a 3D point about the frame axis. */
function azimuth(f: Frame, p: Vector3): number {
    const d = p.clone().sub(f.origin);
    return Math.atan2(d.dot(f.y), d.dot(f.x));
}

function wrapPi(a: number): number {
    return a - 2 * Math.PI * Math.round(a / (2 * Math.PI));
}

function mustDevelop(rails: DevelopmentRails): RuledDevelopment {
    const c = classifyDevelopment(rails);
    if (!c.ok) throw new Error(`expected a development, got ${JSON.stringify(c)}`);
    return c.development;
}

// ─── Fixtures ───────────────────────────────────────────────────

interface Fixture {
    label: string;
    frame: Frame;
    rails: DevelopmentRails;
    kind: 'cylindrical' | 'conical';
    /** 3D apex (cone) — for the closed-form geodesic. */
    apex?: Vector3;
    sinAlpha?: number;
    radius?: number;
    sweep: number;
}

function cylinder(f: Frame, R: number, h: number, start: number, sweep: number, withOutward = true): Fixture {
    const rails: DevelopmentRails = {
        railA: { kind: 'arc', arc: frameArc(f, R, 0, start, sweep) },
        railB: { kind: 'arc', arc: frameArc(f, R, h, start, sweep) },
    };
    if (withOutward) rails.outward = { u: 0.5, v: 0.5, normal: outwardNormal(rails, f, 0.5, 0.5) };
    return { label: `cylinder R=${R} h=${h} Θ=${sweep.toFixed(3)} [${f.name}]`, frame: f, rails, kind: 'cylindrical', radius: R, sweep };
}

function frustum(f: Frame, rA: number, rB: number, h: number, start: number, sweep: number): Fixture {
    const rails: DevelopmentRails = {
        railA: { kind: 'arc', arc: frameArc(f, rA, 0, start, sweep) },
        railB: { kind: 'arc', arc: frameArc(f, rB, h, start, sweep, { flipNormal: true }) },
    };
    rails.outward = { u: 0.5, v: 0.5, normal: outwardNormal(rails, f, 0.5, 0.5) };
    const zApex = (-rA * h) / (rB - rA);
    const apex = f.origin.clone().addScaledVector(f.axis, zApex);
    const slant = Math.hypot(rB - rA, h);
    return {
        label: `frustum rA=${rA} rB=${rB} h=${h} Θ=${sweep.toFixed(3)} [${f.name}]`,
        frame: f,
        rails,
        kind: 'conical',
        apex,
        sinAlpha: Math.abs(rB - rA) / slant,
        sweep,
    };
}

const TAU = 2 * Math.PI;
const SCALES = [
    { s: 0.01, label: 'small (R = 0.01)' },
    { s: 5, label: 'unit (R = 5)' },
    { s: 20, label: 'building (R = 20)' },
    { s: 50, label: 'building (R = 50)' },
];

function allFixtures(): Fixture[] {
    const out: Fixture[] = [];
    for (const { s } of SCALES) {
        for (const f of frames(s)) {
            out.push(cylinder(f, s, 2.3 * s, 0.4, TAU)); // monogon wall (closed)
            out.push(cylinder(f, s, 1.7 * s, 0.9, Math.PI)); // digon band (open)
            out.push(cylinder(f, s, 0.8 * s, -1.3, -1.9)); // reversed open band
            out.push(frustum(f, s, 0.45 * s, 1.6 * s, 0.2, TAU)); // closed frustum, narrowing
            out.push(frustum(f, 0.6 * s, 1.4 * s, 2.1 * s, 2.0, 2.4)); // open, inverted (widening)
            out.push(frustum(f, 1.2 * s, 0.3 * s, 0.35 * s, 5.1, -Math.PI)); // shallow, reversed sweep
        }
    }
    return out;
}

const FIXTURES = allFixtures();

// ─── Classification ─────────────────────────────────────────────

describe('RuledDevelopment — classification', () => {
    it.each(FIXTURES.map((fx) => [fx.label, fx] as const))('%s classifies closed-form', (_l, fx) => {
        const c = classifyDevelopment(fx.rails);
        expect(c.ok).toBe(true);
        if (!c.ok) return;
        expect(c.development.class).toBe(fx.kind);
        expect(c.development.closed).toBe(Math.abs(Math.abs(fx.sweep) - TAU) < 1e-12);
        if (c.development.class === 'conical') {
            expect(c.development.sinAlpha).toBeCloseTo(fx.sinAlpha!, 10);
        }
    });

    for (const { s, label } of SCALES) {
        for (const f of frames(s)) {
            const tag = `${label} [${f.name}]`;

            it(`twisted-azimuth frustum is non-developable (not-torsal) — ${tag}`, () => {
                const rails: DevelopmentRails = {
                    railA: { kind: 'arc', arc: frameArc(f, s, 0, 0.3, TAU) },
                    railB: { kind: 'arc', arc: frameArc(f, 0.7 * s, 1.5 * s, 0.3 + 0.4, TAU) },
                };
                const c = classifyDevelopment(rails);
                expect(c).toMatchObject({ ok: false, class: 'non-developable', reason: 'not-torsal' });
            });

            it(`twisted cylinder (hyperboloid) is non-developable — ${tag}`, () => {
                const rails: DevelopmentRails = {
                    railA: { kind: 'arc', arc: frameArc(f, s, 0, 0.3, TAU) },
                    railB: { kind: 'arc', arc: frameArc(f, s, 2 * s, 0.3 + 0.25, TAU) },
                };
                expect(classifyDevelopment(rails)).toMatchObject({ ok: false, class: 'non-developable', reason: 'not-torsal' });
            });

            it(`circles in non-parallel planes are non-developable — ${tag}`, () => {
                const rails: DevelopmentRails = {
                    railA: { kind: 'arc', arc: frameArc(f, s, 0, 0.3, TAU) },
                    railB: { kind: 'arc', arc: frameArc(f, s, 2 * s, 0.3, TAU, { tilt: 0.35 }) },
                };
                expect(classifyDevelopment(rails)).toMatchObject({ ok: false, class: 'non-developable', reason: 'not-torsal' });
            });

            it(`double cone with its apex inside the domain is non-developable (rulings-cross) — ${tag}`, () => {
                const rails: DevelopmentRails = {
                    railA: { kind: 'arc', arc: frameArc(f, s, 0, 0.3, TAU) },
                    railB: { kind: 'arc', arc: frameArc(f, 0.6 * s, 2 * s, 0.3 + Math.PI, TAU) },
                };
                expect(classifyDevelopment(rails)).toMatchObject({ ok: false, class: 'non-developable', reason: 'rulings-cross' });
            });

            it(`hypar (twisted line quad) is non-developable — ${tag}`, () => {
                const o = f.origin;
                const rails: DevelopmentRails = {
                    railA: { kind: 'curve', at: (u) => o.clone().addScaledVector(f.x, u * s), tangent: () => f.x.clone().multiplyScalar(s) },
                    railB: {
                        kind: 'curve',
                        at: (u) => o.clone().addScaledVector(f.x, u * s).addScaledVector(f.y, s).addScaledVector(f.axis, 0.4 * s * u),
                        tangent: () => f.x.clone().multiplyScalar(s).addScaledVector(f.axis, 0.4 * s),
                    },
                };
                const c = classifyDevelopment(rails);
                expect(c).toMatchObject({ ok: false, class: 'non-developable', reason: 'not-torsal' });
                if (!c.ok && c.class === 'non-developable') expect(c.residual).toBeGreaterThan(0.1);
            });

            it(`flat line quad is torsal-deferred (developable, not closed form) — ${tag}`, () => {
                const o = f.origin;
                const rails: DevelopmentRails = {
                    railA: { kind: 'curve', at: (u) => o.clone().addScaledVector(f.x, u * s), tangent: () => f.x.clone().multiplyScalar(s) },
                    railB: {
                        kind: 'curve',
                        at: (u) => o.clone().addScaledVector(f.x, u * 0.6 * s).addScaledVector(f.y, s),
                        tangent: () => f.x.clone().multiplyScalar(0.6 * s),
                    },
                };
                const c = classifyDevelopment(rails);
                expect(c.ok).toBe(false);
                if (!c.ok) expect(c.class).toBe('torsal-deferred');
            });

            it(`oblique cylinder is torsal-deferred — ${tag}`, () => {
                const off = f.x.clone().multiplyScalar(0.7 * s);
                const rails: DevelopmentRails = {
                    railA: { kind: 'arc', arc: frameArc(f, s, 0, 0.3, TAU) },
                    railB: { kind: 'arc', arc: frameArc(f, s, 2 * s, 0.3, TAU, { centerOffset: off }) },
                };
                expect(classifyDevelopment(rails)).toMatchObject({ ok: false, class: 'torsal-deferred' });
            });

            it(`non-coaxial circles in parallel planes (an oblique cone) are torsal-deferred — ${tag}`, () => {
                const off = f.y.clone().multiplyScalar(0.5 * s);
                const rails: DevelopmentRails = {
                    railA: { kind: 'arc', arc: frameArc(f, s, 0, 0.3, TAU) },
                    railB: { kind: 'arc', arc: frameArc(f, 0.5 * s, 2 * s, 0.3, TAU, { centerOffset: off }) },
                };
                expect(classifyDevelopment(rails)).toMatchObject({ ok: false, class: 'torsal-deferred' });
            });
        }
    }

    it('a near-miss twist just above the tolerance is refused, just below is accepted', () => {
        const f = frames(5)[1];
        const R = 5;
        const make = (twist: number): DevelopmentRails => ({
            railA: { kind: 'arc', arc: frameArc(f, R, 0, 0.3, TAU) },
            railB: { kind: 'arc', arc: frameArc(f, R, 10, 0.3 + twist, TAU) },
        });
        // twist δ on a cylinder of R=5, h=10 ⇒ residual ≈ R·δ/h-ish: well
        // above / well below DEVELOPMENT_REL.
        expect(classifyDevelopment(make(1e-5))).toMatchObject({ ok: false, class: 'non-developable' });
        const nearly = classifyDevelopment(make(1e-11));
        expect(nearly.ok).toBe(true);
    });

    it('degenerate inputs fail typed (never a success with a zero sentinel)', () => {
        const f = frames(1)[1];
        const zeroR = frameArc(f, 1, 0, 0, TAU);
        zeroR.radius = 0;
        expect(
            classifyDevelopment({
                railA: { kind: 'arc', arc: zeroR },
                railB: { kind: 'arc', arc: frameArc(f, 1, 1, 0, TAU) },
            }),
        ).toMatchObject({ ok: false, class: 'degenerate', reason: 'degenerate-rail' });
        // Coincident rails: every ruling has zero length.
        expect(
            classifyDevelopment({
                railA: { kind: 'arc', arc: frameArc(f, 1, 0, 0, TAU) },
                railB: { kind: 'arc', arc: frameArc(f, 1, 0, 0, TAU) },
            }),
        ).toMatchObject({ ok: false, class: 'degenerate', reason: 'degenerate-ruling' });
        // Over-wound arc.
        expect(
            classifyDevelopment({
                railA: { kind: 'arc', arc: frameArc(f, 1, 0, 0, 3 * Math.PI) },
                railB: { kind: 'arc', arc: frameArc(f, 1, 1, 0, 3 * Math.PI) },
            }),
        ).toMatchObject({ ok: false, class: 'degenerate', reason: 'degenerate-rail' });
        // An outward reference lying in the tangent plane.
        const cyl = cylinder(f, 1, 2, 0, TAU, false);
        expect(
            classifyDevelopment({ ...cyl.rails, outward: { u: 0.5, v: 0.5, normal: f.axis.clone() } }),
        ).toMatchObject({ ok: false, class: 'degenerate', reason: 'orientation-ambiguous' });
        // NaN geometry.
        const nan = frameArc(f, 1, 0, 0, TAU);
        nan.center = new Vector3(NaN, 0, 0);
        expect(
            classifyDevelopment({ railA: { kind: 'arc', arc: nan }, railB: { kind: 'arc', arc: frameArc(f, 1, 1, 0, TAU) } }),
        ).toMatchObject({ ok: false, class: 'degenerate' });
    });

    it('classifyDevelopmentCached returns the memoized result for identical geometry', () => {
        const fx = cylinder(frames(5)[1], 5, 7, 0.4, TAU);
        const a = classifyDevelopmentCached(fx.rails);
        // A value-equal but distinct rails object hits the same entry.
        const clone: DevelopmentRails = {
            railA: { kind: 'arc', arc: { ...(fx.rails.railA as { arc: ArcCurve }).arc } },
            railB: { kind: 'arc', arc: { ...(fx.rails.railB as { arc: ArcCurve }).arc } },
            outward: fx.rails.outward,
        };
        expect(classifyDevelopmentCached(clone)).toBe(a);
        // Moved rails miss the cache.
        const moved = cylinder(frames(5)[1], 5, 7.5, 0.4, TAU);
        expect(classifyDevelopmentCached(moved.rails)).not.toBe(a);
    });
});

// ─── Orientation ────────────────────────────────────────────────

describe('RuledDevelopment — orientation σ', () => {
    for (const f of frames(5)) {
        it(`outward- and inward-wound walls get opposite σ and D preserves orientation [${f.name}]`, () => {
            const outwardWound = cylinder(f, 5, 8, 0.4, TAU);
            // Same wall, rails walked the other way round.
            const inwardRails: DevelopmentRails = {
                railA: { kind: 'arc', arc: reverseArc((outwardWound.rails.railA as { arc: ArcCurve }).arc) },
                railB: { kind: 'arc', arc: reverseArc((outwardWound.rails.railB as { arc: ArcCurve }).arc) },
            };
            inwardRails.outward = { u: 0.5, v: 0.5, normal: outwardNormal(inwardRails, f, 0.5, 0.5) };
            const d1 = mustDevelop(outwardWound.rails);
            const d2 = mustDevelop(inwardRails);
            expect(d1.sigma).toBe(-d2.sigma);

            for (const [rails, dev] of [
                [outwardWound.rails, d1],
                [inwardRails, d2],
                [frustum(f, 5, 2, 6, 0.3, TAU).rails, mustDevelop(frustum(f, 5, 2, 6, 0.3, TAU).rails)],
                [frustum(f, 2, 5, 6, 0.3, -2.2).rails, mustDevelop(frustum(f, 2, 5, 6, 0.3, -2.2).rails)],
            ] as const) {
                const { su, sv } = surfacePartials(rails, 0.37, 0.61);
                const chart = su.cross(sv).dot(outwardNormal(rails, f, 0.37, 0.61));
                const { du, dv } = developedPartials(dev, 0.37, 0.61);
                const det = du.x * dv.y - du.y * dv.x;
                // σ = sign((S_u × S_v)·N_out), and D is orientation-preserving
                // from (surface, N_out) to the plane: sign det[D_u, D_v] = σ.
                expect(dev.sigma).toBe(Math.sign(chart));
                expect(Math.sign(det)).toBe(dev.sigma);
            }
        });
    }
});

// ─── Round trip ─────────────────────────────────────────────────

describe('RuledDevelopment — forward ∘ inverse = identity', () => {
    it.each(FIXTURES.map((fx) => [fx.label, fx] as const))('%s', (_l, fx) => {
        const dev = mustDevelop(fx.rails);
        const rand = rng(1234);
        for (let i = 0; i < 400; i++) {
            const u = dev.closed ? -1 + 3 * rand() : rand();
            const v = rand();
            const p = developPoint(dev, u, v);
            const inv = undevelopPoint(dev, p, u);
            expect(inv.ok).toBe(true);
            if (!inv.ok) continue;
            expect(Math.abs(inv.u - u)).toBeLessThan(1e-12 * Math.max(1, Math.abs(u)));
            expect(Math.abs(inv.v - v)).toBeLessThan(1e-12);
            if (!dev.closed) {
                // Inside the open domain the default nearU needs no hint.
                const inv2 = undevelopPoint(dev, p);
                expect(inv2.ok && Math.abs(inv2.u - u) < 1e-12).toBe(true);
            }
        }
    });

    it('a near-cylindrical frustum (ΔR = 1e-6·R) still round-trips (slant distance ~1e6·R)', () => {
        const f = frames(20)[1];
        const fx = frustum(f, 20, 20 * (1 - 1e-6), 30, 0.1, TAU);
        const dev = mustDevelop(fx.rails);
        expect(dev.class).toBe('conical');
        const rand = rng(7);
        for (let i = 0; i < 200; i++) {
            const u = rand();
            const v = rand();
            const inv = undevelopPoint(dev, developPoint(dev, u, v), u);
            expect(inv.ok).toBe(true);
            if (!inv.ok) continue;
            expect(Math.abs(inv.u - u)).toBeLessThan(1e-9);
            expect(Math.abs(inv.v - v)).toBeLessThan(1e-9);
        }
    });

    it('the inverse fails typed at the cone apex and on non-finite input', () => {
        const dev = mustDevelop(frustum(frames(1)[1], 1, 0.5, 1, 0, TAU).rails);
        expect(undevelopPoint(dev, { x: 0, y: 0 })).toEqual({ ok: false, reason: 'at-apex' });
        expect(undevelopPoint(dev, { x: NaN, y: 1 })).toEqual({ ok: false, reason: 'non-finite' });
    });

    it('canonicalU wraps on a closed band and is the identity on an open one', () => {
        const closed = mustDevelop(cylinder(frames(1)[0], 1, 1, 0, TAU).rails);
        const open = mustDevelop(cylinder(frames(1)[0], 1, 1, 0, Math.PI).rails);
        expect(canonicalU(closed, -0.25)).toBeCloseTo(0.75, 15);
        expect(canonicalU(closed, 1)).toBe(0);
        expect(canonicalU(open, -0.25)).toBe(-0.25);
    });
});

// ─── Isometry ───────────────────────────────────────────────────

describe('RuledDevelopment — isometry', () => {
    it.each(FIXTURES.map((fx) => [fx.label, fx] as const))(
        '%s: |D(p) − D(q)| equals the closed-form surface geodesic',
        (_l, fx) => {
            const dev = mustDevelop(fx.rails);
            const rand = rng(99);
            const f = fx.frame;
            for (let i = 0; i < 200; i++) {
                const pu = rand();
                const pv = rand();
                // Keep the pair within half a turn so the 3D atan2
                // difference is unambiguous.
                const maxDu = Math.min(0.45 * Math.PI / Math.abs(fx.sweep), 0.5);
                const qu = Math.min(1, Math.max(0, pu + (2 * rand() - 1) * maxDu));
                const qv = rand();
                const P = surfacePoint(fx.rails, pu, pv);
                const Q = surfacePoint(fx.rails, qu, qv);
                const dp = developPoint(dev, pu, pv);
                const dq = developPoint(dev, qu, qv);
                const developed = Math.hypot(dp.x - dq.x, dp.y - dq.y);
                const dTheta = wrapPi(azimuth(f, Q) - azimuth(f, P));
                let geodesic: number;
                if (fx.kind === 'cylindrical') {
                    const dz = Q.clone().sub(P).dot(f.axis);
                    geodesic = Math.hypot(fx.radius! * dTheta, dz);
                } else {
                    const rp = P.distanceTo(fx.apex!);
                    const rq = Q.distanceTo(fx.apex!);
                    const g = dTheta * fx.sinAlpha!;
                    geodesic = Math.sqrt(Math.max(0, rp * rp + rq * rq - 2 * rp * rq * Math.cos(g)));
                }
                expect(Math.abs(developed - geodesic)).toBeLessThan(1e-9 * dev.scale);
            }
        },
    );

    it.each(FIXTURES.map((fx) => [fx.label, fx] as const))(
        '%s: the 3D length of a (u, v) curve equals its developed length',
        (_l, fx) => {
            const dev = mustDevelop(fx.rails);
            const N = 20000;
            const curve = (t: number): [number, number] => [
                0.1 + 0.8 * t + 0.05 * Math.sin(5 * Math.PI * t),
                0.15 + 0.7 * t * t + 0.08 * Math.sin(3 * Math.PI * t),
            ];
            let len3 = 0;
            let len2 = 0;
            let prev3 = surfacePoint(fx.rails, ...curve(0));
            let prev2 = developPoint(dev, ...curve(0));
            for (let i = 1; i <= N; i++) {
                const [u, v] = curve(i / N);
                const p3 = surfacePoint(fx.rails, u, v);
                const p2 = developPoint(dev, u, v);
                len3 += p3.distanceTo(prev3);
                len2 += Math.hypot(p2.x - prev2.x, p2.y - prev2.y);
                prev3 = p3;
                prev2 = p2;
            }
            expect(Math.abs(len3 - len2) / len3).toBeLessThan(1e-6);
        },
    );

    it.each(FIXTURES.map((fx) => [fx.label, fx] as const))(
        '%s: developed partials reproduce the first fundamental form (E, F, G)',
        (_l, fx) => {
            const dev = mustDevelop(fx.rails);
            const rand = rng(5);
            for (let i = 0; i < 50; i++) {
                const u = 0.05 + 0.9 * rand();
                const v = 0.05 + 0.9 * rand();
                const { su, sv } = surfacePartials(fx.rails, u, v);
                const { du, dv } = developedPartials(dev, u, v);
                const E = su.lengthSq();
                const tol = 1e-6 * E + 1e-6 * sv.lengthSq();
                expect(Math.abs(du.x * du.x + du.y * du.y - E)).toBeLessThan(tol);
                expect(Math.abs(du.x * dv.x + du.y * dv.y - su.dot(sv))).toBeLessThan(tol);
                expect(Math.abs(dv.x * dv.x + dv.y * dv.y - sv.lengthSq())).toBeLessThan(tol);
            }
        },
    );
});

// ─── Developed circle → closed on-surface curve of area πr² ────

/** Numeric 3D area of the surface patch whose development is the disc. */
function discPatchArea(
    rails: DevelopmentRails,
    dev: RuledDevelopment,
    center: [number, number],
    r: number,
): { area: number; ringClosure: number; ringPoints: Vector3[] } {
    const M = 720;
    const K = 80;
    const c = developPoint(dev, center[0], center[1]);
    const toSurface = (x: number, y: number): Vector3 => {
        const inv = undevelopPoint(dev, { x, y }, center[0]);
        if (!inv.ok) throw new Error('inverse failed inside an admissible disc');
        return surfacePoint(rails, inv.u, inv.v);
    };
    const grid: Vector3[][] = [];
    for (let k = 0; k <= K; k++) {
        const rho = (r * k) / K;
        const row: Vector3[] = [];
        for (let j = 0; j <= M; j++) {
            const th = (TAU * j) / M;
            row.push(toSurface(c.x + rho * Math.cos(th), c.y + rho * Math.sin(th)));
        }
        grid.push(row);
    }
    const tri = (a: Vector3, b: Vector3, d: Vector3): number =>
        new Vector3().subVectors(b, a).cross(new Vector3().subVectors(d, a)).length() / 2;
    let area = 0;
    for (let k = 0; k < K; k++) {
        for (let j = 0; j < M; j++) {
            const a = grid[k][j];
            const b = grid[k + 1][j];
            const cc = grid[k + 1][j + 1];
            const d = grid[k][j + 1];
            area += tri(a, b, cc) + tri(a, cc, d);
        }
    }
    const ring = grid[K];
    return { area, ringClosure: ring[0].distanceTo(ring[M]), ringPoints: ring };
}

describe('RuledDevelopment — a developed circle is a closed on-surface curve enclosing πr²', () => {
    for (const { s, label } of SCALES) {
        for (const f of frames(s)) {
            const tag = `${label} [${f.name}]`;
            const cases: { name: string; fx: Fixture; center: [number, number]; r: number }[] = [
                { name: 'monogon cylinder', fx: cylinder(f, s, 3 * s, 0.4, TAU), center: [0.3, 0.5], r: 0.9 * s },
                // Seam straddle (plan acceptance S): center at u = 0.
                { name: 'monogon cylinder, center on the seam', fx: cylinder(f, s, 3 * s, 0.4, TAU), center: [0, 0.5], r: 0.9 * s },
                { name: 'digon band', fx: cylinder(f, s, 3 * s, 0.9, Math.PI), center: [0.5, 0.45], r: 0.8 * s },
                { name: 'closed frustum', fx: frustum(f, s, 0.5 * s, 2 * s, 0.2, TAU), center: [0.6, 0.4], r: 0.45 * s },
                { name: 'closed frustum, center on the seam', fx: frustum(f, s, 0.5 * s, 2 * s, 0.2, TAU), center: [0, 0.4], r: 0.45 * s },
                { name: 'open widening frustum', fx: frustum(f, 0.6 * s, 1.4 * s, 2.1 * s, 2, 2.4), center: [0.5, 0.5], r: 0.4 * s },
            ];
            for (const { name, fx, center, r } of cases) {
                it(`${name} — ${tag}`, () => {
                    const dev = mustDevelop(fx.rails);
                    expect(checkDiscAdmissible(dev, center, r)).toEqual({ ok: true });
                    const { area, ringClosure, ringPoints } = discPatchArea(fx.rails, dev, center, r);
                    expect(Math.abs(area - Math.PI * r * r) / (Math.PI * r * r)).toBeLessThan(1e-4);
                    expect(ringClosure).toBeLessThan(1e-9 * dev.scale);
                    if (fx.kind === 'cylindrical') {
                        // R: every ring sample lies on the cylinder.
                        for (const p of ringPoints) {
                            const d = p.clone().sub(f.origin);
                            const radial = d.addScaledVector(f.axis, -d.dot(f.axis)).length();
                            expect(Math.abs(radial - fx.radius!)).toBeLessThan(1e-9 * dev.scale);
                        }
                    }
                });
            }
        }
    }
});

// ─── Admissibility ──────────────────────────────────────────────

describe('RuledDevelopment — disc admissibility', () => {
    for (const { s, label } of SCALES) {
        const f = frames(s)[1];
        it(`cylinder bounds — ${label}`, () => {
            const closed = mustDevelop(cylinder(f, s, 10 * s, 0.4, TAU).rails) as CylindricalDevelopment;
            expect(checkDiscAdmissible(closed, [0.2, 0.5], 2 * s)).toEqual({ ok: true });
            // Reaches a rail.
            expect(checkDiscAdmissible(closed, [0.2, 0.15], 2 * s)).toMatchObject({ ok: false, reason: 'exits-host-face' });
            // Wraps: 2r ≥ 2πR.
            expect(checkDiscAdmissible(closed, [0.2, 0.5], Math.PI * s * 1.0001)).toMatchObject({ ok: false, reason: 'wraps-band' });
            expect(checkDiscAdmissible(closed, [0.2, 0.5], Math.PI * s * 0.9999)).toEqual({ ok: true });
            // A closed band has no u boundary: a disc across the seam is fine.
            expect(checkDiscAdmissible(closed, [0.999, 0.5], 2 * s)).toEqual({ ok: true });

            const open = mustDevelop(cylinder(f, s, 10 * s, 0.9, Math.PI).rails) as CylindricalDevelopment;
            // Distance to the u = 0 ruling is 0.2·πR ≈ 0.628·R.
            expect(checkDiscAdmissible(open, [0.2, 0.5], 0.62 * s)).toEqual({ ok: true });
            expect(checkDiscAdmissible(open, [0.2, 0.5], 0.64 * s)).toMatchObject({ ok: false, reason: 'exits-host-face' });
            expect(checkDiscAdmissible(open, [1.2, 0.5], 0.1 * s)).toMatchObject({ ok: false, reason: 'exits-host-face' });
        });

        it(`cone bounds — ${label}`, () => {
            // rA = 1, rB = 2, h = 10 (×s): sin α ≈ 0.0995, sector Φ ≈ 0.625 rad.
            const dev = mustDevelop(frustum(f, s, 2 * s, 10 * s, 0.1, TAU).rails) as ConicalDevelopment;
            const rhoC = (dev.rhoA + dev.rhoB) / 2;
            const wrapLimit = rhoC * Math.sin(dev.period! / 2);
            expect(checkDiscAdmissible(dev, [0.3, 0.5], wrapLimit * 0.999)).toEqual({ ok: true });
            expect(checkDiscAdmissible(dev, [0.3, 0.5], wrapLimit * 1.001)).toMatchObject({ ok: false, reason: 'wraps-band' });
            expect(checkDiscAdmissible(dev, [0.3, 0.1], wrapLimit * 0.9)).toMatchObject({ ok: false, reason: 'exits-host-face' });

            const open = mustDevelop(frustum(f, 3 * s, 2 * s, 4 * s, 0.1, 2.0).rails) as ConicalDevelopment;
            // Distance to the φ = 0 ray from the center at u = 0.15.
            const rc = (open.rhoA + open.rhoB) / 2;
            const d0 = rc * Math.sin(0.15 * Math.abs(open.phiRate));
            expect(checkDiscAdmissible(open, [0.15, 0.5], d0 * 0.99)).toEqual({ ok: true });
            expect(checkDiscAdmissible(open, [0.15, 0.5], d0 * 1.01)).toMatchObject({ ok: false, reason: 'exits-host-face' });
        });
    }

    it('invalid radii and off-domain centers fail typed', () => {
        const dev = mustDevelop(cylinder(frames(1)[1], 1, 5, 0, TAU).rails);
        for (const r of [0, -1, NaN, Infinity]) {
            expect(checkDiscAdmissible(dev, [0.5, 0.5], r)).toMatchObject({ ok: false, reason: 'invalid-radius' });
        }
        expect(checkDiscAdmissible(dev, [0.5, 1.2], 0.1)).toMatchObject({ ok: false, reason: 'exits-host-face' });
        expect(checkDiscAdmissible(dev, [NaN, 0.5], 0.1)).toMatchObject({ ok: false, reason: 'exits-host-face' });
    });

    it('the wraps-band threshold matches brute-force injectivity on a closed cone', () => {
        // Just past the analytic limit, two distinct developed disc points
        // land on the same surface point; just inside, none do.
        const f = frames(1)[1];
        const fx = frustum(f, 1, 2, 10, 0.1, TAU);
        const dev = mustDevelop(fx.rails) as ConicalDevelopment;
        const center: [number, number] = [0.3, 0.5];
        const rhoC = (dev.rhoA + dev.rhoB) / 2;
        const limit = rhoC * Math.sin(dev.period! / 2);
        const minSelfGap = (r: number): number => {
            // For each boundary point, its copy rotated by the sector angle
            // about the apex is the SAME surface point; is it inside the disc?
            const c = developPoint(dev, ...center);
            let best = Infinity;
            for (let j = 0; j < 2000; j++) {
                const th = (TAU * j) / 2000;
                const px = c.x + r * Math.cos(th);
                const py = c.y + r * Math.sin(th);
                for (const sgn of [1, -1]) {
                    const a = sgn * dev.period!;
                    const qx = px * Math.cos(a) - py * Math.sin(a);
                    const qy = px * Math.sin(a) + py * Math.cos(a);
                    best = Math.min(best, Math.hypot(qx - c.x, qy - c.y) - r);
                }
            }
            return best; // < 0 ⇒ a copy lands inside the disc ⇒ not injective
        };
        expect(minSelfGap(limit * 1.02)).toBeLessThan(0);
        expect(minSelfGap(limit * 0.98)).toBeGreaterThan(0);
        expect(checkDiscAdmissible(dev, center, limit * 1.02).ok).toBe(false);
        expect(checkDiscAdmissible(dev, center, limit * 0.98).ok).toBe(true);
    });

    it('maxNormalCurvature is 1/R on a cylinder and cos α / min R on a cone', () => {
        const cyl = mustDevelop(cylinder(frames(5)[1], 5, 3, 0, TAU).rails);
        expect(cyl.maxNormalCurvature).toBeCloseTo(1 / 5, 12);
        const cone = mustDevelop(frustum(frames(5)[1], 4, 1, 3, 0, TAU).rails);
        expect(cone.maxNormalCurvature).toBeCloseTo(3 / Math.hypot(3, 3) / 1, 12);
    });

    it('DEVELOPMENT_REL is the kernel-wide developability band (shared with Lang–Röschel)', () => {
        expect(DEVELOPMENT_REL).toBe(TOLERANCES.developability);
    });
});
