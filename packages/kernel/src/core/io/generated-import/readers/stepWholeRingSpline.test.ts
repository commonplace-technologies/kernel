/**
 * A body of one B-spline face closed round both ways with no pole, bounded
 * by a `VERTEX_LOOP` alone: a ring whose tube is any closed curve (ABC
 * 0007 00070288: a ring of elliptical section, written as a rational
 * bicubic). The reader took such a face only when it closed one way with a
 * pole at each end (a sphere's form), so the body was left out ("bodies on
 * VERTEX_LOOP (not read yet)"). It is read as the whole surface, which the
 * shell assembly cuts along the middle and the seam each way.
 */
import { beforeAll, describe, expect, it } from 'vitest';
import { validateMesh } from '../../../half-edge/MeshValidator';
import { kernelQuery } from '../../../half-edge/KernelQuery';
import { loadMassProperties } from '../../../half-edge/MassPropertiesCore';
import { meshOf } from '../../../half-edge/ModelTable';
import { readStepBodies } from '../stepBodies';
import { StepTestFile } from './stepReader.testFile.testutil';

beforeAll(async () => { await loadMassProperties(); }, 60_000);

/** The square a rational quadratic circle's controls stand on, and their weights. */
const SQ = [[1, 0], [1, 1], [0, 1], [-1, 1], [-1, 0], [-1, -1], [0, -1], [1, -1], [1, 0]];
const W = SQ.map((_, j) => (j % 2 ? Math.SQRT1_2 : 1));

/** A ring about +z, its center `R` from the axis, its tube an ellipse `b` across (radially) and `a` high, as one rational biquadratic. */
function ring(b: StepTestFile, R: number, across: number, high: number): number {
    const rows = SQ.map(([cx, cy]) => `(${SQ.map(([mx, my]) => `#${b.point([(R + across * mx) * cx, (R + across * mx) * cy, high * my])}`).join(',')})`);
    const weights = W.map((wu) => `(${W.map((wv) => wu * wv).join(',')})`);
    const knots = '(3,2,2,2,3),(3,2,2,2,3),(0.,1.,2.,3.,4.),(0.,1.,2.,3.,4.)';
    return b.add(`( BOUNDED_SURFACE() B_SPLINE_SURFACE(2,2,(${rows.join(',')}),.UNSPECIFIED.,.T.,.T.,.F.) `
        + `B_SPLINE_SURFACE_WITH_KNOTS(${knots},.UNSPECIFIED.) GEOMETRIC_REPRESENTATION_ITEM() `
        + `RATIONAL_B_SPLINE_SURFACE((${weights.join(',')})) REPRESENTATION_ITEM('') SURFACE() )`);
}

async function read(bytes: Uint8Array): Promise<{ bodies: number; faces: number; volume: number }> {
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
    return { bodies: r.bodies.length, faces, volume };
}

describe('a whole B-spline ring given by a VERTEX_LOOP alone', () => {
    const R = 20;
    for (const [name, across, high] of [['round', 4, 4], ['elliptical (ABC 0007 00070288)', 1.5, 4]] as const) {
        it(`is read exact, its tube ${name}`, async () => {
            const got = await read(StepTestFile.solid((b) => [b.face([b.bound(b.add(`VERTEX_LOOP('',#${b.vertex([R + across, 0, 0])})`))], ring(b, R, across, high), true)]));
            expect(got.bodies).toBe(1);
            expect(got.faces).toBe(4);
            // Pappus: the tube's area swept round the circle its center draws.
            expect(Math.abs(got.volume / (2 * Math.PI * R * Math.PI * across * high) - 1)).toBeLessThan(1e-6);
        }, 60_000);
    }

    it('whichever way the file says its face turns', async () => {
        const got = await read(StepTestFile.solid((b) => [b.face([b.bound(b.add(`VERTEX_LOOP('',#${b.vertex([R + 4, 0, 0])})`))], ring(b, R, 4, 2), false)]));
        expect(Math.abs(got.volume / (2 * Math.PI * R * Math.PI * 8) - 1)).toBeLessThan(1e-6);
    }, 60_000);
});
