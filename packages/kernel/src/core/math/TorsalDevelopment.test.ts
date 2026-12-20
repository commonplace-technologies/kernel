/**
 * TorsalDevelopment — the quadrature development of a general developable
 * rail pair (ADR-026 §4c.2, slice 4c-T): forward map, inverse, partials,
 * period, admissibility, and the refusals.
 *
 * Every fixture here is pure math (rails as closed-form functions), and
 * every expected value comes from the 3D surface: its first fundamental
 * form, its normal, its curvature — never from the development itself.
 */
import { describe, expect, it } from 'vitest';
import { Vector3 } from './linear';
import {
    checkTorsalDiscAdmissible,
    developTorsal,
    developTorsalPoint,
    torsalFrontNormal,
    torsalPartials,
    undevelopTorsal,
    type TorsalDevelopment,
    type TorsalRails,
} from './TorsalDevelopment';

/** A circle of radius `r` about `c` in the plane ⊥ `n`, `u ∈ [0, 1]`. */
function circle(c: Vector3, r: number, n = new Vector3(0, 0, 1), start = 0): (u: number) => Vector3 {
    const nn = n.clone().normalize();
    const e1 = new Vector3(1, 0, 0).addScaledVector(nn, -nn.x).normalize();
    const e2 = nn.clone().cross(e1);
    return (u) => {
        const t = start + 2 * Math.PI * u;
        return c.clone().addScaledVector(e1, r * Math.cos(t)).addScaledVector(e2, r * Math.sin(t));
    };
}

/** An arc of `sweep` radians. */
function arc(c: Vector3, r: number, sweep: number, start = 0): (u: number) => Vector3 {
    return (u) => new Vector3(c.x + r * Math.cos(start + sweep * u), c.y + r * Math.sin(start + sweep * u), c.z);
}

const R = 5, H = 8;

const CASES: Array<{ name: string; rails: TorsalRails; closed: boolean }> = [
    { name: 'oblique cylinder (closed)', closed: true, rails: { a: circle(new Vector3(), R), b: circle(new Vector3(2, 0.7, H), R) } },
    { name: 'oblique cone (closed)', closed: true, rails: { a: circle(new Vector3(), R), b: circle(new Vector3(1.5, 0.5, H), 0.6 * R) } },
    { name: 'oblique cylinder band (open, 200°)', closed: false, rails: { a: arc(new Vector3(), R, (200 * Math.PI) / 180), b: arc(new Vector3(2, 0.7, H), R, (200 * Math.PI) / 180) } },
    {
        name: 'oblique cylinder, tilted + off-origin + building scale (closed)',
        closed: true,
        rails: (() => {
            const n = new Vector3(0.31, -0.52, 0.79).normalize();
            const base = new Vector3(250, -130, 12);
            const e1 = new Vector3(1, 0, 0).addScaledVector(n, -n.x).normalize();
            return { a: circle(base, 20, n), b: circle(base.clone().addScaledVector(n, 40).addScaledVector(e1, 7), 20, n) };
        })(),
    },
];

function build(c: (typeof CASES)[number]): TorsalDevelopment {
    const r = developTorsal(c.rails, { closed: c.closed });
    if (!r.ok) throw new Error(`${r.reason}: ${r.detail}`);
    return r.development;
}

/** 3D partials by central difference on the closed-form rails. */
function surfacePartials(rails: TorsalRails, u: number, v: number) {
    const S = (uu: number) => rails.a(uu).multiplyScalar(1 - v).addScaledVector(rails.b(uu), v);
    const h = 1e-6;
    const su = S(u + h).sub(S(u - h)).divideScalar(2 * h);
    const sv = rails.b(u).sub(rails.a(u));
    return { su, sv };
}

