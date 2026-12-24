/**
 * Edges the reader measured too coarsely or took for something else, so
 * their faces were left out of the part (`stepEdgeConics.ts`,
 * `stepTrimChains.ts` `spanPoints`): a rod of radius 7.6 mm or
 * half of one.
 *
 * - ABC 00069183: an arc between two vertices 1.9e-5 mm apart, nearer than
 *   the file's uncertainty, taken for a whole circle whose vertices differ.
 * - ABC 0007 00072932: an arc 2.8e-6 m long that turns 8.8e-7 of a radian,
 *   taken for the same by its angle alone.
 * - ABC 00065144: a B-spline rim on its cylinder at the points measured and
 *   off it between them, by more than the reader then allowed its trim.
 * - ABC 0007 00079561: a B-spline strip 5 µm across, nearer than the reader
 *   takes for a closed surface's ends or a pole, between two edges whose two
 *   knots are both written 0.
 */
import { beforeAll, describe, expect, it } from 'vitest';
import { validateMesh } from '../../../half-edge/MeshValidator';
import { kernelQuery } from '../../../half-edge/KernelQuery';
import { loadMassProperties } from '../../../half-edge/MassPropertiesCore';
import { meshOf } from '../../../half-edge/ModelTable';
import { readStepBodies } from '../stepBodies';
import { StepTestFile } from './stepReader.testFile.testutil';
import { spanPoints } from './stepTrimChains';

beforeAll(async () => { await loadMassProperties(); }, 60_000);

const R = 7.6, H = 10, SLOPE = 0.5, ROD = Math.PI * R * R * H;

/** Half the rod (y > 0), its top arc cut at angles `cuts`. */
const halfRod = (cuts: number[], uncertainty: string) => StepTestFile.solid((f) => {
    const on = (t: number, z: number) => [R * Math.cos(t), R * Math.sin(t), z];
    const row = (z: number, angles: number[]) => {
        const v = angles.map((t) => f.vertex(on(t, z))), circle = f.add(`CIRCLE('',#${f.frame([0, 0, z])},${R})`);
        return { v, arcs: v.slice(1).map((q, i): [number, boolean] => [f.add(`EDGE_CURVE('',#${v[i]},#${q},#${circle},.T.)`), true]) };
    };
    const back = (es: [number, boolean][]) => [...es].reverse().map(([e, s]): [number, boolean] => [e, !s]);
    const foot = row(0, [0, Math.PI]), top = row(H, [0, ...cuts, Math.PI]), last = top.v.length - 1;
    const right = f.line(foot.v[0], top.v[0], on(0, 0), on(0, H)), left = f.line(foot.v[1], top.v[last], on(Math.PI, 0), on(Math.PI, H));
    const under = f.line(foot.v[1], foot.v[0], on(Math.PI, 0), on(0, 0)), over = f.line(top.v[last], top.v[0], on(Math.PI, H), on(0, H));
    const wall = (es: [number, boolean][], surface: number, same: boolean) => f.face([f.bound(f.loop(es), true)], surface, same);
    return [
        wall([...back(foot.arcs), [under, false]], f.plane(0), false),
        wall([...top.arcs, [over, true]], f.plane(H), true),
        wall([[under, true], [right, true], [over, false], [left, false]], f.add(`PLANE('',#${f.frame([0, 0, 0], [0, -1, 0])})`), true),
        wall([...foot.arcs, [left, true], ...back(top.arcs), [right, false]], f.add(`CYLINDRICAL_SURFACE('',#${f.frame([0, 0, 0])},${R})`), true),
    ];
}, { uncertainty });

/** Read, every face exact, closed and valid; its volume in mm³. */
async function volume(bytes: Uint8Array): Promise<number> {
    const got = await readStepBodies(bytes);
    if (!got.ok) throw new Error(`${got.error.code}: ${got.error.message}`);
    expect(got.ledger.filter((e) => e.effect === 'lost' || (e.subject === 'shells' && e.effect === 'changed'))).toEqual([]);
    const mesh = meshOf(got.bodies[0].model);
    expect(validateMesh(mesh, '+1', { expectClosed: true })).toEqual([]);
    return (kernelQuery(mesh)!.massProperties() as { volume: number }).volume * 1e9;
}

