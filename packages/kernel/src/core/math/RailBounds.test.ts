/**
 * https://github.com/commonplace-technologies/kernel/issues/729: the
 * intersection solver prunes by boxes, and a box read off samples can miss
 * a bulge between them; a crossing there is then never looked for. These
 * tests hold the boxes of `RailBounds.ts` against dense samples of what
 * they bound (rails, their derivatives, a rail pair's unit normal, its
 * offset, trim-rim and patch-intersection rails), and show the solver
 * finding a crossing on an offset surface that its sampled boxes missed.
 */
import { beforeAll, describe, expect, it } from 'vitest';
import { Vector3 } from './linear';
import {
    railBox, railDerivativeBox, railPairNormalBox, railPairOffsetBox, trigBox, type Box3,
} from './RailBounds';
import { railPairNormal, railPairPartials, railPairPoint, type RailCurveValue, type RailPairValue } from './RailPairEval';
import { railPoint } from './RailPairScale';
import {
    bernsteinCurve, genericCurveSurface, offsetSurface, railPairSurface, sampledSurface, type SurfNode,
} from './CurveSurfaceSolve';
import { loadDevelopedArcEvaluator } from '../half-edge/DevelopedArcCore';
import type { PatchIntersectionCurve } from '../half-edge/EdgeCurve';

beforeAll(async () => { await loadDevelopedArcEvaluator(); });

const v = (x: number, y: number, z: number) => new Vector3(x, y, z);

/** A deterministic pseudo-random stream (a linear congruential generator). */
function rng(seed: number): () => number {
    let s = seed >>> 0;
    return () => ((s = (Math.imul(s, 1664525) + 1013904223) >>> 0) / 2 ** 32);
}

/** How far `p` stands outside `box` (0 inside). */
function outside(box: Box3, p: Vector3): number {
    const xs = [p.x, p.y, p.z];
    let worst = 0;
    for (let k = 0; k < 3; k++) worst = Math.max(worst, box.lo[k] - xs[k], xs[k] - box.hi[k]);
    return worst;
}

function size(box: Box3): number {
    return Math.max(1, ...[0, 1, 2].map((k) => Math.abs(box.hi[k]) + Math.abs(box.lo[k])));
}

function randomRail(next: () => number): RailCurveValue {
    const pt = () => v(next() * 4 - 2, next() * 4 - 2, next() * 4 - 2);
    const unit = () => pt().normalize();
    const pick = Math.floor(next() * 6);
    if (pick === 0) return { type: 'segment', a: pt(), b: pt() };
    if (pick === 1) {
        const normal = unit();
        const refAxis = new Vector3().crossVectors(normal, unit()).normalize();
        return { type: 'arc', center: pt(), normal, refAxis, radius: 0.1 + next() * 2, startAngle: next() * 7 - 3.5, sweepAngle: (next() * 2 - 1) * 7 };
    }
    if (pick === 2) return { type: 'ellipse', center: pt(), axisU: pt(), axisV: pt(), startAngle: next() * 7 - 3.5, sweepAngle: (next() * 2 - 1) * 7 } as RailCurveValue;
    if (pick === 3) return { type: 'bezier-cubic', controls: [pt(), pt(), pt(), pt()] };
    if (pick === 4) {
        return { type: 'rational-bezier-cubic', controls: [pt(), pt(), pt(), pt()], weights: [0.2 + next() * 3, 0.2 + next() * 60, 0.2 + next() * 3, 0.2 + next() * 3] };
    }
    const n = 3 + Math.floor(next() * 5);
    return {
        type: 'rational-bezier-general', degree: n,
        controls: Array.from({ length: n + 1 }, pt), weights: Array.from({ length: n + 1 }, () => 0.2 + next() * 4),
    } as RailCurveValue;
}

/** A random sub-interval of `[0, 1]` (the whole of it the first time). */
function piece(next: () => number, r: number): [number, number] {
    if (r === 0) return [0, 1];
    const a = next(), b = next();
    return [Math.min(a, b), Math.max(a, b)];
}

