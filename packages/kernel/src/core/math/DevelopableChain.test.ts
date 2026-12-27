/**
 * ADR-031 §6 — the chain decomposition of a rail pair (math half).
 * The Brush's build of the chain, and its save / load / undo, are in
 * a host test.
 */
import { describe, expect, it } from 'vitest';
import { Vector3 } from './linear';
import type { BezierCurve } from '../half-edge/EdgeCurve';
import { pointOnBezier } from './BezierMath';
import { creasedRailPair, decomposeRailPair, fitTangentDevelopable, torsalResidual, type ChainDecomposition } from './DevelopableChain';
import { chainFixtures } from './DevelopableChain.testutil';

const v = (x: number, y: number, z: number) => new Vector3(x, y, z);
const cubic = (...p: Vector3[]): BezierCurve => ({ type: 'bezier-cubic', controls: [p[0], p[1], p[2], p[3]] });

function ok(r: ReturnType<typeof decomposeRailPair>): ChainDecomposition {
    if (!r.ok) throw new Error(`expected a chain, got ${r.reason}`);
    return r;
}

describe('decomposeRailPair (ADR-031 §6)', () => {
    it('reads a cylinder then a cone joined along a ruling', () => {
        const { railA, railB } = chainFixtures.cylinderThenCone();
        const chain = ok(decomposeRailPair(railA, railB));
        expect(chain.whole).toBe(false);
        expect(chain.pieces.map((p) => p.pieceClass)).toEqual(['cylinder', 'cone']);
        const [strip, fan] = chain.pieces;
        if (strip.type !== 'strip' || fan.type !== 'fan') throw new Error('shape');
        expect(strip.kind).toBe('developable-bezier');
        // The torsal line is w = 2u: the strip ends at u = 1/2 on the end of rail B.
        expect(strip.u1).toBeCloseTo(0.5, 12);
        expect(strip.w1).toBe(1);
        // The fan's apex is the end of rail B, its base the rest of rail A.
        expect(fan.apexOn).toBe('B');
        expect(fan.apex).toBe(1);
        expect(fan.from).toBeCloseTo(0.5, 12);
        expect(fan.to).toBe(1);
        // The shared ruling joins the same two points from both sides.
        expect(strip.railA.controls[3].distanceTo(fan.base.controls[0])).toBe(0);
        expect(strip.railB.controls[3].distanceTo(fan.apexPoint)).toBe(0);
        expect(chain.worstResidual).toBeLessThan(1e-9);
    });

    it('reads a tangent-developable strip and a cone', () => {
        const { railA, railB, tau } = chainFixtures.tangentThenCone();
        const chain = ok(decomposeRailPair(railA, railB));
        expect(chain.pieces.map((p) => p.pieceClass)).toEqual(['tangent-developable', 'cone']);
        const strip = chain.pieces[0];
        if (strip.type !== 'strip') throw new Error('shape');
        expect(strip.kind).toBe('tangent-developable');
        expect(strip.u1).toBeCloseTo(tau, 12);
        // The fitted directrix and range reproduce both strip curves.
        const td = strip.tangent!;
        expect(td.sRange[0]).toBeLessThan(td.sRange[1]);
        const fit = fitTangentDevelopable(strip.railA, strip.railB)!;
        expect(fit.sA).toBeCloseTo(td.sRange[1], 12);
    });

    it('keeps a pair developable as a whole as one strip', () => {
        const { railA, railB } = chainFixtures.wholeCylinder();
        const chain = ok(decomposeRailPair(railA, railB));
        expect(chain.whole).toBe(true);
        expect(chain.pieces).toHaveLength(1);
        const [s] = chain.pieces;
        expect(s.type === 'strip' && s.kind).toBe('developable-bezier');
    });

    it('refuses a twisted pair: no exact chain spans it', () => {
        const { railA, railB } = chainFixtures.twisted();
        const r = decomposeRailPair(railA, railB);
        expect(r.ok).toBe(false);
        if (r.ok) return;
        expect(r.reason).toBe('no-chain');
        expect(r.worstResidual).toBeGreaterThan(1e-3);
    });

    it('refuses a pair whose start ruling has no length', () => {
        const a = cubic(v(0, 0, 0), v(1, 0, 0), v(2, 1, 0), v(3, 1, 0));
        const b = cubic(v(0, 0, 0), v(1, 0, 1), v(2, 1, 1), v(3, 1, 1));
        const r = decomposeRailPair(a, b);
        expect(r.ok === false && r.reason).toBe('degenerate');
    });

    it('torsalResidual is zero on the cylinder fixture\'s torsal line and not off it', () => {
        const { railA, railB } = chainFixtures.cylinderThenCone();
        for (const u of [0.1, 0.25, 0.4]) expect(Math.abs(torsalResidual(railA, railB, u, 2 * u))).toBeLessThan(1e-12);
        expect(Math.abs(torsalResidual(railA, railB, 0.3, 0.3))).toBeGreaterThan(1e-2);
    });

    it('fitTangentDevelopable recovers a directrix and refuses a cylinder pair of unequal rulings', () => {
        const c = cubic(v(0, 0, 0), v(1, 0, 0), v(2, 1, 0), v(3, 1, 2));
        const { a, b } = chainFixtures.tangentCurves(c, 0.7, 0.3);
        const fit = fitTangentDevelopable(a, b)!;
        expect(fit.sA).toBeCloseTo(0.7, 12);
        expect(fit.sB).toBeCloseTo(0.3, 12);
        for (let i = 0; i < 4; i++) expect(fit.directrix.controls[i].distanceTo(c.controls[i])).toBeLessThan(1e-12);
        const p = cubic(v(0, 0, 0), v(1, 1, 0), v(2, 1, 0), v(3, 0, 0));
        const q = cubic(v(0, 0, 1), v(1, 1, 2), v(2, 1, 1), v(3, 0, 3));
        expect(fitTangentDevelopable(p, q)).toBeNull();
        // The rails really are the curves s = 0.7 and s = 0.3 of the directrix.
        expect(pointOnBezier(a, 0.5).distanceTo(pointOnBezier(c, 0.5))).toBeGreaterThan(0.1);
    });
});

