/**
 * STL write → read → write round trips, as a property over random solids:
 * a box with a cylinder or a cone frustum added or cut away along an axis
 * at any angle (the STEP round trip's cases, `stepCases.testutil.ts`),
 * written under a random placement (a rotation, a translation, a uniform
 * scale, sometimes a mirror) in millimeters, meters or inches, binary or
 * ASCII.
 *
 * - As the file states it (`fit: false`): what was read is closed, valid
 *   and of the triangles' volume; written again, the second file has the
 *   first's corners, as many triangles and the same volume (a flat face's
 *   triangles may be drawn anew).
 * - Fitted (the default): read, the volume is the solid's own to the
 *   writer's chord tolerance; written and read again fitted, the second fit
 *   finds the same faces of the same kinds (the fixed point: the fit reads
 *   the solid, not how it was tessellated) and the volume still holds.
 *
 * `FUZZ_STL_ROUND_TRIP_NUM_RUNS` / `_SEED` scale the property;
 * `npm run fuzz:stl-round-trip` runs the soak.
 */
import * as fc from 'fast-check';
import { beforeAll, describe, expect, it } from 'vitest';
import '../../../../../packages/kernel/src/core/kernel';
import { Matrix4, Vector3 } from '../../../../../packages/kernel/src/core/math/linear';
import { computeFaceSurfaceArea } from '../../../../../packages/kernel/src/core/half-edge/FaceArea';
import { computeMassProperties } from '../../../../../packages/kernel/src/core/half-edge/MassProperties';
import { validateMesh } from '../../../../../packages/kernel/src/core/half-edge/MeshValidator';
import { deviationOfSurface } from '../../../../../packages/kernel/src/core/half-edge/RenderDeviation';
import { loadKernel } from '../../../../../packages/kernel/src/core/kernelLoad';

import { STL_FIT_REL } from '../../../../../packages/kernel/src/core/math/tolerances/io';
import { readStl, writeStl, type StlReadResult } from '../../../../../packages/kernel-stl/src/stlApi';
import { arbCase, build, similarity, type Case } from '../step-round-trip/stepCases.testutil';
import { meshOf } from '../../../../../packages/kernel/src/core/half-edge/ModelTable';
import { modelOf, type Model } from '../../../../../packages/kernel/src/core/Model';
import type { HalfEdgeMesh } from '../../../../../packages/kernel/src/core/half-edge/HalfEdgeMesh';

/** A model, its mesh, and where it stands. */
type Body = { model: Model; mesh: HalfEdgeMesh; matrix?: ArrayLike<number> };

/** Triangles in an STL file, binary or ASCII. */
const trianglesIn = (bytes: Uint8Array): number => (new TextDecoder().decode(bytes.slice(0, 6)) === 'solid '
    ? new TextDecoder().decode(bytes).match(/facet normal/g)?.length ?? 0
    : new DataView(bytes.buffer, bytes.byteOffset).getUint32(80, true));

const int = (v: string | undefined, d: number) => (v ? Number.parseInt(v, 10) : d);
const NUM_RUNS = Math.max(1, int(process.env.FUZZ_STL_ROUND_TRIP_NUM_RUNS, 8));
const SEED = int(process.env.FUZZ_STL_ROUND_TRIP_SEED, 0x57B);

beforeAll(async () => { await loadKernel(); });

type Tri = [number, number, number, number, number, number, number, number, number];

/** The triangles of an STL file, binary or ASCII, each corner's coordinates as the file states them. */
function trianglesOf(bytes: Uint8Array): Tri[] {
    const head = new TextDecoder().decode(bytes.slice(0, 6));
    const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    if (head === 'solid ' && (bytes.byteLength < 84 || 84 + 50 * view.getUint32(80, true) !== bytes.byteLength)) {
        const v = [...new TextDecoder().decode(bytes).matchAll(/vertex\s+(\S+)\s+(\S+)\s+(\S+)/g)].map((m) => [Number(m[1]), Number(m[2]), Number(m[3])]);
        const out: Tri[] = [];
        for (let i = 0; i + 2 < v.length; i += 3) out.push([...v[i], ...v[i + 1], ...v[i + 2]] as Tri);
        return out;
    }
    const n = view.getUint32(80, true);
    const out: Tri[] = [];
    for (let t = 0; t < n; t++) out.push(Array.from({ length: 9 }, (_, k) => view.getFloat32(84 + 50 * t + 12 + 4 * k, true)) as Tri);
    return out;
}

