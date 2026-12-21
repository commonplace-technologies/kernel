/**
 * A face on a ring torus bounded by holes alone (`stepHoledTorus.ts`):
 * the whole torus less its holes, as Onshape writes a ring with posts
 * through it (ABC 00074548 Part 9: four hole loops and a `VERTEX_LOOP`
 * where the seams would cross, no outer loop). Read as its loops alone it
 * was the holes' complement in the box round them, which the oracle
 * refused, and the shell came in as facets (two of which coincided, which
 * validator rule 36 then refused). It is cut into four cells along two
 * meridians and two parallels that miss the holes.
 *
 * The model here: a torus of tube radius `a` about a circle of radius
 * `rc`, as one face with two windows cut in it, each window filled by a
 * face of its own on the same torus, bounded by two meridians and two
 * parallels. The solid is the whole torus.
 */
import { beforeAll, describe, expect, it } from 'vitest';
import type { HalfEdgeMesh } from '../../../half-edge/HalfEdgeMesh';
import { validateMesh } from '../../../half-edge/MeshValidator';
import { kernelQuery } from '../../../half-edge/KernelQuery';
import { loadMassProperties } from '../../../half-edge/MassPropertiesCore';
import { readStepBodies } from '../stepBodies';
import { StepTestFile } from './stepReader.testFile.testutil';
import { cutsBetween } from './stepHoledTorus';
import { meshOf } from '../../../half-edge/ModelTable';

beforeAll(async () => { await loadMassProperties(); }, 60_000);

const rc = 20, a = 4;
const at = (t: number, m: number) => [(rc + a * Math.cos(m)) * Math.cos(t), (rc + a * Math.cos(m)) * Math.sin(t), a * Math.sin(m)];

