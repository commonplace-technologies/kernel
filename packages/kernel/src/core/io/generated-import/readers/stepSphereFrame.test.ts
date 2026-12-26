/**
 * Sphere faces the file's own axis does not suit (`stepSurface.ts`
 * `sphereOffThroughPoles`, `sphereAroundPoint`), whole tori given by a
 * `VERTEX_LOOP` alone, and B-spline edges with an end knot written twice.
 * Each stopped the exact read of its face, which was then left out of the
 * part or laid as facets.
 *
 * - ABC 00068847: a quarter sphere whose axis is square to the diameter its
 *   two great circles share, so one of them runs through a pole halfway.
 * - ABC 00067825: an eighth of a sphere, two of its arcs through the poles.
 * - ABC 00066202, 00077131: a dome cut by a wall, its foot more than half a
 *   great circle and its top marked by a `VERTEX_LOOP`.
 * - ABC 0007 00075830: a zone between a great circle through both poles and
 *   a smaller circle beside it.
 * - ABC 00066202: two whole tori among a body's faces.
 * - ABC 00069758: an edge's knots 8.7e-19 four times, then 0 three times.
 */
import { beforeAll, describe, expect, it } from 'vitest';
import { validateMesh } from '../../../half-edge/MeshValidator';
import { kernelQuery } from '../../../half-edge/KernelQuery';
import { loadMassProperties } from '../../../half-edge/MassPropertiesCore';
import { meshOf } from '../../../half-edge/ModelTable';
import { readStepBodies } from '../stepBodies';
import type { Vec3 } from '../ImportIR';
import { nurbsCurvePoint } from '../importNurbs';
import { StepTestFile } from './stepReader.testFile.testutil';
import { withoutEmptyEnds, withoutEmptySides } from './stepGeometry';
import { RevolvedSurface, sphereAroundPoint, sphereOffThroughPoles } from './stepSurface';

beforeAll(async () => { await loadMassProperties(); }, 60_000);

const R = 5, BALL = (4 / 3) * Math.PI * R ** 3, S = Math.SQRT1_2;

/** Read, every face exact, every body closed and valid; its faces and volume in mm³. */
async function built(bytes: Uint8Array): Promise<{ faces: number; volume: number }> {
    const r = await readStepBodies(bytes);
    if (!r.ok) throw new Error(`${r.error.code}: ${r.error.message}`);
    expect(r.ledger.filter((e) => e.effect === 'lost' || (e.subject === 'shells' && e.effect === 'changed'))).toEqual([]);
    let faces = 0, volume = 0;
    for (const b of r.bodies) {
        const mesh = meshOf(b.model);
        expect(validateMesh(mesh, '+1', { expectClosed: true })).toEqual([]);
        faces += mesh.faces.size;
        volume += (kernelQuery(mesh)!.massProperties() as { volume: number }).volume * 1e9;
    }
    return { faces, volume };
}