/**
 * A corner as a key: its coordinates to float32, as a binary file holds them. An ASCII file holds doubles, which a
 * read in millimeters or inches and a write back may move by an ulp (through meters), far below a float32 step.
 */
const cornerKey = (c: readonly number[]) => c.map((x) => Math.fround(x)).join(',');

/** The distinct corners of the triangles, sorted. */
function cornerKeys(tris: readonly Tri[]): string[] {
    const keys = new Set<string>();
    for (const t of tris) for (let i = 0; i < 9; i += 3) keys.add(cornerKey(t.slice(i, i + 3)));
    return [...keys].sort();
}

/** The diagonal of the triangles' box, in the file's unit. */
function diagonalOf(tris: readonly Tri[]): number {
    const lo = [Infinity, Infinity, Infinity], hi = [-Infinity, -Infinity, -Infinity];
    for (const t of tris) for (let i = 0; i < 9; i++) { lo[i % 3] = Math.min(lo[i % 3], t[i]); hi[i % 3] = Math.max(hi[i % 3], t[i]); }
    return Math.hypot(hi[0] - lo[0], hi[1] - lo[1], hi[2] - lo[2]);
}

/**
 * The corners of `before` that are not corners of `after`: `near` counts those within `close` of a corner of
 * `after` (drawn to it by the reader), `far` lists the others.
 */
function mergedCorners(before: readonly Tri[], after: readonly Tri[], close: number): { near: number; far: string[] } {
    const kept = cornerKeys(after);
    const points = kept.map((k) => k.split(',').map(Number));
    const out = { near: 0, far: [] as string[] };
    for (const k of cornerKeys(before)) {
        if (kept.includes(k)) continue;
        const p = k.split(',').map(Number);
        if (points.some((q) => Math.hypot(p[0] - q[0], p[1] - q[1], p[2] - q[2]) <= close)) out.near++;
        else out.far.push(k);
    }
    return out;
}

/**
 * The volume the triangles enclose (the divergence theorem over the file's triangles), in the file's unit cubed.
 * Taken about the first corner: about the origin, a small part far out sums large terms that cancel.
 */
function triangleVolume(tris: readonly Tri[]): number {
    if (!tris.length) return 0;
    const [ox, oy, oz] = tris[0];
    let v = 0;
    for (const t of tris) {
        const [ax, ay, az, bx, by, bz, cx, cy, cz] = t.map((x, i) => x - [ox, oy, oz][i % 3]);
        v += (ax * (by * cz - bz * cy) - ay * (bx * cz - bz * cx) + az * (bx * cy - by * cx)) / 6;
    }
    return v;
}

/** The area of the triangles, in the file's unit squared. */
function triangleArea(tris: readonly Tri[]): number {
    let a = 0;
    for (const [ax, ay, az, bx, by, bz, cx, cy, cz] of tris) {
        const u = [bx - ax, by - ay, bz - az], v = [cx - ax, cy - ay, cz - az];
        a += Math.hypot(u[1] * v[2] - u[2] * v[1], u[2] * v[0] - u[0] * v[2], u[0] * v[1] - u[1] * v[0]) / 2;
    }
    return a;
}

/**
 * Whether two triangles of the file that share a side lie back to back (their normals opposite): the file folds
 * there. Far out, a binary file's rounding can fold a fine fan of triangles in its own numbers.
 */
