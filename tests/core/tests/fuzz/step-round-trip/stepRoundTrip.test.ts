/**
 * ADR-134 D5 — STEP import → export → import round trips.
 *
 * The kernel holds a cylinder or cone wall as a ruled face, a cut ruled
 * face or a trimmed patch, and writes it as STEP's `CYLINDRICAL_SURFACE` or
 * `CONICAL_SURFACE`. A file read and written again must not lose one: the
 * analytic surfaces of a written file survive a read and a second write,
 * the second write is the first again (a fixed point), and the volume
 * holds. Two parts:
 *
 * - every committed STEP fixture (`test-models/import/step/`), read,
 *   written, read and written again;
 * - a property over random solids: a box with a cylinder or a cone frustum
 *   added or cut away along an axis at any angle (so its rims are ellipses
 *   where it meets the box), written under a random placement (a rotation,
 *   a translation, a uniform scale, sometimes a mirror) in meters,
 *   millimeters or inches, read, moved rigidly in the kernel, written, read
 *   and written again.
 *
 * `FUZZ_STEP_ROUND_TRIP_NUM_RUNS` / `_SEED` scale the property;
 * `npm run fuzz:step-round-trip` runs the soak.
 */
import * as fc from 'fast-check';
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { Matrix4, Quaternion, Vector3 } from '../../../../../packages/kernel/src/core/math/linear';
import { beforeAll, describe, expect, it } from 'vitest';
import '../../../../../packages/kernel/src/core/kernel';
import { MeshHistory, meshVerbContext } from '../../../../../packages/kernel/src/core/commands/MeshHistory';
import type { HalfEdgeMesh } from '../../../../../packages/kernel/src/core/half-edge/HalfEdgeMesh';
import { modelOf, type Model } from '../../../../../packages/kernel/src/core/Model';
import { computeMassProperties } from '../../../../../packages/kernel/src/core/half-edge/MassProperties';
import { readStepFile } from '../../../../../packages/kernel/src/core/io/StepFile';
import { loadKernel } from '../../../../../packages/kernel/src/core/kernelLoad';
import { readStep, writeStep, type StepReadResult } from '../../../../../packages/kernel-step/src/stepApi';
import { move } from '../../../../../packages/kernel/src/core/verbs/combineVerb';
import { arbCase, build, similarity, type Units } from './stepCases.testutil';
import { meshOf } from '../../../../../packages/kernel/src/core/half-edge/ModelTable';

const int = (v: string | undefined, d: number) => (v ? Number.parseInt(v, 10) : d);
const NUM_RUNS = Math.max(1, int(process.env.FUZZ_STEP_ROUND_TRIP_NUM_RUNS, 12));
const SEED = int(process.env.FUZZ_STEP_ROUND_TRIP_SEED, 0x57E9);
const FIXTURES = join(__dirname, '../../../../../test-models/import/step');

type Body = { model: Model; mesh: HalfEdgeMesh; matrix?: ArrayLike<number> };

/** Faces of each analytic kind a file holds. */
function surfaces(text: string): { cylinder: number; cone: number; bspline: number } {
    const f = readStepFile(text);
    return {
        cylinder: f.ofType('CYLINDRICAL_SURFACE').length,
        cone: f.ofType('CONICAL_SURFACE').length,
        bspline: f.ofType('B_SPLINE_SURFACE_WITH_KNOTS').length + f.ofType('B_SPLINE_SURFACE').length,
    };
}

function bodiesOf(r: Extract<StepReadResult, { ok: true }>): Body[] {
    return r.bodies.map((b) => ({ model: b.model, mesh: meshOf(b.model), matrix: r.placements.find((p) => p.bodyId === b.id)?.matrix }));
}

/** Total volume of what was read, each body under its placement. */
function volumeOf(bodies: readonly Body[]): number {
    let v = 0;
    for (const b of bodies) {
        const det = b.matrix ? new Matrix4().fromArray(b.matrix).determinant() : 1;
        v += (computeMassProperties(b.mesh).volume ?? 0) * Math.abs(det);
    }
    return v;
}

async function read(text: string): Promise<Body[]> {
    const r = await readStep(new TextEncoder().encode(text));
    if (!r.ok) throw new Error(`read failed: ${JSON.stringify(r).slice(0, 300)}`);
    return bodiesOf(r);
}

const write = (bodies: readonly Body[], units: Units = 'm') => writeStep(bodies, { name: 'round-trip', units });

/**
 * Read, write, read and write again: what each pass wrote, and the
 * volumes read. `between` may edit what the first read made.
 */