describe('a creased pair: fans folded along the rulings they share (ADR-031 §6)', () => {
    it('spans the twisted arch with both rails kept piece for piece, every fan regular, small folds', () => {
        const { railA, railB } = chainFixtures.twisted();
        const c = creasedRailPair(railA, railB);
        expect(c).not.toBeNull();
        if (!c) return;
        const fans = c.chain.pieces.filter((p) => p.type === 'fan');
        expect(fans.length).toBe(c.chain.pieces.length);
        expect(fans.length % 2).toBe(0);
        // The bases on each rail run end to end from its start to its end.
        for (const [rail, on] of [[railA, 'B'], [railB, 'A']] as const) {
            const bases = fans.filter((f) => f.apexOn === on).map((f) => f.base);
            expect(bases[0].controls[0].distanceTo(rail.controls[0])).toBe(0);
            expect(bases[bases.length - 1].controls[3].distanceTo(rail.controls[3])).toBe(0);
            for (let k = 1; k < bases.length; k++) expect(bases[k].controls[0].distanceTo(bases[k - 1].controls[3])).toBe(0);
            for (let k = 0; k <= 8; k++) {
                const t = k / 8;
                const piece = Math.min(bases.length - 1, Math.floor(t * bases.length));
                expect(pointOnBezier(bases[piece], t * bases.length - piece).distanceTo(pointOnBezier(rail, t))).toBeLessThan(1e-9);
            }
        }
        expect(c.folds).toBeGreaterThan(0);
        expect(c.fold).toBeGreaterThan(0);
        expect(c.fold).toBeLessThan(Math.PI / 4);
    });

    it('a flat pair folds by nothing', () => {
        const { railA, railB } = chainFixtures.twisted();
        const [b0, b1, b2, b3] = railB.controls;
        const flat = { ...railB, controls: [b0, b1.clone().setZ(0), b2.clone().setZ(0), b3] as typeof railB.controls };
        const c = creasedRailPair(railA, flat);
        expect(c).not.toBeNull();
        if (c) expect(c.folds).toBe(0);
    });
});