function fileFolds(tris: readonly Tri[]): boolean {
    const normal = (t: Tri) => {
        const u = [t[3] - t[0], t[4] - t[1], t[5] - t[2]], v = [t[6] - t[0], t[7] - t[1], t[8] - t[2]];
        const n = [u[1] * v[2] - u[2] * v[1], u[2] * v[0] - u[0] * v[2], u[0] * v[1] - u[1] * v[0]];
        const l = Math.hypot(n[0], n[1], n[2]);
        return l > 0 ? n.map((x) => x / l) : null;
    };
    const bySide = new Map<string, number>();
    for (let i = 0; i < tris.length; i++) {
        const k = [0, 3, 6].map((o) => cornerKey(tris[i].slice(o, o + 3)));
        for (let j = 0; j < 3; j++) {
            const a = k[j], b = k[(j + 1) % 3];
            const other = bySide.get(`${b}|${a}`);
            if (other !== undefined) {
                const n = normal(tris[i]), m = normal(tris[other]);
                if (n && m && n[0] * m[0] + n[1] * m[1] + n[2] * m[2] < -1 + 1e-6) return true;
            }
            bySide.set(`${a}|${b}`, i);
        }
    }
    return false;
}

function bodiesOf(r: StlReadResult, label: string): Body[] {
    if (!r.ok) throw new Error(`${label}: readStl refused: ${r.error.message}`);
    return r.bodies.map((b) => ({ model: b.model, mesh: meshOf(b.model), matrix: r.placements.find((p) => p.bodyId === b.id)?.matrix }));
}

/** Total volume of the bodies, each under its placement, in cubic meters. */
function volumeOf(bodies: readonly Body[]): number {
    let v = 0;
    for (const b of bodies) {
        const det = b.matrix ? new Matrix4().fromArray(b.matrix).determinant() : 1;
        v += (computeMassProperties(b.mesh).volume ?? 0) * Math.abs(det);
    }
    return v;
}

/**
 * How far `writeStl` may move the bodies' volume, in cubic meters: each curved face's area times the sag its
 * chords may have (by default its own size sets it, `deviationOfSurface`). No triangle lies farther than that from
 * its face, so the volume between them is at most that.
 */
function chordAllowance(bodies: readonly Body[]): number {
    let v = 0;
    for (const b of bodies) {
        const det = b.matrix ? Math.abs(new Matrix4().fromArray(b.matrix).determinant()) : 1;
        for (const f of b.mesh.faces.values()) {
            if (f.surface.kind !== 'planar') v += computeFaceSurfaceArea(b.mesh, f) * deviationOfSurface(f) * det;
        }
    }
    return v;
}

const METERS = { mm: 1e-3, m: 1, in: 0.0254 } as const;

/**
 * The STEP round trip's cases, placed anywhere the STEP round trip places them: a millimeter part up to fifty meters
 * from the origin. An ASCII file holds its corners as doubles, so it is read as it was written wherever it stands. A
 * binary file holds float32, which keeps a corner to about a 17-millionth of its distance from the origin: fifty
 * meters out, a millimeter part's finest chords (a frustum's inner ring, an eighth of its radius) are a few float32
 * steps long and round onto each other in the file itself. So a binary case stands no farther out than
 * {@link BINARY_REACH} times its own scale, where those chords are still many steps long.
 */
const arbStlCase = arbCase.map((c) => ({
    ...c,
    // A cylinder as wide as the box is thick cuts it into pieces that touch along a line, four triangles on an
    // edge: the reader cuts the mesh there, and the pieces are not closed. Kept clear of that.
    radius: Math.min(c.radius, 0.28),
}));

/** How far out, in multiples of its own scale, a binary case stands at most (the cases' `at` reaches 50). */
const BINARY_REACH = 5000;

/** The case as written in binary: drawn in toward the origin to {@link BINARY_REACH} times its scale. */
const binaryPlaced = (c: Case): Case => {
    const k = Math.min(1, (BINARY_REACH * c.place.scale) / Math.max(...c.place.at.map(Math.abs), BINARY_REACH * c.place.scale));
    return { ...c, place: { ...c.place, at: c.place.at.map((x) => x * k) as [number, number, number] } };
};