async function roundTrip(text: string, units: Units, between?: (bodies: Body[]) => Promise<void>) {
    const first = await read(text);
    await between?.(first);
    const w1 = write(first, units);
    const second = await read(w1.text);
    const w2 = write(second, units);
    return { first, w1, second, w2, recognized: first.reduce((n, b) => n + [...b.mesh.faces.values()].filter((f) => f.recognized).length, 0) };
}

beforeAll(async () => { await loadKernel(); });

describe('STEP round trip — committed fixtures', () => {
    // loft-conics carries a curve of degree 14, which the reader refuses (stepReader.test.ts): nothing to round-trip.
    const files = [
        ...readdirSync(join(FIXTURES, 'occt')).filter((f) => f.endsWith('.step') && f !== 'loft-conics.step').map((f) => join('occt', f)),
        ...readdirSync(FIXTURES).filter((f) => /\.(step|stp)$/i.test(f)),
    ];
    it.each(files)('%s keeps its cylinders and cones, and the second write is the first', async (file) => {
        const text = readFileSync(join(FIXTURES, file), 'latin1');
        const source = surfaces(text);
        const { first, w1, second, w2, recognized } = await roundTrip(text, 'm');
        const s1 = surfaces(w1.text), s2 = surfaces(w2.text);
        // Every face the file named a cylinder or a cone is written as one (a face may come in as pieces).
        expect(s1.cylinder + s1.cone).toBeGreaterThanOrEqual(Math.min(recognized, source.cylinder + source.cone));
        expect(s2).toEqual(s1);
        const v1 = volumeOf(first), v2 = volumeOf(second);
        expect(Math.abs(v2 - v1)).toBeLessThanOrEqual(1e-6 * Math.max(Math.abs(v1), 1e-12));
    }, 120_000);
});

describe('STEP round trip — random cylinders and cones through a box', () => {
    it(`keeps every cylinder and cone, and reaches a fixed point (numRuns=${NUM_RUNS})`, async () => {
        let ran = 0;
        await fc.assert(
            fc.asyncProperty(arbCase, async (c) => {
                const mesh = await build(c);
                if (!mesh) return;
                ran++;
                const w0 = write([{ model: modelOf(mesh), mesh, matrix: similarity(c.place).toArray() }], c.units);
                const s0 = surfaces(w0.text);
                const moveBy = new Matrix4().compose(new Vector3(...c.move.at), new Quaternion().setFromAxisAngle(c.move.axis, c.move.angle), new Vector3(1, 1, 1));
                const { first, w1, second, w2 } = await roundTrip(w0.text, c.units, async (bodies) => {
                    // A rigid move in the kernel: the cached surfaces go with their faces.
                    for (const b of bodies) {
                        const r = await move(meshVerbContext(b.mesh, new MeshHistory()), { matrix: moveBy });
                        if (!r.ok) throw new Error(`move refused: ${JSON.stringify(r).slice(0, 200)}`);
                    }
                });
                const s1 = surfaces(w1.text), s2 = surfaces(w2.text);
                const name = JSON.stringify({ ...c, axis: c.axis.toArray() });
                // Nothing the kernel wrote as a cylinder or a cone comes back as anything else.
                expect(s1.cylinder + s1.cone, `${name}\nwrote ${JSON.stringify(s0)}, then ${JSON.stringify(s1)}`).toBeGreaterThanOrEqual(s0.cylinder + s0.cone);
                expect(s2, name).toEqual(s1);
                const v0 = volumeOf([{ model: modelOf(mesh), mesh, matrix: similarity(c.place).toArray() }]);
                const v1 = volumeOf(first), v2 = volumeOf(second);
                const unit = { m: 1, mm: 1e-3, in: 0.0254 }[c.units];
                // Read in meters: the file's units are scaled away on the way in.
                expect(Math.abs(v1 - v0) / v0, `${name}\nvolume ${v0} -> ${v1} (unit ${unit})`).toBeLessThan(1e-6);
                // Each write is exact to the export tolerance (1e-7 of the part's size, ADR-114 D4), not to rounding.
                expect(Math.abs(v2 - v1) / v1, name).toBeLessThan(1e-6);
            }),
            { numRuns: NUM_RUNS, seed: SEED, endOnFailure: true },
        );
        if (process.env.FUZZ_PRINT_TELEMETRY) process.stdout.write(`step round trip: ${ran} of ${NUM_RUNS} cases built\n`);
        // Vacuous if every Boolean refused.
        expect(ran).toBeGreaterThan(0);
    }, Math.max(300_000, NUM_RUNS * 60_000));
});