describe('rail boxes', () => {
    it('hold every point and every derivative of a rail over any piece, for every by-value kind', () => {
        const next = rng(729);
        const misses: string[] = [];
        for (let n = 0; n < 240; n++) {
            const c = randomRail(next);
            for (let r = 0; r < 5; r++) {
                const [u0, u1] = piece(next, r);
                const box = railBox(c, u0, u1), dBox = railDerivativeBox(c, u0, u1);
                expect(dBox).not.toBeNull();
                for (let i = 0; i <= 200; i++) {
                    const u = u0 + ((u1 - u0) * i) / 200;
                    const out = outside(box, railPoint(c, u));
                    if (out > 1e-12 * size(box)) misses.push(`${c.type} ${n} point at ${u} by ${out}`);
                    const d = railPairPartials({ railA: c, railB: c }, u, 0).su;
                    const dOut = outside(dBox!, d);
                    if (dOut > 1e-11 * size(dBox!)) misses.push(`${c.type} ${n} derivative at ${u} by ${dOut}`);
                }
            }
        }
        expect(misses).toEqual([]);
    });

    it('box an arc exactly, crest and trough included, either way round', () => {
        const box = trigBox(v(1, 2, 3), v(2, 0, 0), v(0, 2, 0), 3 * Math.PI / 4, -Math.PI / 4);
        expect(box.hi[0]).toBeCloseTo(1 + 2, 12); // the crest θ = 0 lies between the ends
        expect(box.lo[0]).toBeCloseTo(1 - Math.SQRT2, 12); // the trough θ = π does not: the end at 3π/4
        expect(box.hi[1]).toBeCloseTo(2 + 2, 12); // the crest θ = π/2
        expect(box.lo[1]).toBeCloseTo(2 - Math.SQRT2, 12); // the end at −π/4, not the trough at −π/2
    });
});

describe('rail-pair normal and offset boxes', () => {
    const pairs = (next: () => number): RailPairValue => {
        const railA = randomRail(next);
        // Half the walls are prisms (railB a translate of railA): their normals turn with u alone.
        if (next() < 0.5) return { railA, railB: randomRail(next) };
        const h = v(next() - 0.5, next() - 0.5, 1 + next());
        return { railA, railB: translated(railA, h) };
    };

    it('hold the unit normal and the offset over any piece', () => {
        const next = rng(2729);
        const misses: string[] = [];
        let told = 0;
        for (let n = 0; n < 200; n++) {
            const rails = pairs(next);
            const d = (next() * 2 - 1) * 2;
            for (let r = 0; r < 4; r++) {
                const [u0, u1] = piece(next, r);
                const [v0, v1] = piece(next, r);
                const nBox = railPairNormalBox(rails, u0, u1, v0, v1);
                const oBox = railPairOffsetBox(rails, u0, u1, v0, v1, d, false);
                if (nBox) told++;
                for (let i = 0; i <= 40; i++) {
                    for (let j = 0; j <= 6; j++) {
                        const u = u0 + ((u1 - u0) * i) / 40, w = v0 + ((v1 - v0) * j) / 6;
                        const nrm = railPairNormal(rails, u, w);
                        if (nrm.lengthSq() === 0) continue;
                        if (nBox && outside(nBox, nrm) > 1e-12) misses.push(`${n} normal at (${u}, ${w}) by ${outside(nBox, nrm)}`);
                        const p = railPairPoint(rails, u, w).addScaledVector(nrm, d);
                        if (outside(oBox, p) > 1e-12 * size(oBox)) misses.push(`${n} offset at (${u}, ${w}) by ${outside(oBox, p)}`);
                    }
                }
            }
        }
        expect(misses).toEqual([]);
        expect(told).toBeGreaterThan(0);
    });

    it('tell the normal on nearly every small piece (the box is not only declined)', () => {
        const next = rng(3729);
        let told = 0;
        for (let n = 0; n < 200; n++) {
            const rails = pairs(next);
            const u = next() * 0.99, w = next() * 0.99;
            if (railPairNormalBox(rails, u, u + 0.01, w, w + 0.01)) told++;
        }
        expect(told).toBeGreaterThan(190);
    });

    it('tell a cone’s normal at its apex rail: the same all along each ruling', () => {
        const apex: RailCurveValue = { type: 'segment', a: v(0, 0, 2), b: v(0, 0, 2) };
        const rim: RailCurveValue = { type: 'arc', center: v(0, 0, 0), normal: v(0, 0, 1), refAxis: v(1, 0, 0), radius: 1, startAngle: 0, sweepAngle: Math.PI };
        const cone: RailPairValue = { railA: apex, railB: rim };
        const box = railPairNormalBox(cone, 0.4, 0.45, 0, 0.1);
        expect(box).not.toBeNull();
        for (const u of [0.4, 0.42, 0.45]) expect(outside(box!, railPairNormal(cone, u, 0.5))).toBe(0);
        // Where the offset reader leaves the apex in place (`offsetSurface`), the apex is in the box too.
        expect(outside(railPairOffsetBox(cone, 0.4, 0.45, 0, 0.1, 0.3, true), v(0, 0, 2))).toBe(0);
    });

    it('shrink with the piece, where a box grown by the whole offset never does', () => {
        const rails: RailPairValue = {
            railA: { type: 'arc', center: v(0, 0, 0), normal: v(0, 0, 1), refAxis: v(1, 0, 0), radius: 1, startAngle: 0, sweepAngle: Math.PI },
            railB: { type: 'arc', center: v(0, 0, 1), normal: v(0, 0, 1), refAxis: v(1, 0, 0), radius: 1, startAngle: 0, sweepAngle: Math.PI },
        };
        const box = railPairOffsetBox(rails, 0.5, 0.5 + 1e-4, 0.5, 0.5 + 1e-4, 0.5, false);
        expect(Math.max(...[0, 1, 2].map((k) => box.hi[k] - box.lo[k]))).toBeLessThan(1e-3);
    });
});

