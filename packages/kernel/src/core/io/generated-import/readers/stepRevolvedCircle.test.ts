/**
 * A `SURFACE_OF_REVOLUTION` of a whole circle in a plane through its axis
 * (`stepRevolvedCircle.ts`): a whole torus, read as a `TOROIDAL_SURFACE`
 * is. As the revolution's NURBS form it closes both ways, and a trim with
 * no pcurve that runs round or across either seam could not be placed on
 * it (ABC 00069314: a body left out, three more laid as facets). And one
 * face of an open shell on a torus is that face, not the whole torus.
 */
import { beforeAll, describe, expect, it } from 'vitest';
import { validateMesh } from '../../../half-edge/MeshValidator';
import { kernelQuery } from '../../../half-edge/KernelQuery';
import { loadMassProperties } from '../../../half-edge/MassPropertiesCore';
import { meshOf } from '../../../half-edge/ModelTable';
import { readStepBodies } from '../stepBodies';
import { StepTestFile } from './stepReader.testFile.testutil';
import { revolvedCircle } from './stepRevolvedCircle';
import type { ImportNurbsCurve } from '../importNurbs';

beforeAll(async () => { await loadMassProperties(); }, 60_000);

const R = 20, r = 4;
/** The square a rational quadratic circle's controls stand on, and their weights. */
const SQ = [[1, 0], [1, 1], [0, 1], [-1, 1], [-1, 0], [-1, -1], [0, -1], [1, -1], [1, 0]];
const W = SQ.map((_, j) => (j % 2 ? Math.SQRT1_2 : 1));
const KNOTS = [0, 0, 0, 1, 1, 2, 2, 3, 3, 4, 4, 4];

/** The tube's circle in the x–z plane about (R, 0, 0), as a rational quadratic; turned the other way when `back`. */
const tube = (back = false): ImportNurbsCurve => {
    const sq = back ? SQ.map(([c, s]) => [c, -s]) : SQ;
    return { degree: 2, knots: KNOTS, controls: sq.map(([c, s]) => [R + r * c, 0, r * s]), weights: W };
};

describe('revolvedCircle', () => {
    it('reads a whole circle turned about an axis in its plane as the torus it is', () => {
        const got = revolvedCircle(tube(), [0, 0, 0], [0, 0, 1], 1e-9)!;
        expect(got.surface.type).toBe('TOROIDAL_SURFACE');
        expect(got.surface.meridian).toEqual({ kind: 'circle', rc: R, a: r });
        expect(got.surface.distanceTo([R + r, 0, 0])).toBeLessThan(1e-12);
    });

    it('says which way the revolution\'s own normal points', () => {
        expect(revolvedCircle(tube(), [0, 0, 0], [0, 0, 1], 1e-9)!.outward).not.toBe(revolvedCircle(tube(true), [0, 0, 0], [0, 0, 1], 1e-9)!.outward);
    });

    it('leaves an arc, a line, a circle off the axis\'s plane and one about the axis as they are', () => {
        const arc: ImportNurbsCurve = { degree: 2, knots: [0, 0, 0, 1, 1, 1], controls: SQ.slice(0, 3).map(([c, s]) => [R + r * c, 0, r * s]), weights: W.slice(0, 3) };
        const line: ImportNurbsCurve = { degree: 1, knots: [0, 0, 1, 1], controls: [[R, 0, 0], [R, 0, r]], weights: [1, 1] };
        const tilted: ImportNurbsCurve = { ...tube(), controls: SQ.map(([c, s]) => [R + r * c, r * s, r * s]) };
        const about: ImportNurbsCurve = { ...tube(), controls: SQ.map(([c, s]) => [r * c, 0, r * s]) };
        for (const c of [arc, line, tilted, about]) expect(revolvedCircle(c, [0, 0, 0], [0, 0, 1], 1e-9)).toBeNull();
    });
});