describe('STL round trip — random cylinders and cones through a box', () => {
    it(`keeps the triangles as the file states them, and fitted keeps its faces and volume (numRuns=${NUM_RUNS})`, async () => {
        let ran = 0;
        await fc.assert(
            fc.asyncProperty(arbStlCase, fc.constantFrom('mm' as const, 'm' as const, 'in' as const), fc.boolean(), async (drawn, units, ascii) => {
                const c = ascii ? drawn : binaryPlaced(drawn);
                const mesh = await build(c);
                if (!mesh) return;
                ran++;
                const name = JSON.stringify({ ...c, axis: c.axis.toArray(), units, ascii });
                const source: Body = { model: modelOf(mesh), mesh, matrix: similarity(c.place).toArray() };
                const k = METERS[units] ** 3;
                const exact = volumeOf([source]);
                // Float32 rounding of a corner, relative to the part: a part placed far out (or written in a unit
                // that makes its numbers large) keeps fewer of its digits.
                const float32 = 1e-6 + 2 ** -24 * (Math.max(...c.place.at.map(Math.abs)) / c.place.scale + 1);

                // As the file states it.
                const w1 = writeStl([source], { units, ascii });
                expect(w1.ledger.filter((e) => e.effect === 'lost' && e.subject === 'faces'), name).toEqual([]);
                const t1 = trianglesOf(w1.bytes);
                expect(t1, name).toHaveLength(trianglesIn(w1.bytes));
                const asStated = await readStl(w1.bytes, { units, fit: false });
                // A binary file far out whose own triangles fold is refused, with the checker's reasons: never read
                // as an empty model.
                if (!asStated.ok) {
                    expect(!ascii && fileFolds(t1), `${name}\n${asStated.error.message}`).toBe(true);
                    expect(asStated.error.code, name).toBe('rejected');
                    return;
                }
                const kept = bodiesOf(asStated, name);
                // Every piece closed (a frustum's ring cut away leaves a rod inside the hole: two pieces).
                expect(asStated.ok && asStated.report.closedComponentCount, name).toBe(asStated.ok && asStated.report.componentCount);
                for (const b of kept) expect(validateMesh(b.mesh, '+1', { expectClosed: true }), name).toEqual([]);
                const fileVolume = triangleVolume(t1) * k;
                // The file's triangles enclose the solid to the writer's chord tolerance.
                expect(Math.abs(fileVolume - exact) / exact, `${name}\nfile ${fileVolume}, solid ${exact}`)
                    .toBeLessThan((chordAllowance([source]) + float32 * exact) / exact);
                // What was read encloses the file's triangles, to float32 rounding.
                expect(Math.abs(volumeOf(kept) - fileVolume) / exact, name).toBeLessThan(float32);
                // Written again: the same corners, as many triangles, and the same volume. A flat face's triangles may be
                // drawn anew: the reader joins the file's triangles into faces, and the writer triangulates each face
                // from where its loop starts.
                const w2 = writeStl(kept, { units, ascii });
                const t2 = trianglesOf(w2.bytes);
                // The reader draws a side shorter than its tolerance to a point (a rim sample a hair from a corner
                // of the box): such a corner is gone from the second file, and the triangles on that side with it.
                // Corners nearer than a binary file's rounding where the part stands are one too (`stlWeld`): half a
                // float32 step at the largest coordinate, in each.
                const rounding = ascii ? 0 : 2 ** -24 * Math.max(...t1.flat().map(Math.abs));
                const close = Math.sqrt(3) * Math.max(asStated.ok ? asStated.tolerance : 0, rounding);
                const merged = mergedCorners(t1, t2, close);
                expect(merged.far, name).toEqual([]);
                expect(cornerKeys(t2).filter((c) => !cornerKeys(t1).includes(c)), name).toEqual([]);
                if (merged.near === 0) expect(t2.length, name).toBe(t1.length);
                else expect(t2.length, name).toBeLessThan(t1.length);
                // The same corners triangulated anew: a flat face's float32 corners are not quite in one plane.
                expect(Math.abs(triangleVolume(t2) * k - fileVolume) / exact, name).toBeLessThan(float32);

                // Fitted.
                const fitted1 = await readStl(w1.bytes, { units });
                const first = bodiesOf(fitted1, name);
                for (const b of first) expect(validateMesh(b.mesh, '+1', { expectClosed: true }), name).toEqual([]);
                const v1 = volumeOf(first);
                // Fitted, the volume is the solid's to within twice what the file's chords miss it by, and what the fit
                // may move the faces by (the tolerance it reports, over the whole area): float32 rounding at the part's
                // place, which a binary file far out makes a fair share of a millimeter part.
                const fitMove = fitted1.ok ? (fitted1.tolerance * triangleArea(t1) * k) / exact : 0;
                const band = Math.max(1e-3, (2 * Math.abs(fileVolume - exact)) / exact) + fitMove;
                expect(Math.abs(v1 - exact) / exact, `${name}\nfitted ${v1}, solid ${exact}, file ${fileVolume}`).toBeLessThan(band);
                const w3 = writeStl(first, { units, ascii });
                // Written from the fitted faces, the file encloses them to the chord sag the writer is allowed. It
                // need not be as close as the first file: the first's cylinder was drawn in columns, the fitted
                // one is a grid at its own sag (https://github.com/commonplace-technologies/kernel/issues/582).
                const secondFile = triangleVolume(trianglesOf(w3.bytes)) * k;
                expect(Math.abs(secondFile - v1) / exact, `${name}\nsecond file ${secondFile}, fitted ${v1}`)
                    .toBeLessThan((chordAllowance(first) + float32 * v1) / exact);
                const fitted2 = await readStl(w3.bytes, { units });
                const second = bodiesOf(fitted2, name);
                const v2 = volumeOf(second);
                // The same faces of the same kinds: the fixed point
                // (https://github.com/commonplace-technologies/kernel/issues/571).
                // Only where the file resolves the part: far out, the float32 step (which the reader then fits to)
                // outgrows the fit's own tolerance, a fair share of a small bore, and no fit finds its curved faces
                // to find again. And only where the first read kept its fitted faces: a body that went back to the
                // file's triangles has none to find again.
                const f1 = fitted1.ok ? fitted1.report.faces : null, f2 = fitted2.ok ? fitted2.report.faces : null;
                const resolved = fitted1.ok && fitted1.report.bodies.every((b) => b.fitted)
                    && fitted1.tolerance <= STL_FIT_REL * diagonalOf(t1) * (1 + 1e-9);
                if (resolved) expect(f2, `${name}\nfaces ${JSON.stringify(f1)}, then ${JSON.stringify(f2)}`).toEqual(f1);
                // Fitted again: the solid's to within twice what the second file's chords miss it by, and what the
                // fit may move the faces by, as the first.
                const fitMove2 = fitted2.ok ? (fitted2.tolerance * triangleArea(trianglesOf(w3.bytes)) * k) / exact : 0;
                const band2 = Math.max(1e-3, (2 * Math.abs(secondFile - exact)) / exact) + fitMove2;
                expect(Math.abs(v2 - exact) / exact, `${name}\nfitted ${v1}, then ${v2}, solid ${exact}, second file ${secondFile}`).toBeLessThan(band2);
            }),
            { numRuns: NUM_RUNS, seed: SEED, endOnFailure: true },
        );
        if (process.env.FUZZ_PRINT_TELEMETRY) process.stdout.write(`stl round trip: ${ran} of ${NUM_RUNS} cases built\n`);
        // Vacuous if every Boolean refused.
        expect(ran).toBeGreaterThan(0);
    }, Math.max(300_000, NUM_RUNS * 60_000));
});

