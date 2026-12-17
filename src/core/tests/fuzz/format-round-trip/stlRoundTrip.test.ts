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
 *   writer's chord tolerance; written and read again fitted, a part with
 *   curved faces still has some and the volume still holds. Whether the second
 *   fit finds the same faces of the same kinds (the fixed point) is
 *   counted, not required: some cases read a curved wall as many planes
 *   one time and as one cylinder the next.
 *
 * `FUZZ_STL_ROUND_TRIP_NUM_RUNS` / `_SEED` scale the property;
 * `npm run fuzz:stl-round-trip` runs the soak.
 */
import * as fc from 'fast-check';
import { beforeAll, describe, expect, it } from 'vitest';
import '../../../kernel';
import { Matrix4 } from '../../../math/linear';
import { computeFaceSurfaceArea } from '../../../half-edge/FaceArea';
import { computeMassProperties } from '../../../half-edge/MassProperties';
import { validateMesh } from '../../../half-edge/MeshValidator';
import { deviationOfSurface } from '../../../half-edge/RenderDeviation';
import { loadKernel } from '../../../kernelLoad';
import type { Body } from '../../../kernelShapes';
import { readStl, writeStl, type StlReadResult } from '../../../stlApi';
import { arbCase, build, similarity } from '../step-round-trip/stepCases.testutil';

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

/** The volume the triangles enclose (the divergence theorem over the file's triangles), in the file's unit cubed. */
function triangleVolume(tris: readonly Tri[]): number {
    let v = 0;
    for (const [ax, ay, az, bx, by, bz, cx, cy, cz] of tris) v += (ax * (by * cz - bz * cy) - ay * (bx * cz - bz * cx) + az * (bx * cy - by * cx)) / 6;
    return v;
}

function bodiesOf(r: StlReadResult, label: string): Body[] {
    if (!r.ok) throw new Error(`${label}: readStl refused: ${r.message}`);
    return r.bodies.map((b) => ({ mesh: b.mesh, matrix: r.placements.find((p) => p.bodyId === b.id)?.matrix }));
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
 * The STEP round trip's cases, placed no farther from the origin than 50 times their own scale. The reader welds
 * corners closer than a few float32 roundings of the largest coordinate (`stlFloat32Floor`), so a millimeter part
 * fifty meters out has its cylinder walls welded flat; an ASCII file, which holds doubles, too
 * (https://github.com/commonplace-technologies/kernel/issues/570).
 */
const arbStlCase = arbCase.map((c) => ({
    ...c,
    // A cylinder as wide as the box is thick cuts it into pieces that touch along a line, four triangles on an
    // edge: the reader cuts the mesh there, and the pieces are not closed. Kept clear of that.
    radius: Math.min(c.radius, 0.28),
    place: { ...c.place, at: c.place.at.map((x) => x * c.place.scale) as [number, number, number] },
}));

describe('STL round trip — random cylinders and cones through a box', () => {
    it(`keeps the triangles as the file states them, and fitted keeps curved faces and volume (numRuns=${NUM_RUNS})`, async () => {
        let ran = 0, missed = 0;
        await fc.assert(
            fc.asyncProperty(arbStlCase, fc.constantFrom('mm' as const, 'm' as const, 'in' as const), fc.boolean(), async (c, units, ascii) => {
                const mesh = await build(c);
                if (!mesh) return;
                ran++;
                const name = JSON.stringify({ ...c, axis: c.axis.toArray(), units, ascii });
                const source: Body = { mesh, matrix: similarity(c.place).toArray() };
                const k = METERS[units] ** 3;
                const exact = volumeOf([source]);
                // Float32 rounding of a corner, relative to the part: a part placed far out (or written in a unit
                // that makes its numbers large) keeps fewer of its digits.
                const float32 = 1e-6 + 2 ** -24 * (Math.max(...c.place.at.map(Math.abs)) / c.place.scale + 1);

                // As the file states it.
                const w1 = writeStl([source], { units, ascii });
                expect(w1.skippedFaces, name).toBe(0);
                const t1 = trianglesOf(w1.bytes);
                expect(t1, name).toHaveLength(w1.triangles);
                const asStated = await readStl(w1.bytes, { units, fit: false });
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
                expect(cornerKeys(t2), name).toEqual(cornerKeys(t1));
                expect(t2.length, name).toBe(t1.length);
                // The same corners triangulated anew: a flat face's float32 corners are not quite in one plane.
                expect(Math.abs(triangleVolume(t2) * k - fileVolume) / exact, name).toBeLessThan(float32);

                // Fitted.
                const fitted1 = await readStl(w1.bytes, { units });
                const first = bodiesOf(fitted1, name);
                for (const b of first) expect(validateMesh(b.mesh, '+1', { expectClosed: true }), name).toEqual([]);
                const v1 = volumeOf(first);
                // Fitted, the volume is the solid's to within twice what the file's chords miss it by.
                const band = Math.max(1e-3, (2 * Math.abs(fileVolume - exact)) / exact);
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
                const f1 = fitted1.ok ? fitted1.report.faces : null, f2 = fitted2.ok ? fitted2.report.faces : null;
                // A part fitted with curved faces the first time is fitted with curved faces again (a wall fitted as
                // three cylinders may be one the second time).
                const curved = (f: typeof f1) => (f ? f.cylinder + f.cone + f.sphere + f.torus : -1);
                expect(curved(f2) > 0, `${name}\nfaces ${JSON.stringify(f1)}, then ${JSON.stringify(f2)}`).toBe(curved(f1) > 0);
                // The same faces of the same kinds is the fixed point; some cases miss it, a curved wall read as many
                // planes one time and as one cylinder the next, so it is counted
                // (https://github.com/commonplace-technologies/kernel/issues/571).
                if (JSON.stringify(f2) !== JSON.stringify(f1)) {
                    missed++;
                    if (process.env.FUZZ_PRINT_TELEMETRY) process.stdout.write(`stl round trip: faces ${JSON.stringify(f1)}, then ${JSON.stringify(f2)}: ${name}\n`);
                }
                // Fitted again: the solid's to within twice what the second file's chords miss it by, as the first.
                const band2 = Math.max(1e-3, (2 * Math.abs(secondFile - exact)) / exact);
                expect(Math.abs(v2 - exact) / exact, `${name}\nfitted ${v1}, then ${v2}, solid ${exact}, second file ${secondFile}`).toBeLessThan(band2);
            }),
            { numRuns: NUM_RUNS, seed: SEED, endOnFailure: true },
        );
        if (process.env.FUZZ_PRINT_TELEMETRY) process.stdout.write(`stl round trip: ${ran} of ${NUM_RUNS} cases built, ${missed} fitted again with other faces\n`);
        // Vacuous if every Boolean refused.
        expect(ran).toBeGreaterThan(0);
    }, Math.max(300_000, NUM_RUNS * 60_000));
});
