/**
 * FOLD read → write → read → write round trips.
 *
 * - Every committed FOLD fixture (`test-models/import/fold/`): written,
 *   read and written again, the second file is the first sheet: the same
 *   faces, edges, marks, angles, lengths and steps.
 *
 * - A property over random crease patterns: a grid of quads, some split on
 *   a diagonal, its inner corners moved off the grid, each inner edge a
 *   mountain, valley, flat or unassigned crease at a random angle, in any
 *   unit, with a fold sequence of a few steps or none. Read, written, read
 *   and written again: the second file is the first sheet, the sheet has
 *   the pattern's faces, corners and area, each crease its mark and angle
 *   (an unassigned crease at no angle is a flat one: the kernel has no
 *   unassigned mark), and each step its angles.
 *
 * The second write is the first, character for character: `writeFold`
 * writes a sheet the same way every time
 * (https://github.com/commonplace-technologies/kernel/issues/572).
 *
 * `FUZZ_FOLD_ROUND_TRIP_NUM_RUNS` / `_SEED` scale the property;
 * `npm run fuzz:fold-round-trip` runs the soak.
 */
import * as fc from 'fast-check';
import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { readFold, writeFold, type FoldReadResult } from '../../../../../packages/kernel-fold/src/foldApi';
import { computeFaceSurfaceArea } from '../../../../../packages/kernel/src/core/half-edge/FaceArea';
import type { HalfEdgeMesh } from '../../../../../packages/kernel/src/core/half-edge/HalfEdgeMesh';
import { validateMesh } from '../../../../../packages/kernel/src/core/half-edge/MeshValidator';
import type { FoldDocument } from '../../../../../packages/kernel-fold/src/FoldFile';
import { meshOf } from '../../../../../packages/kernel/src/core/half-edge/ModelTable';

const int = (v: string | undefined, d: number) => (v ? Number.parseInt(v, 10) : d);
const NUM_RUNS = Math.max(1, int(process.env.FUZZ_FOLD_ROUND_TRIP_NUM_RUNS, 40));
const SEED = int(process.env.FUZZ_FOLD_ROUND_TRIP_SEED, 0xF01D);
const FIXTURES = join(__dirname, '../../../../../test-models/import/fold');

function sheet(r: FoldReadResult, label: string): HalfEdgeMesh {
    if (!r.ok) throw new Error(`${label}: readFold refused: ${r.error.message}`);
    return meshOf(r.model);
}

function write(mesh: HalfEdgeMesh, units: Parameters<typeof writeFold>[1] extends infer O ? O extends { units?: infer U } ? U : never : never, label: string): string {
    const w = writeFold(mesh, { units, title: 'round trip' });
    if (!w.ok) throw new Error(`${label}: writeFold refused: ${w.error.message}`);
    return w.text;
}

const areaOf = (mesh: HalfEdgeMesh) => [...mesh.faces.values()].reduce((a, f) => a + computeFaceSurfaceArea(mesh, f), 0);

/** The creases of a written file: each mark with its angle, sorted. */
function creases(doc: FoldDocument): string[] {
    const out: string[] = [];
    doc.edges_assignment?.forEach((a, i) => { if (a !== 'B') out.push(`${a} ${doc.edges_foldAngle?.[i] ?? 'none'}`); });
    return out.sort();
}

describe('FOLD round trip — committed fixtures', () => {
    const files = readdirSync(FIXTURES).filter((f) => f.endsWith('.fold'));
    it.each(files)('%s: the second write is the first file, and keeps its faces and area', async (file) => {
        const first = sheet(await readFold(readFileSync(join(FIXTURES, file), 'utf8')), file);
        const w1 = write(first, 'mm', file);
        const r1 = await readFold(w1);
        const second = sheet(r1, file);
        const w2 = write(second, 'mm', file);
        expect(second.faces.size).toBe(first.faces.size);
        expect(Math.abs(areaOf(second) - areaOf(first))).toBeLessThanOrEqual(1e-9 * areaOf(first));
        expect(w2, file).toBe(w1);
    });
});

type Units = 'mm' | 'cm' | 'm' | 'in';
type Mark = 'M' | 'V' | 'F' | 'U';