describe('STL round trip — a bore a hair askew of the box', () => {
    // A box with a hole bored through it four millionths of a radian off its faces' normal. Fitted, the rim lies in
    // the face (not on the bore's own parallel, tilted out of the face by the radius times the skew), so the file
    // written from the fitted faces reads back as the same six planes and one cylinder
    // (https://github.com/commonplace-technologies/kernel/issues/608).
    it('finds the same faces again', async () => {
        const c: Case = {
            tool: 'cylinder', op: 'subtract', axis: new Vector3(-0.000004094406999520931, 0.999999999991618, 0), radius: 0.28, offset: [0, 0], units: 'm',
            place: { axis: new Vector3(0, -1, 0), angle: 0, at: [0, 0, 0], scale: 1, mirror: true },
            move: { axis: new Vector3(0, 0, 1), angle: 0, at: [0, 0, 0] },
        };
        const mesh = await build(c);
        expect(mesh).toBeTruthy();
        const w1 = writeStl([{ model: modelOf(mesh!), matrix: similarity(c.place).toArray() }], { units: 'm' });
        const first = await readStl(w1.bytes, { units: 'm' });
        const bodies = bodiesOf(first, 'askew bore');
        const second = await readStl(writeStl(bodies, { units: 'm' }).bytes, { units: 'm' });
        expect(first.ok && first.report.faces).toEqual({ plane: 6, cylinder: 1, cone: 0, sphere: 0, torus: 0, facet: 0 });
        expect(second.ok && second.report.faces).toEqual(first.ok && first.report.faces);
    });
});