/** The demonstration: an offset wall whose sampled box misses its bulge by a third of a unit. */
describe('a crossing on an offset surface', () => {
    const A: [Vector3, Vector3, Vector3, Vector3] = [
        v(-0.6903541954234242, 1.1271347161382437, 0.3572064876789227), v(-0.02449803799390793, -0.6524199182167649, 0.2099877663422376),
        v(-1.9615616044029593, 0.6147030554711819, 0.4434600075474009), v(1.0967745911329985, 1.6705775456503034, 0.12918068282306194),
    ];
    const h = v(0.18822008720599115, 0.27672452526167035, 1.1264791546855122);
    const weights: [number, number, number, number] = [1, 190.40417500287293, 0.22026452915742994, 1];
    const rails: RailPairValue = {
        railA: { type: 'rational-bezier-cubic', controls: A, weights },
        railB: { type: 'rational-bezier-cubic', controls: A.map((p) => p.clone().add(h)) as typeof A, weights },
    };
    const d = 1.0235996895935386;

    it('is missed by sampled boxes and found by the bounded ones', () => {
        const off = offsetSurface(railPairSurface(rails, false), d);
        const sampled = sampledSurface(off.point, off, {});
        // The sampled box of the last quarter misses the surface's point at u = 0.995 on its far rail by about 0.37.
        const last: SurfNode = sampled.nodes()[3];
        const p = off.point(0.995, 1);
        expect(outside(last.box, p)).toBeGreaterThan(0.3);
        expect(outside(off.nodes()[3].box, p)).toBe(0);
        // A short line through that point, across the surface.
        const { su, sv } = off.partials(0.995, 1);
        const n = su.cross(sv).normalize();
        const line = bernsteinCurve([p.clone().addScaledVector(n, -0.05), p.clone().addScaledVector(n, 0.05)]);
        const missed = genericCurveSurface(line, sampled, 1e-9);
        const found = genericCurveSurface(line, off, 1e-9);
        expect(missed.points).toHaveLength(0);
        expect(missed.certified).toBe(true); // wrong, and sure of it: what bounds that cannot be too small prevent
        expect(found.points).toHaveLength(1);
        expect(found.points[0].point.distanceTo(p)).toBeLessThan(1e-9);
    });
});