/** The torus with windows `[θ0, θ1] × [m0, m1]`, each filled by a face of its own; the big face's holes marked as Onshape marks them. */
function holedTorus(windows: readonly [number, number, number, number][], mark: boolean): Uint8Array {
    return StepTestFile.solid((b) => {
        const torus = b.add(`TOROIDAL_SURFACE('',#${b.frame([0, 0, 0])},${rc}.,${a}.)`);
        const faces: number[] = [];
        const holes: number[] = [];
        for (const [t0, t1, m0, m1] of windows) {
            const v = [[t0, m0], [t1, m0], [t1, m1], [t0, m1]].map(([t, m]) => b.vertex(at(t, m)));
            // A parallel at m, counter-clockwise about +z; a meridian at θ, toward larger m.
            const parallel = (m: number, p: number, q: number) => b.add(`EDGE_CURVE('',#${p},#${q},#${b.add(`CIRCLE('',#${b.frame([0, 0, a * Math.sin(m)])},${rc + a * Math.cos(m)})`)},.T.)`);
            const meridian = (t: number, p: number, q: number) => {
                const radial = [Math.cos(t), Math.sin(t), 0];
                const frame = b.frame([rc * radial[0], rc * radial[1], 0], [radial[1], -radial[0], 0], radial);
                return b.add(`EDGE_CURVE('',#${p},#${q},#${b.add(`CIRCLE('',#${frame},${a}.)`)},.T.)`);
            };
            const e = [parallel(m0, v[0], v[1]), meridian(t1, v[1], v[2]), parallel(m1, v[3], v[2]), meridian(t0, v[0], v[3])];
            // The window counter-clockwise about the torus's outward normal; the big face runs it the other way.
            faces.push(b.face([b.bound(b.loop([[e[0], true], [e[1], true], [e[2], false], [e[3], false]]), true)], torus, true));
            holes.push(b.bound(b.loop([[e[3], true], [e[2], true], [e[1], false], [e[0], false]])));
        }
        if (mark) holes.unshift(b.bound(b.add(`VERTEX_LOOP('',#${b.vertex(at(Math.PI, Math.PI))})`)));
        return [b.face(holes, torus, true), ...faces];
    });
}

async function built(bytes: Uint8Array): Promise<HalfEdgeMesh> {
    const r = await readStepBodies(bytes);
    if (!r.ok) throw new Error(`${r.error.code}: ${r.error.message}`);
    expect(r.stats.refused).toEqual({});
    // No shell came in as flat faces and facets.
    expect(r.ledger.find((e) => e.subject === 'shells' && e.effect === 'changed')).toBeUndefined();
    const mesh = meshOf(r.bodies[0].model);
    expect(validateMesh(mesh, '+1', { expectClosed: true })).toEqual([]);
    return mesh;
}
const volume = (m: HalfEdgeMesh) => (kernelQuery(m)!.massProperties() as { volume: number }).volume * 1e9;
const TORUS = 2 * Math.PI * Math.PI * rc * a * a;

describe('a ring torus face bounded by holes alone', () => {
    it('two windows, and the vertex loop Onshape writes: cut into four cells, the solid the whole torus', async () => {
        const mesh = await built(holedTorus([[0.2, 0.9, -0.5, 0.6], [2.6, 3.4, 1.2, 2.1]], true));
        // Four cells of the holed face, two windows.
        expect(mesh.faces.size).toBe(6);
        expect(Math.abs(volume(mesh) / TORUS - 1)).toBeLessThan(1e-6);
    }, 120_000);

    it('one window, no vertex loop: both cuts of each direction in the one gap', async () => {
        const mesh = await built(holedTorus([[-0.4, 0.5, 2.5, 3.6]], false));
        expect(mesh.faces.size).toBe(5);
        expect(Math.abs(volume(mesh) / TORUS - 1)).toBeLessThan(1e-6);
    }, 120_000);
});

/**
 * The same on a sphere (ABC 00078195, a ball with a bore across it: its
 * two holes and a `VERTEX_LOOP` at each pole). Read as its loops alone it
 * was the box round the holes, most of the ball lost and the rest open;
 * it is cut along two meridians into two lunes.
 */
const R = 5;
const onSphere = (t: number, m: number) => [R * Math.cos(m) * Math.cos(t), R * Math.cos(m) * Math.sin(t), R * Math.sin(m)];

/** The sphere with windows `[θ0, θ1] × [m0, m1]`, each filled by a face of its own; the poles marked as Onshape marks them. */
function holedSphere(windows: readonly [number, number, number, number][], mark: boolean): Uint8Array {
    return StepTestFile.solid((b) => {
        const sphere = b.add(`SPHERICAL_SURFACE('',#${b.frame([0, 0, 0])},${R}.)`);
        const faces: number[] = [];
        const holes: number[] = [];
        for (const [t0, t1, m0, m1] of windows) {
            const v = [[t0, m0], [t1, m0], [t1, m1], [t0, m1]].map(([t, m]) => b.vertex(onSphere(t, m)));
            const parallel = (m: number, p: number, q: number) => b.add(`EDGE_CURVE('',#${p},#${q},#${b.add(`CIRCLE('',#${b.frame([0, 0, R * Math.sin(m)])},${R * Math.cos(m)})`)},.T.)`);
            const meridian = (t: number, p: number, q: number) => {
                const radial = [Math.cos(t), Math.sin(t), 0];
                return b.add(`EDGE_CURVE('',#${p},#${q},#${b.add(`CIRCLE('',#${b.frame([0, 0, 0], [radial[1], -radial[0], 0], radial)},${R}.)`)},.T.)`);
            };
            const e = [parallel(m0, v[0], v[1]), meridian(t1, v[1], v[2]), parallel(m1, v[3], v[2]), meridian(t0, v[0], v[3])];
            faces.push(b.face([b.bound(b.loop([[e[0], true], [e[1], true], [e[2], false], [e[3], false]]), true)], sphere, true));
            holes.push(b.bound(b.loop([[e[3], true], [e[2], true], [e[1], false], [e[0], false]])));
        }
        if (mark) for (const z of [-R, R]) holes.unshift(b.bound(b.add(`VERTEX_LOOP('',#${b.vertex([0, 0, z])})`)));
        return [b.face(holes, sphere, true), ...faces];
    });
}
const SPHERE = (4 / 3) * Math.PI * R ** 3;

describe('a sphere face bounded by holes alone', () => {
    it('two windows either side, a vertex loop at each pole: cut into two lunes, the solid the whole ball', async () => {
        const mesh = await built(holedSphere([[-0.5, 0.5, -0.6, 0.7], [2.7, 3.6, -0.9, 0.4]], true));
        // Two lunes of the holed face, two windows.
        expect(mesh.faces.size).toBe(4);
        expect(Math.abs(volume(mesh) / SPHERE - 1)).toBeLessThan(1e-6);
    }, 120_000);

    it('one window, no vertex loop: both meridians in the one gap', async () => {
        const mesh = await built(holedSphere([[1, 2, 0.2, 1]], false));
        expect(mesh.faces.size).toBe(3);
        expect(Math.abs(volume(mesh) / SPHERE - 1)).toBeLessThan(1e-6);
    }, 120_000);
});

describe('cutsBetween', () => {
    it('the middles of the two widest gaps, in order round the circle', () => {
        const [c0, c1] = cutsBetween([[0, 1], [2, 2.5], [-1.5, -1]], 1e-3)!;
        // Gaps (1, 2), (2.5, 2π − 1.5) and (−1, 0): the widest is the second, then the first (the first of two as wide).
        expect(c0).toBeCloseTo(1.5, 12);
        expect(c1).toBeCloseTo((2.5 + 2 * Math.PI - 1.5) / 2, 12);
    });
    it('one gap: a third and two thirds into it, across the circle\'s start', () => {
        const [c0, c1] = cutsBetween([[1, 5]], 1e-3)!;
        const w = 2 * Math.PI - 4;
        expect(c0).toBeCloseTo(5 + (2 * w) / 3 - 2 * Math.PI, 12);
        expect(c1).toBeCloseTo(5 + w / 3, 12);
    });
    it('intervals that cover the circle (overlapping across its start): no cut', () => {
        expect(cutsBetween([[0, 3.2], [3.1, 6.3]], 1e-3)).toBeNull();
        expect(cutsBetween([[-0.1, 3.2], [3.1, 6.2]], 1e-3)).toBeNull();
    });
});