/** An arc of the circle about `n` through `o` with radius `r`, from `p` to `q` counter-clockwise about `n`. */
const arc = (b: StepTestFile, p: number, q: number, o: number[], n: number[], x: number[], r: number) =>
    b.add(`EDGE_CURVE('',#${p},#${q},#${b.add(`CIRCLE('',#${b.frame(o, n, x)},${r}.)`)},.T.)`);
const sphere = (b: StepTestFile, z: number[], x: number[]) => b.add(`SPHERICAL_SURFACE('',#${b.frame([0, 0, 0], z, x)},${R}.)`);
const plane = (b: StepTestFile, o: number[], n: number[], x: number[]) => b.add(`PLANE('',#${b.frame(o, n, x)})`);

/** A wedge of a ball along x between the half planes y > 0 of z = 0 and z > 0 of y = 0; its sphere about `z`. */
const wedge = (z: number[]) => StepTestFile.solid((b) => {
    const w = b.vertex([-R, 0, 0]), e = b.vertex([R, 0, 0]);
    const ridge = b.line(w, e, [-R, 0, 0], [R, 0, 0]);
    const floor = arc(b, e, w, [0, 0, 0], [0, 0, 1], [1, 0, 0], R), wall = arc(b, e, w, [0, 0, 0], [0, -1, 0], [1, 0, 0], R);
    return [
        b.face([b.bound(b.loop([[ridge, false], [floor, false]]), true)], plane(b, [0, 0, 0], [0, 0, -1], [1, 0, 0]), true),
        b.face([b.bound(b.loop([[ridge, true], [wall, true]]), true)], plane(b, [0, 0, 0], [0, -1, 0], [1, 0, 0]), true),
        b.face([b.bound(b.loop([[floor, true], [wall, false]]), true)], sphere(b, z, [1, 0, 0]), true),
    ];
});

describe('a sphere face with an edge through a pole of the file\'s axis', () => {
    it('a quarter ball: the sphere taken about the diameter its two great circles share', async () => {
        const got = await built(wedge([0, 0, 1]));
        expect(got.faces).toBe(3);
        expect(Math.abs(got.volume / (BALL / 4) - 1)).toBeLessThan(1e-6);
    }, 60_000);

    it('the pole anywhere along the edge, between two of its samples too', async () => {
        const a = 0.2345;
        // The wall's great circle runs through (sin a, 0, cos a).
        const file = StepTestFile.solid((b) => {
            const w = b.vertex([-R, 0, 0]), e = b.vertex([R, 0, 0]);
            const ridge = b.line(w, e, [-R, 0, 0], [R, 0, 0]);
            const floor = arc(b, e, w, [0, 0, 0], [0, 0, 1], [1, 0, 0], R), wall = arc(b, e, w, [0, 0, 0], [0, -1, 0], [1, 0, 0], R);
            return [
                b.face([b.bound(b.loop([[ridge, false], [floor, false]]), true)], plane(b, [0, 0, 0], [0, 0, -1], [1, 0, 0]), true),
                b.face([b.bound(b.loop([[ridge, true], [wall, true]]), true)], plane(b, [0, 0, 0], [0, -1, 0], [1, 0, 0]), true),
                b.face([b.bound(b.loop([[floor, true], [wall, false]]), true)], sphere(b, [Math.sin(a), 0, Math.cos(a)], [0, 1, 0]), true),
            ];
        });
        const got = await built(file);
        expect(Math.abs(got.volume / (BALL / 4) - 1)).toBeLessThan(1e-6);
    }, 60_000);

    it('an eighth of a ball, its axis through the middle of one arc', async () => {
        const got = await built(StepTestFile.solid((b) => {
            const o = b.vertex([0, 0, 0]), x = b.vertex([R, 0, 0]), y = b.vertex([0, R, 0]), z = b.vertex([0, 0, R]);
            const [ox, oy, oz] = [[x, [R, 0, 0]], [y, [0, R, 0]], [z, [0, 0, R]]].map(([v, p]) => b.line(o, v as number, [0, 0, 0], p as number[]));
            const xy = arc(b, x, y, [0, 0, 0], [0, 0, 1], [1, 0, 0], R), yz = arc(b, y, z, [0, 0, 0], [1, 0, 0], [0, 1, 0], R), zx = arc(b, z, x, [0, 0, 0], [0, 1, 0], [0, 0, 1], R);
            return [
                b.face([b.bound(b.loop([[oy, true], [xy, false], [ox, false]]), true)], plane(b, [0, 0, 0], [0, 0, -1], [1, 0, 0]), true),
                b.face([b.bound(b.loop([[oz, true], [yz, false], [oy, false]]), true)], plane(b, [0, 0, 0], [-1, 0, 0], [0, 1, 0]), true),
                b.face([b.bound(b.loop([[ox, true], [zx, false], [oz, false]]), true)], plane(b, [0, 0, 0], [0, -1, 0], [1, 0, 0]), true),
                b.face([b.bound(b.loop([[xy, true], [yz, true], [zx, true]]), true)], sphere(b, [0, S, S], [1, 0, 0]), true),
            ];
        }));
        expect(got.faces).toBe(4);
        expect(Math.abs(got.volume / (BALL / 8) - 1)).toBeLessThan(1e-6);
    }, 60_000);

    const unit = new RevolvedSurface('SPHERICAL_SURFACE', { o: [0, 0, 0], x: [1, 0, 0], y: [0, 1, 0], z: [0, 0, 1] }, { kind: 'circle', rc: 0, a: 1 });
    /** Half a great circle from (1, 0, 0) to (−1, 0, 0) through `(0, cos t, sin t)`, or back. */
    const half = (t: number, back = false) => {
        const mid: Vec3 = [0, Math.cos(t), Math.sin(t)];
        const points = Array.from({ length: 33 }, (_, i): Vec3 => { const a = (Math.PI * i) / 32; return [Math.cos(a), mid[1] * Math.sin(a), mid[2] * Math.sin(a)]; });
        return { points: back ? points.reverse() : points, arc: { center: [0, 0, 0] as Vec3, normal: [0, -mid[2], mid[1]] as Vec3, refAxis: [1, 0, 0] as Vec3, radius: 1, startAngle: 0, sweepAngle: Math.PI } };
    };

    it('leaves the axis when no edge runs through a pole, or the face is the far side of its loop', () => {
        const clear = [half(0), half(1, true)], through = [half(0), half(Math.PI / 2, true)];
        expect(sphereOffThroughPoles(unit, clear, true, 1e-6, 1e-9)).toBe(unit);
        // Three quarters of the ball: the same two edges, the face on their other side.
        expect(sphereOffThroughPoles(unit, through, false, 1e-6, 1e-9)).toBe(unit);
        const z = sphereOffThroughPoles(unit, through, true, 1e-6, 1e-9).frame.z;
        expect(Math.abs(z[0])).toBeCloseTo(1, 12);
    });

    it('finds an axis clear of a rim that is more than half a great circle about its point', () => {
        // The foot of a dome from −0.4 rad round to π + 0.4, closed by a wall across it over the top's side.
        const foot = Array.from({ length: 33 }, (_, i): Vec3 => { const a = -0.4 + ((Math.PI + 0.8) * i) / 32; return [Math.cos(a), Math.sin(a), 0]; });
        const h = Math.cos(0.4);
        const wall = Array.from({ length: 33 }, (_, i): Vec3 => { const a = Math.PI - (Math.PI * i) / 32; return [h * Math.cos(a), -Math.sin(0.4), h * Math.sin(a)]; });
        const s = sphereAroundPoint(unit, [0, 0, 1], [...foot, ...wall], 1e-9)!;
        // Both poles outside the dome (below its foot, or past its wall), and well clear of its rim.
        for (const p of [s.frame.z, s.frame.z.map((c) => -c)]) expect(p[2] < 0 || p[1] < -Math.sin(0.4)).toBe(true);
        for (const p of [...foot, ...wall]) expect(s.local(p).rho).toBeGreaterThan(0.2);
    });
});

describe('a zone of a sphere between two parallel circles', () => {
    // The foot is the great circle about y, which runs through both poles of the file's axis z.
    const c = 2, r = Math.sqrt(R * R - c * c), volume = Math.PI * c * (R * R - (c * c) / 3);
    const slab = (z: number[], x: number[]) => StepTestFile.solid((b) => {
        const p = b.vertex([R, 0, 0]), q = b.vertex([0, c, r]);
        const foot = arc(b, p, p, [0, 0, 0], [0, -1, 0], [1, 0, 0], R);
        const top = b.add(`EDGE_CURVE('',#${q},#${q},#${b.add(`CIRCLE('',#${b.frame([0, c, 0], [0, 1, 0], [0, 0, 1])},${r})`)},.T.)`);
        return [
            b.face([b.bound(b.loop([[foot, true]]), true)], plane(b, [0, 0, 0], [0, -1, 0], [1, 0, 0]), true),
            b.face([b.bound(b.loop([[top, true]]), true)], plane(b, [0, c, 0], [0, 1, 0], [1, 0, 0]), true),
            b.face([b.bound(b.loop([[foot, false]]), true), b.bound(b.loop([[top, false]]))], sphere(b, z, x), true),
        ];
    });
    for (const [name, z, x] of [['square to the file\'s axis', [0, 0, 1], [1, 0, 0]], ['at a slant to it', [0, 0.6, 0.8], [1, 0, 0]], ['round it', [0, 1, 0], [1, 0, 0]]] as const) {
        it(`is read about the circles' own axis, ${name}`, async () => {
            const got = await built(slab([...z], [...x]));
            expect(Math.abs(got.volume / volume - 1)).toBeLessThan(1e-6);
        }, 60_000);
    }
});

describe('a dome cut by a wall, its top marked by a VERTEX_LOOP', () => {
    it('is read about an axis clear of its foot and its wall', async () => {
        const c = 2, r = Math.sqrt(R * R - c * c);
        const got = await built(StepTestFile.solid((b) => {
            const p = b.vertex([c, -r, 0]), q = b.vertex([c, r, 0]);
            const foot = b.line(p, q, [c, -r, 0], [c, r, 0]);
            // The foot's great circle the long way round, from q by −x to p; the wall's circle over the top from q to p.
            const long = arc(b, q, p, [0, 0, 0], [0, 0, 1], [1, 0, 0], R);
            const over = b.add(`EDGE_CURVE('',#${q},#${p},#${b.add(`CIRCLE('',#${b.frame([c, 0, 0], [1, 0, 0], [0, 1, 0])},${r})`)},.T.)`);
            return [
                b.face([b.bound(b.loop([[foot, false], [long, false]]), true)], plane(b, [0, 0, 0], [0, 0, -1], [1, 0, 0]), true),
                b.face([b.bound(b.loop([[foot, true], [over, true]]), true)], plane(b, [c, 0, 0], [1, 0, 0], [0, 1, 0]), true),
                b.face([b.bound(b.add(`VERTEX_LOOP('',#${b.vertex([0, 0, R])})`)), b.bound(b.loop([[long, true], [over, false]]), true)], sphere(b, [0, 0, 1], [1, 0, 0]), true),
            ];
        }));
        expect(got.faces).toBe(3);
        const cap = (Math.PI * (R - c) ** 2 * (3 * R - (R - c))) / 3;
        expect(Math.abs(got.volume / ((BALL - cap) / 2) - 1)).toBeLessThan(1e-6);
    }, 60_000);
});

describe('a whole torus given by a VERTEX_LOOP alone', () => {
    const TORUS = 2 * Math.PI * Math.PI * 20 * 4 * 4;
    const torus = (b: StepTestFile, z: number) => b.face([b.bound(b.add(`VERTEX_LOOP('',#${b.vertex([24, 0, z])})`))], b.add(`TOROIDAL_SURFACE('',#${b.frame([0, 0, z])},20.,4.)`), true);

    it('alone in its body', async () => {
        const got = await built(StepTestFile.solid((b) => [torus(b, 0)]));
        expect(Math.abs(got.volume / TORUS - 1)).toBeLessThan(1e-6);
    }, 60_000);

    it('among a body\'s other faces', async () => {
        const got = await built(StepTestFile.solid((b) => [torus(b, 0), torus(b, 30)]));
        expect(got.faces).toBe(8);
        expect(Math.abs(got.volume / (2 * TORUS) - 1)).toBeLessThan(1e-6);
    }, 60_000);
});

describe('withoutEmptyEnds', () => {
    const p = (x: number): Vec3 => [x, x * x, 0];
    const curve = (knots: number[], n: number) => ({ degree: 3, knots, controls: Array.from({ length: n }, (_, i) => p(i)), weights: Array(n).fill(1) as number[] });

    it('leaves out the controls before an end knot written twice a rounding apart, out of order too (ABC 00069758)', () => {
        const tiny = 8.67361737988404e-19;
        const c = withoutEmptyEnds(curve([tiny, tiny, tiny, tiny, 0, 0, 0, 0.004, 0.007, 0.007, 0.007, 0.007], 8));
        expect(c.controls).toEqual([3, 4, 5, 6, 7].map(p));
        expect(c.knots).toEqual([tiny, tiny, tiny, tiny, 0.004, 0.007, 0.007, 0.007, 0.007]);
        expect(nurbsCurvePoint(c, tiny)).toEqual(p(3));
    });

    it('at the far end as at the near one', () => {
        const c = withoutEmptyEnds(curve([0, 0, 0, 0, 0.5, 1, 1, 1, 1, 1, 1], 7));
        expect(c.controls).toEqual([0, 1, 2, 3, 4].map(p));
        expect(c.knots).toEqual([0, 0, 0, 0, 0.5, 1, 1, 1, 1]);
    });

    it('leaves a clamped curve as it is', () => {
        const c = curve([0, 0, 0, 0, 1, 1, 1, 1], 4);
        expect(withoutEmptyEnds(c)).toBe(c);
    });
});

describe('withoutEmptySides', () => {
    /** A net whose point (i, j) is `[i, j, 0]`, weight `1 + i + 10j`. */
    const net = (degreeU: number, knotsU: number[], degreeV: number, knotsV: number[]) => {
        const countU = knotsU.length - degreeU - 1, countV = knotsV.length - degreeV - 1;
        const at = Array.from({ length: countU * countV }, (_, k) => [Math.floor(k / countV), k % countV]);
        return { degreeU, degreeV, countU, countV, knotsU, knotsV, controls: at.map(([i, j]) => [i, j, 0] as [number, number, number]), weights: at.map(([i, j]) => 1 + i + 10 * j) };
    };

    it('drops the rows and columns of an end knot written too many times (ABC 0007 00072779)', () => {
        const s = withoutEmptySides(net(3, [0, 0, 0, 0, 0, 0, 0, 1, 1, 1, 1], 1, [0, 0, 1, 2, 2, 2]));
        expect([s.countU, s.countV]).toEqual([4, 3]);
        expect(s.knotsU).toEqual([0, 0, 0, 0, 1, 1, 1, 1]);
        expect(s.knotsV).toEqual([0, 0, 1, 2, 2]);
        expect(s.controls).toEqual([3, 4, 5, 6].flatMap((i) => [0, 1, 2].map((j) => [i, j, 0])));
        expect(s.weights).toEqual(s.controls.map(([i, j]) => 1 + i + 10 * j));
    });

    it('leaves a surface with clamped ends as it is', () => {
        const s = net(1, [0, 0, 1, 1], 1, [0, 0, 1, 1]);
        expect(withoutEmptySides(s)).toBe(s);
    });
});