describe('trim-rim rail boxes', () => {
    const arc = (z: number): RailCurveValue => ({ type: 'arc', center: v(0, 0, z), normal: v(0, 0, 1), refAxis: v(1, 0, 0), radius: 1, startAngle: 0.3, sweepAngle: 2.2 });
    const host: RailPairValue = { railA: arc(0), railB: arc(2) };
    const cubic = (z: number): RailCurveValue => ({ type: 'bezier-cubic', controls: [v(0, 0, z), v(1, 1, z), v(2, -1, z + 0.5), v(3, 0, z)] });
    const cubicHost: RailPairValue = { railA: cubic(0), railB: cubic(2) };
    const rims: RailCurveValue[] = [];
    for (const offset of [0, 0.4, -0.3]) {
        rims.push({ type: 'trim-rim', host, offset, uvCurve: { type: 'uv-line', start: [0.1, 0.2], end: [0.9, 0.7] } });
        rims.push({ type: 'trim-rim', host, offset, uvCurve: { type: 'uv-arc', center: [0.5, 0.5], radius: 0.3, startAngle: 1, sweepAngle: -4 } });
        rims.push({ type: 'trim-rim', host, offset, uvCurve: { type: 'developed-arc', center: [0.5, 0.5], radius: 0.6, startAngle: 0.5, sweepAngle: 2 * Math.PI } });
        // Rows past the host's rails and ends (an Offset of a lofted wall reads them there): a box clamped to the
        // host's domain held none of these, and the solver ran out its budget on them.
        rims.push({ type: 'trim-rim', host, offset, uvCurve: { type: 'uv-line', start: [0, -0.16], end: [1, -0.16] } });
        rims.push({ type: 'trim-rim', host, offset, uvCurve: { type: 'uv-line', start: [-0.1, 1.2], end: [1.15, 1.2] } });
        rims.push({ type: 'trim-rim', host: cubicHost, offset, uvCurve: { type: 'uv-line', start: [-0.2, 0.5], end: [1.2, -0.1] } });
    }

    it('hold every point of the rim over any piece, and shrink with it', () => {
        const next = rng(9729);
        const misses: string[] = [];
        for (const c of rims) {
            for (let r = 0; r < 8; r++) {
                const [t0, t1] = piece(next, r);
                const box = railBox(c, t0, t1);
                for (let i = 0; i <= 120; i++) {
                    const t = t0 + ((t1 - t0) * i) / 120;
                    const out = outside(box, railPoint(c, t));
                    if (out > 1e-12 * size(box)) misses.push(`${(c as { uvCurve: { type: string } }).uvCurve.type} [${t0}, ${t1}] at ${t} by ${out}`);
                }
            }
            const small = railBox(c, 0.4, 0.4 + 1e-3);
            expect(Math.max(...[0, 1, 2].map((k) => small.hi[k] - small.lo[k]))).toBeLessThan(0.05);
        }
        expect(misses).toEqual([]);
    });
});

describe('patch-intersection rail boxes', () => {
    /** A level sheet z = 0.5 meeting the half cylinder about (1, 1) of radius 1: a half circle (as `PatchIntersectionEdge.vertexTolerance.test.ts`). */
    function halfCircle(): PatchIntersectionCurve {
        const sheet: RailPairValue = { railA: { type: 'segment', a: v(-1, -1, 0.5), b: v(3, -1, 0.5) }, railB: { type: 'segment', a: v(-1, 3, 0.5), b: v(3, 3, 0.5) } };
        const arc = (z: number): RailCurveValue => ({ type: 'arc', center: v(1, 1, z), radius: 1, normal: v(0, 0, 1), refAxis: v(1, 0, 0), startAngle: 0, sweepAngle: Math.PI });
        const ws = Array.from({ length: 5 }, (_, i) => i / 4);
        const points = ws.map((w) => v(1 + Math.cos(Math.PI * w), 1 + Math.sin(Math.PI * w), 0.5));
        return {
            type: 'patch-intersection', surfaces: [{ rails: sheet }, { rails: { railA: arc(-3), railB: arc(3) } }],
            nodes: points.map((p, i) => [(p.x + 1) / 4, (p.y + 1) / 4, ws[i], (p.z + 3) / 6]), points,
        };
    }

    it('hold every point of the curve over any piece, the arcs between its few nodes included', () => {
        const c = halfCircle();
        const next = rng(19729);
        const misses: string[] = [];
        for (let r = 0; r < 12; r++) {
            const [t0, t1] = piece(next, r);
            const box = railBox(c, t0, t1);
            for (let i = 0; i <= 100; i++) {
                const t = t0 + ((t1 - t0) * i) / 100;
                if (outside(box, railPoint(c, t)) > 1e-12) misses.push(`[${t0}, ${t1}] at ${t}`);
            }
        }
        expect(misses).toEqual([]);
    });
});

function translated(c: RailCurveValue, h: Vector3): RailCurveValue {
    switch (c.type) {
        case 'segment': return { type: 'segment', a: c.a.clone().add(h), b: c.b.clone().add(h) };
        case 'arc': case 'ellipse': return { ...c, center: c.center.clone().add(h) } as RailCurveValue;
        case 'trim-rim': case 'patch-intersection': return c;
        default: return { ...c, controls: c.controls.map((p) => p.clone().add(h)) } as RailCurveValue;
    }
}