interface Pattern {
    doc: FoldDocument;
    units: Units;
    faces: number;
    vertices: number;
    /** The sheet's area, in meters squared. */
    area: number;
    /** Each crease's mark and angle as the file states them, sorted. */
    creases: string[];
    steps: number;
}

const METERS: Record<Units, number> = { mm: 1e-3, cm: 1e-2, m: 1, in: 0.0254 };

/**
 * A crease pattern: an `nx` × `ny` grid of cells `w` × `h`, its inner corners moved by up to a quarter of a cell,
 * each cell a quad or split on one diagonal; each inner edge a crease of a random mark at an angle of that mark's
 * sign (FOLD: a valley positive). With `steps` further frames, each giving every crease a fraction of its angle,
 * the sheet is one row of whole cells, so that each step is a state the sheet can take.
 */
const arbPattern: fc.Arbitrary<Pattern> = fc.record({
    nx: fc.integer({ min: 1, max: 4 }), ny: fc.integer({ min: 1, max: 4 }),
    w: fc.double({ min: 1, max: 100, noNaN: true }), h: fc.double({ min: 1, max: 100, noNaN: true }),
    units: fc.constantFrom<Units>('mm', 'cm', 'm', 'in'),
    jitter: fc.array(fc.tuple(fc.double({ min: -0.25, max: 0.25, noNaN: true }), fc.double({ min: -0.25, max: 0.25, noNaN: true })), { minLength: 25, maxLength: 25 }),
    split: fc.array(fc.constantFrom(0, 1, 2), { minLength: 16, maxLength: 16 }),
    marks: fc.array(fc.constantFrom<Mark>('M', 'V', 'F', 'U'), { minLength: 64, maxLength: 64 }),
    angles: fc.array(fc.integer({ min: 1, max: 180 }), { minLength: 64, maxLength: 64 }),
    steps: fc.integer({ min: 0, max: 3 }),
}).filter(({ nx, ny, split, steps }) => {
    // At least one crease: a single cell left whole has none.
    if (steps > 0) return nx > 1;
    return nx * ny > 1 || split[0] !== 0;
}).map(({ nx, ny: rows, w, h, units, jitter, split: splits, marks, angles, steps }) => {
    // A fold sequence needs states the sheet can take without stretching: with steps, the sheet is one row of
    // cells left whole, its creases parallel, which fold to any angles.
    const ny = steps > 0 ? 1 : rows;
    const split = steps > 0 ? splits.map(() => 0) : splits;
    const id = (i: number, j: number) => j * (nx + 1) + i;
    const coords: [number, number][] = [];
    for (let j = 0; j <= ny; j++) for (let i = 0; i <= nx; i++) {
        const inner = i > 0 && i < nx && j > 0 && j < ny;
        const [dx, dy] = inner ? jitter[id(i, j) % 25] : [0, 0];
        coords.push([(i + dx) * w, (j + dy) * h]);
    }
    const faces: number[][] = [];
    for (let j = 0; j < ny; j++) for (let i = 0; i < nx; i++) {
        const [a, b, c, d] = [id(i, j), id(i + 1, j), id(i + 1, j + 1), id(i, j + 1)];
        const s = split[(j * nx + i) % 16];
        if (s === 0) faces.push([a, b, c, d]);
        else if (s === 1) faces.push([a, b, c], [a, c, d]);
        else faces.push([a, b, d], [b, c, d]);
    }
    // Edges from the faces: those on one face are the sheet's boundary.
    const edgeFaces = new Map<string, number>();
    for (const f of faces) for (let k = 0; k < f.length; k++) {
        const [u, v] = [f[k], f[(k + 1) % f.length]];
        const key = u < v ? `${u},${v}` : `${v},${u}`;
        edgeFaces.set(key, (edgeFaces.get(key) ?? 0) + 1);
    }
    const edges: [number, number][] = [], assignment: string[] = [], foldAngle: number[] = [];
    let c = 0;
    for (const [key, n] of edgeFaces) {
        edges.push(key.split(',').map(Number) as [number, number]);
        if (n === 1) { assignment.push('B'); foldAngle.push(0); continue; }
        const mark = marks[c % 64], angle = angles[c % 64];
        c++;
        assignment.push(mark);
        foldAngle.push(mark === 'V' ? angle : mark === 'M' ? -angle : 0);
    }
    // A step where nothing folds is not written (`writeFold` keeps the steps of creases that fold): with steps,
    // one crease at least folds.
    if (steps > 0 && !foldAngle.some((a) => a !== 0)) {
        const i = assignment.findIndex((a) => a !== 'B');
        assignment[i] = 'V';
        foldAngle[i] = 90;
    }
    const frames = Array.from({ length: steps }, (_, k) => ({
        frame_parent: 0, frame_inherit: true, edges_foldAngle: foldAngle.map((a) => (a * (k + 1)) / (steps + 1)),
    }));
    const doc: FoldDocument = {
        file_spec: 1.1, frame_unit: units, vertices_coords: coords, edges_vertices: edges,
        edges_assignment: assignment, edges_foldAngle: foldAngle, faces_vertices: faces,
        ...(steps > 0 ? { file_frames: frames } : {}),
    };
    const k = METERS[units];
    return {
        doc, units, faces: faces.length, vertices: coords.length,
        area: faces.reduce((sum, f) => {
            let a = 0;
            for (let i = 0; i < f.length; i++) { const p = coords[f[i]], q = coords[f[(i + 1) % f.length]]; a += (p[0] * q[1] - q[0] * p[1]) / 2; }
            return sum + Math.abs(a) * k * k;
        }, 0),
        // The kernel has no unassigned mark: an unassigned crease at no angle is a flat one.
        creases: assignment.map((a, i) => (a === 'B' ? null : `${a === 'U' ? 'F' : a} ${foldAngle[i]}`)).filter((s): s is string => s !== null).sort(),
        steps,
    };
});