/** The revolution of the tube's circle about +z, its profile a B-spline. */
function ring(b: StepTestFile, back = false): number {
    const c = tube(back);
    const profile = b.add(`( BOUNDED_CURVE() B_SPLINE_CURVE(2,(${c.controls.map((p) => `#${b.point(p)}`).join(',')}),.UNSPECIFIED.,.T.,.F.) `
        + `B_SPLINE_CURVE_WITH_KNOTS((3,2,2,2,3),(0.,1.,2.,3.,4.),.UNSPECIFIED.) CURVE() GEOMETRIC_REPRESENTATION_ITEM() `
        + `RATIONAL_B_SPLINE_CURVE((${c.weights.map((w) => (Number.isInteger(w) ? `${w}.` : `${w}`)).join(',')})) REPRESENTATION_ITEM('') )`);
    return b.add(`SURFACE_OF_REVOLUTION('',#${profile},#${b.add(`AXIS1_PLACEMENT('',#${b.point([0, 0, 0])},#${b.dir([0, 0, 1])})`)})`);
}

/** A tube's meridian circle at angle `a` about +z (the circle's own normal along the turn), its one vertex on the ring's outer equator. */
function meridian(b: StepTestFile, a: number): number {
    const c = [R * Math.cos(a), R * Math.sin(a), 0], out = [Math.cos(a), Math.sin(a), 0], turn = [-Math.sin(a), Math.cos(a), 0];
    const v = b.vertex([c[0] + r * out[0], c[1] + r * out[1], 0]);
    return b.add(`EDGE_CURVE('',#${v},#${v},#${b.add(`CIRCLE('',#${b.frame(c, turn, out)},${r}.)`)},.T.)`);
}

describe('a whole torus written as a revolution of a circle, in two halves', () => {
    for (const back of [false, true]) {
        it(`is read exact, its profile turning ${back ? 'clockwise' : 'counter-clockwise'}`, async () => {
            const bytes = StepTestFile.solid((b) => {
                const m0 = meridian(b, 0), m1 = meridian(b, Math.PI), s = ring(b, back);
                return [
                    b.face([b.bound(b.loop([[m0, true]])), b.bound(b.loop([[m1, false]]))], s, !back),
                    b.face([b.bound(b.loop([[m1, true]])), b.bound(b.loop([[m0, false]]))], s, !back),
                ];
            });
            const read = await readStepBodies(bytes);
            if (!read.ok) throw new Error(read.error.message);
            expect(read.ledger.filter((e) => e.effect === 'lost' || e.subject === 'faceted bodies' || (e.subject === 'shells' && e.effect === 'changed'))).toEqual([]);
            expect(read.bodies).toHaveLength(1);
            const mesh = meshOf(read.bodies[0].model);
            expect(validateMesh(mesh, '+1', { expectClosed: true })).toEqual([]);
            const volume = (kernelQuery(mesh)!.massProperties() as { volume: number }).volume * 1e9;
            expect(Math.abs(volume / (2 * Math.PI * Math.PI * R * r * r) - 1)).toBeLessThan(1e-6);
        }, 60_000);
    }
});

/** An arc of the circle about `n` through `o`, radius `rad`, from vertex `p` to `q` counter-clockwise about `n` from `x`. */
const arc = (b: StepTestFile, p: number, q: number, o: number[], n: number[], x: number[], rad: number) =>
    b.add(`EDGE_CURVE('',#${p},#${q},#${b.add(`CIRCLE('',#${b.frame(o, n, x)},${rad}.)`)},.T.)`);

describe('a strip of a torus, across both its seams, alone in an open shell', () => {
    // A quarter of the tube, from its outer equator (the profile's seam) over to its top, and a turn from −a to a across the revolution's seam.
    const a = 0.5;
    const polar = (t: number, rho: number, z: number) => [rho * Math.cos(t), rho * Math.sin(t), z];
    for (const surface of ['SURFACE_OF_REVOLUTION', 'TOROIDAL_SURFACE'] as const) {
        // As a revolution, the body was left out (ABC 00069314); as a torus, the one face of an open shell became the whole torus.
        it(`is read as the strip, on a ${surface}`, async () => {
            const bytes = StepTestFile.sheet((b) => {
                const p0 = b.vertex(polar(-a, R + r, 0)), p1 = b.vertex(polar(a, R + r, 0)), p2 = b.vertex(polar(a, R, r)), p3 = b.vertex(polar(-a, R, r));
                const equator = arc(b, p0, p1, [0, 0, 0], [0, 0, 1], [Math.cos(-a), Math.sin(-a), 0], R + r);
                const top = arc(b, p3, p2, [0, 0, r], [0, 0, 1], [Math.cos(-a), Math.sin(-a), 0], R);
                const up = (t: number, from: number, to: number) => arc(b, from, to, polar(t, R, 0), [Math.sin(t), -Math.cos(t), 0], [Math.cos(t), Math.sin(t), 0], r);
                const right = up(a, p1, p2), left = up(-a, p0, p3);
                const on = surface === 'TOROIDAL_SURFACE' ? b.add(`TOROIDAL_SURFACE('',#${b.frame([0, 0, 0])},${R}.,${r}.)`) : ring(b);
                return [b.face([b.bound(b.loop([[equator, true], [right, true], [top, false], [left, false]]), true)], on, true)];
            });
            const read = await readStepBodies(bytes);
            if (!read.ok) throw new Error(read.error.message);
            expect(read.ledger.filter((e) => e.effect === 'lost' || e.subject === 'faceted bodies' || e.subject === 'faceted faces')).toEqual([]);
            expect(read.bodies).toHaveLength(1);
            expect(read.bodies[0].open).toBe(true);
            const area = (kernelQuery(meshOf(read.bodies[0].model))!.massProperties() as { area: number }).area * 1e6;
            expect(Math.abs(area / (2 * a * r * (R * Math.PI / 2 + r)) - 1)).toBeLessThan(1e-6);
        }, 60_000);
    }
});

describe('a band of a sphere, alone in an open shell', () => {
    // One face of an open shell bounded by its loops is a sheet, on a sphere as on a torus: not the whole sphere.
    it('is read as the band', async () => {
        const S = 10, h = 6, rho = Math.sqrt(S * S - h * h);
        const bytes = StepTestFile.sheet((b) => {
            const below = b.ring(-h, rho, 0), above = b.ring(h, rho, 0);
            const sphere = b.add(`SPHERICAL_SURFACE('',#${b.frame([0, 0, 0])},${S}.)`);
            return [b.face([b.bound(b.loop([[below, true]]), true), b.bound(b.loop([[above, false]]))], sphere, true)];
        });
        const read = await readStepBodies(bytes);
        if (!read.ok) throw new Error(read.error.message);
        expect(read.ledger.filter((e) => e.effect === 'lost' || e.subject === 'faceted bodies' || e.subject === 'faceted faces')).toEqual([]);
        expect(read.bodies).toHaveLength(1);
        expect(read.bodies[0].open).toBe(true);
        const area = (kernelQuery(meshOf(read.bodies[0].model))!.massProperties() as { area: number }).area * 1e6;
        expect(Math.abs(area / (2 * Math.PI * S * 2 * h) - 1)).toBeLessThan(1e-6);
    }, 60_000);
});
