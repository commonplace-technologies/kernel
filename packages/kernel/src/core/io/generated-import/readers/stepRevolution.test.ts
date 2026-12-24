/**
 * Pipe bends written as a `SURFACE_OF_REVOLUTION` of a closed profile with
 * no pcurve (`stepRevolution.ts` `bendTurn`): the surface is closed both
 * ways, and only the way its two end rings run says which part of the turn
 * the face is. ABC 00073794, an eye bolt: its eye 7/8 of a turn and the
 * bend to its shank 74°, both left out of the part before.
 */
import { beforeAll, describe, expect, it } from 'vitest';
import { validateMesh } from '../../../half-edge/MeshValidator';
import { kernelQuery } from '../../../half-edge/KernelQuery';
import { loadMassProperties } from '../../../half-edge/MassPropertiesCore';
import { meshOf } from '../../../half-edge/ModelTable';
import { readStepBodies } from '../stepBodies';
import type { ImportNurbsCurve } from '../importNurbs';
import type { Vec3 } from '../ImportIR';
import { bendTurn } from './stepRevolution';
import { StepTestFile } from './stepReader.testFile.testutil';

beforeAll(async () => { await loadMassProperties(); }, 60_000);

const R = 9, r = 3, DEG = Math.PI / 180;

/**
 * A pipe bend about z from angle `a` to `b`, its circular profile a
 * rational cubic at angle 0 running up its outside (`up`) or down it.
 * `mark`: with the `VERTEX_LOOP` some writers add where the seams cross.
 */
