/**
 * The end of a leaning bar pushed in. The cut's walls stand square to the
 * end on its outline, the bar's own side leans, and the two meet along a
 * curve that starts on the outline where the side leans along it: tangent
 * there, so the march of two surfaces ends a hair short of the outline
 * unless it is carried on to it (`FaceMarch.walk`, `settleRimEnds`). The
 * bar is OpenCASCADE's `extrude-spline`, whose side is a NURBS surface that
 * runs on past the face.
 */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { beforeAll, describe, expect, it } from 'vitest';
import { readStep } from '../../../../kernel-step/src/stepApi';
import { loadKernel, offset } from '../../kernel/index';
import { sampleHalfEdgeAtParameters } from '../half-edge/EdgeTessellation';
import type { HalfEdgeMesh } from '../half-edge/HalfEdgeMesh';
import { computeMassProperties } from '../half-edge/MassProperties';
import { validateMesh } from '../half-edge/MeshValidator';
import { meshOf } from '../half-edge/ModelTable';
import { meshVerbContext } from '../kernelApi';

/** The file's lengths are in millimeters, the model's in meters. */
const MM = 1e-3, HEIGHT = 6 * MM;
/** How far the bar leans per unit of height, in x and y. */
const LEAN = [1 / 6, 2 / 6];

let bar: HalfEdgeMesh, loft: HalfEdgeMesh;
const load = async (file: string) => meshOf((await readStep(new Uint8Array(readFileSync(join(process.cwd(), 'test-models/import/step/occt', file))))).bodies[0].model);
beforeAll(async () => {
    await loadKernel();
    bar = await load('extrude-spline.step');
    loft = await load('loft-cubic.step');
}, 60_000);

const endAt = (mesh: HalfEdgeMesh, z: number) => [...mesh.faces.values()].find((f) => mesh.getFaceVertices(f).every((v) => Math.abs(v.position.z - z) < 1e-9))!;

/**
 * What a cut `depth` deep, square to the end, takes from the bar: over each
 * line across the outline along the lean, the outline's width less how far
 * the bar has moved from under it, summed over the depth.
 */
function taken(depth: number): number {
    const outline = bar.getFaceHalfEdges(endAt(bar, 0), 'outer').flatMap((h) => sampleHalfEdgeAtParameters(h, Array.from({ length: 500 }, (_, i) => i / 500)));
    const slope = Math.hypot(LEAN[0], LEAN[1]), [x, y] = [LEAN[0] / slope, LEAN[1] / slope];
    const pts = outline.map((p) => ({ along: p.x * x + p.y * y, across: p.y * x - p.x * y }));
    const lo = Math.min(...pts.map((p) => p.across)), hi = Math.max(...pts.map((p) => p.across)), LINES = 20_000;
    let sum = 0;
    for (let i = 0; i < LINES; i++) {
        const w = lo + ((i + 0.5) / LINES) * (hi - lo), at: number[] = [];
        for (let k = 0; k < pts.length; k++) {
            const a = pts[k], b = pts[(k + 1) % pts.length];
            if ((a.across > w) !== (b.across > w)) at.push(a.along + ((w - a.across) / (b.across - a.across)) * (b.along - a.along));
        }
        const width = Math.max(...at) - Math.min(...at), z = Math.min(depth, width / slope);
        sum += (width * z - (slope * z * z) / 2) * ((hi - lo) / LINES);
    }
    return sum;
}

describe('the end of a leaning bar with a spline outline, pushed in', () => {
    it.each([[0, 0.01], [0, 0.3], [0, 1], [HEIGHT, 0.01], [HEIGHT, 0.1], [HEIGHT, 0.3], [HEIGHT, 1]])('the end at %f, %f deep', async (z, depth) => {
        const mesh = bar.clone(), before = computeMassProperties(mesh).volume;
        const r = await offset(meshVerbContext(mesh), { mode: 'push', faceIds: [endAt(mesh, z).id], distance: -depth * MM });
        expect(r.ok, r.ok ? '' : r.error?.message).toBe(true);
        expect(validateMesh(mesh, '+1', { expectClosed: true })).toEqual([]);
        const want = taken(depth * MM);
        expect(Math.abs(before - computeMassProperties(mesh).volume - want)).toBeLessThan(1e-4 * want);
    }, 60_000);
});

describe('half of a lofted wall, pushed in', () => {
    // The share of the part taken, counted along 1.6 million lines in the
    // push direction from the file's own B-spline surface. It is less than
    // the face's area times the depth: beside the seams the moved face
    // passes the wall's other half.
    it.each([[0.01, 0.0295671], [0.05, 0.1472046]])('%f of its size takes %f of it', async (share, want) => {
        const mesh = loft.clone(), before = computeMassProperties(mesh).volume;
        const ps = [...mesh.vertices.values()].map((v) => v.position);
        const size = Math.hypot(...(['x', 'y', 'z'] as const).map((k) => Math.max(...ps.map((p) => p[k])) - Math.min(...ps.map((p) => p[k]))));
        const wall = [...mesh.faces.values()].find((f) => f.surface.kind !== 'planar')!;
        const r = await offset(meshVerbContext(mesh), { mode: 'push', faceIds: [wall.id], distance: -share * size });
        expect(r.ok, r.ok ? '' : r.error?.message).toBe(true);
        expect(validateMesh(mesh, '+1', { expectClosed: true })).toEqual([]);
        expect(Math.abs((before - computeMassProperties(mesh).volume) / before - want)).toBeLessThan(1e-5 * want);
    }, 60_000);
});