describe('FOLD round trip — random crease patterns', () => {
    it(`keeps faces, area, creases and steps, and the second file is the first (numRuns=${NUM_RUNS})`, async () => {
        await fc.assert(
            fc.asyncProperty(arbPattern, async (p) => {
                const name = JSON.stringify(p.doc);
                const r0 = await readFold(JSON.stringify(p.doc));
                const first = sheet(r0, name);
                expect(validateMesh(first, '+1', { expectClosed: false }), name).toEqual([]);
                expect(first.faces.size, name).toBe(p.faces);
                expect(first.vertices.size, name).toBe(p.vertices);
                expect(Math.abs(areaOf(first) - p.area) / p.area, name).toBeLessThan(1e-12);
                expect(r0.ok && r0.foldStepCount, name).toBe(p.steps);

                const w1 = write(first, p.units, name);
                const d1 = JSON.parse(w1) as FoldDocument;
                expect(d1.frame_unit, name).toBe(p.units);
                expect(creases(d1).map((s) => s.replace(/ (-?[\d.e+-]+)$/, (_, a: string) => ` ${Math.round(Number(a) * 1e9) / 1e9}`)), name)
                    .toEqual(p.creases.map((s) => s.replace(/ (-?[\d.e+-]+)$/, (_, a: string) => ` ${Math.round(Number(a) * 1e9) / 1e9}`)));
                expect(d1.file_frames?.length ?? 0, name).toBe(p.steps);
                // Each step's angles: the creases' angles in the frame, as fractions of the key frame's.
                d1.file_frames?.forEach((f, k) => {
                    const want = (p.doc.file_frames![k].edges_foldAngle ?? []).filter((a): a is number => a !== null && a !== 0).map((a) => Math.round(a * 1e6) / 1e6).sort((a, b) => a - b);
                    const got = (f.edges_foldAngle ?? []).filter((a): a is number => a !== null && a !== 0).map((a) => Math.round(a * 1e6) / 1e6).sort((a, b) => a - b);
                    expect(got, `${name}\nstep ${k + 1}`).toEqual(want);
                });

                const r1 = await readFold(w1);
                const second = sheet(r1, name);
                expect(second.faces.size, name).toBe(p.faces);
                // FOLD's numbers are written to 12 digits.
                expect(Math.abs(areaOf(second) - p.area) / p.area, name).toBeLessThan(1e-10);
                expect(r1.ok && r1.foldStepCount, name).toBe(p.steps);
                const w2 = write(second, p.units, name);
                expect(w2, name).toBe(w1);
            }),
            { numRuns: NUM_RUNS, seed: SEED, endOnFailure: true },
        );
    }, 120_000);
});