describe.each(CASES.map((c) => [c.name, c] as const))('TorsalDevelopment — %s', (_n, c) => {
    const dev = build(c);
    const scale = dev.scale;
    const samples: Array<[number, number]> = [];
    for (let i = 1; i < 12; i++) for (const v of [0.1, 0.5, 0.9]) samples.push([i / 12 + 0.013, v]);

    it('is an isometry: its first fundamental form is the surface’s', () => {
        for (const [u, v] of samples) {
            const { su, sv } = surfacePartials(c.rails, u, v);
            const { du, dv } = torsalPartials(dev, u, v);
            const E = su.dot(su), F = su.dot(sv), G = sv.dot(sv);
            expect(Math.abs(du.x * du.x + du.y * du.y - E) / E).toBeLessThan(1e-5);
            expect(Math.abs(du.x * dv.x + du.y * dv.y - F) / Math.sqrt(E * G)).toBeLessThan(1e-5);
            expect(Math.abs(dv.x * dv.x + dv.y * dv.y - G) / G).toBeLessThan(1e-9);
            // Orientation preserved: σ = +1 against S_u × S_v.
            expect(du.x * dv.y - du.y * dv.x).toBeGreaterThan(0);
        }
    });

    it('inverts: D⁻¹(D(u, v)) = (u, v)', () => {
        for (const [u, v] of samples) {
            const p = developTorsalPoint(dev, u, v);
            const inv = undevelopTorsal(dev, p, u);
            expect(inv.ok).toBe(true);
            if (!inv.ok) continue;
            expect(Math.abs(inv.u - u)).toBeLessThan(1e-9);
            expect(Math.abs(inv.v - v)).toBeLessThan(1e-9);
        }
    });

    it('the front normal is S_u × S_v, normalized', () => {
        for (const [u, v] of samples) {
            const { su, sv } = surfacePartials(c.rails, u, v);
            const want = su.cross(sv).normalize();
            expect(torsalFrontNormal(dev, u, v).distanceTo(want)).toBeLessThan(1e-6);
        }
    });

    if (c.closed) {
        it('the band closes: the development continues across u = 1, and inverts there', () => {
            for (const v of [0, 0.5, 1]) {
                const a = developTorsalPoint(dev, 1 - 1e-7, v);
                const b = developTorsalPoint(dev, 1 + 1e-7, v);
                expect(Math.hypot(a.x - b.x, a.y - b.y)).toBeLessThan(1e-5 * scale);
            }
            // A point just past the seam inverts to an unwrapped u > 1.
            const p = developTorsalPoint(dev, 1.02, 0.5);
            const inv = undevelopTorsal(dev, p, 1);
            expect(inv.ok && Math.abs(inv.u - 1.02)).toBeLessThan(1e-9);
        });
    }

    it('admits a small disc, refuses one reaching a rail, and one wrapping the band', () => {
        const r = 0.08 * scale;
        expect(checkTorsalDiscAdmissible(dev, [0.4, 0.5], r).ok).toBe(true);
        const edge = checkTorsalDiscAdmissible(dev, [0.4, 0.05], r);
        expect(edge.ok).toBe(false);
        if (!edge.ok) expect(edge.reason).toBe('exits-host-face');
        expect(checkTorsalDiscAdmissible(dev, [0.4, 0.5], -1).ok).toBe(false);
        if (!c.closed) {
            const side = checkTorsalDiscAdmissible(dev, [0.005, 0.5], r);
            expect(side.ok).toBe(false);
        }
    });
});