const bend = (a: number, b: number, up = true, mark = false) => StepTestFile.solid((f) => {
    const s = up ? 1 : -1;
    const pts = [[R + r, 0], [R + r, 2 * r], [R - r, 2 * r], [R - r, 0], [R - r, -2 * r], [R + r, -2 * r], [R + r, 0]].map(([x, z]) => `#${f.point([x, 0, s * z])}`);
    const third = 1 / 3, w = [1, third, third, 1, third, third, 1].map((x) => (x === 1 ? '1.' : String(x)));
    const profile = f.add(`( BOUNDED_CURVE() B_SPLINE_CURVE(3,(${pts.join(',')}),.UNSPECIFIED.,.T.,.F.) B_SPLINE_CURVE_WITH_KNOTS((4,3,4),(0.,0.5,1.),.UNSPECIFIED.) `
        + `CURVE() GEOMETRIC_REPRESENTATION_ITEM() RATIONAL_B_SPLINE_CURVE((${w.join(',')})) REPRESENTATION_ITEM('') )`);
    const surface = f.add(`SURFACE_OF_REVOLUTION('',#${profile},#${f.add(`AXIS1_PLACEMENT('',#${f.point([0, 0, 0])},#${f.dir([0, 0, 1])})`)})`);
    const end = (t: number) => {
        const out = [Math.cos(t), Math.sin(t), 0], along = [-Math.sin(t), Math.cos(t), 0], c = out.map((x) => R * x), p = out.map((x) => (R + r) * x);
        const v = f.vertex(p);
        return { v, c, along, out, ring: f.add(`EDGE_CURVE('',#${v},#${v},#${f.add(`CIRCLE('',#${f.frame(c, along, out)},${r}.)`)},.T.)`) };
    };
    const from = end(a), to = end(b);
    const cap = (e: typeof from, far: boolean) => f.face([f.bound(f.loop([[e.ring, far]]), true)], f.add(`PLANE('',#${f.frame(e.c, e.along.map((x) => (far ? x : -x)), e.out)})`), true);
    const rings = [f.bound(f.loop([[to.ring, false]]), true), f.bound(f.loop([[from.ring, true]]), true)];
    if (mark) rings.unshift(f.bound(f.add(`VERTEX_LOOP('',#${from.v})`)));
    return [cap(from, false), cap(to, true), f.face(rings, surface, up)];
});

/** The bend read exactly, closed and valid; its volume. */
async function volume(bytes: Uint8Array): Promise<number> {
    const got = await readStepBodies(bytes);
    if (!got.ok) throw new Error(`${got.error.code}: ${got.error.message}`);
    expect(got.ledger.filter((e) => e.effect === 'lost' || (e.subject === 'shells' && e.effect === 'changed'))).toEqual([]);
    expect(got.bodies.length).toBe(1);
    const mesh = meshOf(got.bodies[0].model);
    expect(validateMesh(mesh, '+1', { expectClosed: true })).toEqual([]);
    return (kernelQuery(mesh)!.massProperties() as { volume: number }).volume * 1e9;
}

/** Pappus's centroid theorem. */
const pipe = (degrees: number) => Math.PI * r * r * R * degrees * DEG;

describe('a pipe bend as a revolution of a closed profile, with no pcurve', () => {
    for (const [a, b] of [[20, 94], [20, 335], [-40, 34], [-170, 145]]) {
        for (const up of [true, false]) {
            it(`from ${a}° to ${b}°, the profile running ${up ? 'up' : 'down'}: the part of the turn its end rings bound`, async () => {
                expect(Math.abs((await volume(bend(a * DEG, b * DEG, up))) / pipe(b - a) - 1)).toBeLessThan(1e-6);
            }, 60_000);
        }
    }

    it('with a VERTEX_LOOP marking where the seams cross', async () => {
        expect(Math.abs((await volume(bend(20 * DEG, 94 * DEG, true, true))) / pipe(74) - 1)).toBeLessThan(1e-6);
    }, 60_000);
});

describe('which revolutions are a bend', () => {
    const third = 1 / 3;
    const ring: ImportNurbsCurve = {
        degree: 3, knots: [0, 0, 0, 0, 1, 1, 1, 2, 2, 2, 2], weights: [1, third, third, 1, third, third, 1],
        controls: [[R + r, 0, 0], [R + r, 0, 2 * r], [R - r, 0, 2 * r], [R - r, 0, 0], [R - r, 0, -2 * r], [R + r, 0, -2 * r], [R + r, 0, 0]],
    };
    const O: Vec3 = [0, 0, 0], Z: Vec3 = [0, 0, 1];
    const at = (u: number, v: number): Vec3 => { const q = R + r * Math.cos(v); return [q * Math.cos(u), q * Math.sin(u), r * Math.sin(v)]; };
    const round = (f: (t: number) => Vec3) => Array.from({ length: 16 }, (_, i) => f((i * Math.PI) / 8));

    it('two rings the opposite ways round the profile: the turn between them, the long way when they run so', () => {
        const near = round((t) => at(0.5, -t)), far = round((t) => at(1.5, t));
        const [a, b] = bendTurn(ring, O, Z, [near, far], true)!;
        expect(a).toBeCloseTo(0.5, 12);
        expect(b).toBeCloseTo(1.5, 12);
        const [c, d] = bendTurn(ring, O, Z, [near, far], false)!;
        expect(c).toBeCloseTo(1.5, 12);
        expect(d).toBeCloseTo(0.5 + 2 * Math.PI, 12);
    });

    it('not a patch, a ring round the axis, one ring, two the same way, or an open profile', () => {
        const near = round((t) => at(0.5, -t)), far = round((t) => at(1.5, t));
        const patch = round((t) => at(1 + 0.2 * Math.cos(t), 0.2 * Math.sin(t))), about = round((t) => at(t, 0));
        for (const loops of [[], [patch], [about], [near], [near, near], [near, far, about]]) expect(bendTurn(ring, O, Z, loops, true)).toBeNull();
        const open: ImportNurbsCurve = { ...ring, controls: [...ring.controls.slice(0, 6), [R + r, 0, -0.1]] };
        expect(bendTurn(open, O, Z, [near, far], true)).toBeNull();
    });
});