describe('STL round trip — a part five meters out', () => {
    // A box minus a cylinder whose wall leaves a sliver 87 nm wide beside the box's face. Five meters out a binary
    // file rounds its height away, so it lies folded flat on the face; read as stated it must weld its corners and
    // close, not leave a sheet (https://github.com/commonplace-technologies/kernel/issues/601).
    it('reads the file as stated as one closed solid', async () => {
        const c: Case = {
            tool: 'cylinder', op: 'subtract', axis: new Vector3(-1, 0, 0), radius: 0.19735140269705342, offset: [0, 0.15], units: 'm',
            place: { axis: new Vector3(0, -1, 0), angle: 0, at: [0, 0, -5], scale: 0.001, mirror: true },
            move: { axis: new Vector3(0, 0, 1), angle: 0, at: [0, 0.02941945140520491, 0] },
        };
        const mesh = await build(c);
        expect(mesh).toBeTruthy();
        const w = writeStl([{ model: modelOf(mesh!), matrix: similarity(c.place).toArray() }], { units: 'm' });
        const r = await readStl(w.bytes, { units: 'm', fit: false });
        const bodies = bodiesOf(r, 'five meters out');
        expect(r.ok && r.report.closedComponentCount).toBe(r.ok && r.report.componentCount);
        for (const b of bodies) expect(validateMesh(b.mesh, '+1', { expectClosed: true })).toEqual([]);
    });
});

describe('STL round trip — a small frustum seven meters out', () => {
    // A box minus a frustum, 1 mm across, written in inches at (-5, 5, 0) in. Float32 rounding folds the inner ring's
    // fan in the file itself (adjacent triangles face opposite ways), so no closed solid can be built from it as
    // stated (https://github.com/commonplace-technologies/kernel/issues/607): the read refuses it as damaged, saying
    // where, and `repair: true` unfolds the fan (corners move a fraction of a micrometer) into one closed solid.
    it('refuses the folded file as damaged, and repairs it into a closed solid', async () => {
        const c: Case = {
            tool: 'frustum', op: 'subtract', axis: new Vector3(0, 0, 1), radius: 0.10688727753319849, offset: [-0.15, 0], units: 'in',
            place: { axis: new Vector3(1, 0, 0), angle: 0, at: [-5, 5, 0], scale: 0.001, mirror: false },
            move: { axis: new Vector3(0, -1, 0), angle: 0, at: [0, 0, 0] },
        };
        const mesh = await build(c);
        expect(mesh).toBeTruthy();
        const w = writeStl([{ model: modelOf(mesh!), matrix: similarity(c.place).toArray() }], { units: 'in' });
        const tris = trianglesOf(w.bytes);
        expect(fileFolds(tris)).toBe(true);
        const r = await readStl(w.bytes, { units: 'in', fit: false });
        expect(r.ok).toBe(false);
        if (r.ok) return;
        expect(r.error.code).toBe('damaged');
        expect(r.defects?.length).toBeGreaterThan(0);
        expect(r.defects?.every((d) => d.kind === 'fold')).toBe(true);
        const fixed = await readStl(w.bytes, { units: 'in', fit: false, repair: true });
        expect(fixed.ok).toBe(true);
        if (!fixed.ok) return;
        expect(fixed.bodies.map((b) => b.open)).toEqual([false]);
        expect(fixed.ledger.some((e) => e.effect === 'lost')).toBe(false);
        expect(fixed.ledger.some((e) => e.subject === 'corners' && e.effect === 'changed')).toBe(true);
    });
});