describe('TorsalDevelopment — independent measures', () => {
    it('a right cylinder has κ_max = 1/R and develops to a rectangle 2πR × H', () => {
        const r = developTorsal({ a: circle(new Vector3(), R), b: circle(new Vector3(0, 0, H), R) }, { closed: true });
        if (!r.ok) throw new Error(r.detail);
        const dev = r.development;
        expect(Math.abs(dev.maxNormalCurvature - 1 / R) * R).toBeLessThan(1e-4);
        expect(Math.abs(dev.railALength - 2 * Math.PI * R) / (2 * Math.PI * R)).toBeLessThan(1e-9);
        const p0 = developTorsalPoint(dev, 0, 0), p1 = developTorsalPoint(dev, 1, 0), q0 = developTorsalPoint(dev, 0, 1);
        expect(Math.hypot(p1.x - p0.x, p1.y - p0.y)).toBeCloseTo(2 * Math.PI * R, 6);
        expect(Math.hypot(q0.x - p0.x, q0.y - p0.y)).toBeCloseTo(H, 9);
    });

    it('an oblique cylinder’s developed rail is its 3D arc length', () => {
        const c = CASES[0];
        const dev = build(c);
        let len = 0; let prev = c.rails.a(0);
        for (let i = 1; i <= 20000; i++) { const p = c.rails.a(i / 20000); len += p.distanceTo(prev); prev = p; }
        expect(Math.abs(dev.railALength - len) / len).toBeLessThan(1e-8);
    });
});

describe('TorsalDevelopment — refusals', () => {
    it('refuses rulings that cross between the rails (a double cone through its apex)', () => {
        // Rail B is rail A reflected through the apex (scale −½): every
        // ruling passes through the apex between the rails.
        const apex = new Vector3(1, 0.5, 4);
        const a = circle(new Vector3(), R);
        const b = (u: number) => apex.clone().addScaledVector(a(u).sub(apex), -0.5);
        const r = developTorsal({ a, b }, { closed: true });
        expect(r.ok).toBe(false);
        if (!r.ok) expect(r.reason).toBe('rulings-cross');
    });

    it('refuses a collapsed ruling', () => {
        const a = circle(new Vector3(), R);
        const r = developTorsal({ a, b: a }, { closed: true });
        expect(r.ok).toBe(false);
        if (!r.ok) expect(r.reason).toBe('degenerate');
    });
});

describe('TorsalDevelopment — far from the origin', () => {
    // The right cylinder above, moved to a site 1e6 from the origin: its
    // development is the same rectangle. One ulp of a coordinate there is
    // 1.2e-10, so a fixed difference step amplifies it into the rails'
    // derivatives.
    for (const far of [1e6, 4.5e6]) {
        it(`a right cylinder at ${far} develops to the same rectangle 2πR × H`, () => {
            const c = new Vector3(far, -far / 3, far / 7);
            const r = developTorsal({ a: circle(c, R), b: circle(c.clone().setZ(c.z + H), R) }, { closed: true });
            if (!r.ok) throw new Error(`${r.reason}: ${r.detail}`);
            const dev = r.development;
            expect(Math.abs(dev.maxNormalCurvature - 1 / R) * R).toBeLessThan(1e-4);
            expect(Math.abs(dev.railALength - 2 * Math.PI * R) / (2 * Math.PI * R)).toBeLessThan(1e-7);
            const p0 = developTorsalPoint(dev, 0, 0), p1 = developTorsalPoint(dev, 1, 0), q0 = developTorsalPoint(dev, 0, 1);
            expect(Math.abs(Math.hypot(p1.x - p0.x, p1.y - p0.y) - 2 * Math.PI * R)).toBeLessThan(1e-6);
            // The partial along the rail is its speed, 2πR.
            const pa = torsalPartials(dev, 0.3, 0.5);
            expect(Math.abs(Math.hypot(pa.du.x, pa.du.y) - 2 * Math.PI * R) / (2 * Math.PI * R)).toBeLessThan(1e-6);
            expect(Math.abs(Math.hypot(q0.x - p0.x, q0.y - p0.y) - H)).toBeLessThan(1e-6);
            const back = undevelopTorsal(dev, developTorsalPoint(dev, 0.37, 0.4));
            if (!back.ok) throw new Error(back.reason);
            expect(Math.abs(back.u - 0.37) + Math.abs(back.v - 0.4)).toBeLessThan(1e-6);
        });
    }
});