describe('a rim edge the reader left its faces out for', () => {
    it('an arc shorter than the file\'s uncertainty is that arc, not a circle that fails to close', async () => {
        const got = await volume(halfRod([1, 1 + 1.9e-5 / R], '1.E-03'));
        expect(Math.abs(got / (ROD / 2) - 1)).toBeLessThan(1e-6);
    }, 60_000);

    it('an arc longer than the file\'s uncertainty is that arc, however small its angle', async () => {
        const got = await volume(halfRod([1, 1 + 8e-7], '1.E-07'));
        expect(Math.abs(got / (ROD / 2) - 1)).toBeLessThan(1e-6);
    }, 60_000);

    it('a B-spline rim off its cylinder only between its knots is measured there', async () => {
        // Cubic Hermite pieces from knot to knot, their ends on the cylinder and their tangents a little long; cut aslant.
        const N = 32, h = (2 * Math.PI) / N, long = 1.01;
        const file = StepTestFile.solid((f) => {
            const at = (x: number, y: number) => [R * x, R * y, H + SLOPE * R * x];
            const pts = [f.point(at(1, 0))];
            for (let i = 0; i < N; i++) {
                const a = i * h, b = a + h, t = (long * h) / 3, [ca, sa, cb, sb] = [Math.cos(a), Math.sin(a), Math.cos(b), Math.sin(b)];
                pts.push(f.point(at(ca - t * sa, sa + t * ca)), f.point(at(cb + t * sb, sb - t * cb)), f.point(i === N - 1 ? at(1, 0) : at(cb, sb)));
            }
            const mults = [4, ...Array.from({ length: N - 1 }, () => 3), 4], knots = Array.from({ length: N + 1 }, (_, i) => `${i}.`);
            const curve = f.add(`B_SPLINE_CURVE_WITH_KNOTS('',3,(${pts.map((p) => `#${p}`).join(',')}),.UNSPECIFIED.,.T.,.F.,(${mults.join(',')}),(${knots.join(',')}),.UNSPECIFIED.)`);
            const v = f.vertex(at(1, 0)), rim = f.add(`EDGE_CURVE('',#${v},#${v},#${curve},.T.)`), foot = f.ring(0, R, 0), n = Math.hypot(SLOPE, 1);
            return [
                f.disc(foot, 0, false),
                f.face([f.bound(f.loop([[rim, true]]), true)], f.add(`PLANE('',#${f.frame([0, 0, H], [-SLOPE / n, 0, 1 / n], [1 / n, 0, SLOPE / n])})`), true),
                f.face([f.bound(f.loop([[foot, true]]), true), f.bound(f.loop([[rim, false]]))], f.add(`CYLINDRICAL_SURFACE('',#${f.frame([0, 0, 0])},${R})`), true),
            ];
        }, { uncertainty: '1.E-05' });
        expect(Math.abs((await volume(file)) / ROD - 1)).toBeLessThan(1e-3);
    }, 60_000);

    it('a B-spline strip narrower than the gap a closed surface\'s ends may leave, its short edges\' knots 0 and 0', async () => {
        const w = 2e-3, L = H - w;
        const file = StepTestFile.solid((f) => {
            const row = (z: number) => {
                const a = f.vertex([R, 0, z]), b = f.vertex([-R, 0, z]);
                return { a, b, arc: f.add(`EDGE_CURVE('',#${a},#${b},#${f.add(`CIRCLE('',#${f.frame([0, 0, z])},${R})`)},.T.)`), chord: f.line(b, a, [-R, 0, z], [R, 0, z]) };
            };
            const foot = row(0), mid = row(L), top = row(H);
            const right = f.line(foot.a, mid.a, [R, 0, 0], [R, 0, L]), left = f.line(foot.b, mid.b, [-R, 0, 0], [-R, 0, L]);
            const short = (p: number, q: number, x: number) => {
                const c = [0, 1, 2, 3].map((i) => `#${f.point([x, 0, L + (w * i) / 3])}`);
                return f.add(`EDGE_CURVE('',#${p},#${q},#${f.add(`B_SPLINE_CURVE_WITH_KNOTS('',3,(${c.join(',')}),.UNSPECIFIED.,.F.,.F.,(4,4),(0.,0.),.UNSPECIFIED.)`)},.T.)`);
            };
            const r2 = short(mid.a, top.a, R), l2 = short(mid.b, top.b, -R);
            // Half a turn as two rational quadratics (v), straight up (u); its normal points in.
            const net = [L, H].map((z) => `(${[[1, 0], [1, 1], [0, 1], [-1, 1], [-1, 0]].map(([x, y]) => `#${f.point([R * x, R * y, z])}`).join(',')})`), k = `(1.,${Math.SQRT1_2},1.,${Math.SQRT1_2},1.)`;
            const strip = f.add(`( BOUNDED_SURFACE() B_SPLINE_SURFACE(1,2,(${net.join(',')}),.UNSPECIFIED.,.F.,.F.,.F.) B_SPLINE_SURFACE_WITH_KNOTS((2,2),(3,2,3),(0.,1.),(0.,1.,2.),.UNSPECIFIED.) `
                + `GEOMETRIC_REPRESENTATION_ITEM() RATIONAL_B_SPLINE_SURFACE((${k},${k})) REPRESENTATION_ITEM('') SURFACE() )`);
            const wall = (es: [number, boolean][], surface: number, same: boolean) => f.face([f.bound(f.loop(es), true)], surface, same);
            const back = f.frame([0, 0, 0], [0, -1, 0]);
            return [
                wall([[foot.chord, false], [foot.arc, false]], f.plane(0), false),
                wall([[top.arc, true], [top.chord, true]], f.plane(H), true),
                wall([[foot.chord, true], [right, true], [r2, true], [top.chord, false], [l2, false], [left, false]], f.add(`PLANE('',#${back})`), true),
                wall([[foot.arc, true], [left, true], [mid.arc, false], [right, false]], f.add(`CYLINDRICAL_SURFACE('',#${f.frame([0, 0, 0])},${R})`), true),
                wall([[mid.arc, true], [l2, true], [top.arc, false], [r2, false]], strip, false),
            ];
        }, { uncertainty: '1.E-03' });
        expect(Math.abs((await volume(file)) / (ROD / 2) - 1)).toBeLessThan(1e-6);
    }, 60_000);

    it('at the quarters of each knot span; none for a line or an arc, measured at its samples', () => {
        const pointAt = (t: number) => [t, 0, 0];
        const nurbs = { degree: 1, knots: [0, 0, 4, 12, 12], controls: [[0, 0, 0], [4, 0, 0], [12, 0, 0]] as [number, number, number][], weights: [1, 1, 1] };
        expect(spanPoints({ domain: [0, 12], pointAt, nurbs }).map((p) => p[0])).toEqual([1, 2, 3, 6, 8, 10]);
        expect(spanPoints({ domain: [0, 1], pointAt })).toEqual([]);
    });
});
