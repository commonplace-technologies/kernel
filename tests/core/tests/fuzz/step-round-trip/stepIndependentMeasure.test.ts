/**
 * STEP export measured by a reader the kernel did not write.
 *
 * The round trip (`stepRoundTrip.test.ts`) reads what the kernel writes with
 * the kernel's own reader, which can forgive the very faults the writer
 * makes. This test hands each written file to brep-bench's `mass`
 * (github.com/bmander/brep-bench, `harness/mass`, MIT OR Apache-2.0), a
 * dependency-free reader that measures the file's solid from its exact
 * geometry: the volume, area and centroid as integrals over the boundary by
 * the divergence theorem, each face's integral turned into one round its
 * loops by Green's theorem and taken by Gauss–Kronrod quadrature. It reads
 * the loops as ISO 10303-42 directs (counterclockwise about the face's normal,
 * that normal its surface's turned by `same_sense`) and repairs nothing: a
 * loop that runs against its face, a seam loop run the wrong way, a loop
 * that does not close or a face whose loops bound no region is a file that
 * holds no solid.
 *
 * Each file must hold one or more solids, right side out, whose volume and
 * area agree with the kernel's own measures of the bodies written to
 * `REL` (1e-6) and whose centroid agrees to `REL` of the bodies' size.
 *
 * The test runs only where `STEP_MASS_BIN` names the built `mass` binary
 * (`npm run step:measure` builds it at the pinned commit and runs this);
 * elsewhere it is skipped. `STEP_MEASURE_NUM_RUNS` / `_SEED` scale the
 * random solids.
 */
import * as fc from 'fast-check';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { beforeAll, describe, expect, it } from 'vitest';
import '../../../../../packages/kernel/src/core/kernel';
import { Matrix4, Vector3 } from '../../../../../packages/kernel/src/core/math/linear';
import { develop, draw, offset, subtract } from '../../../../../packages/kernel/src/core/kernelApi';
import { meshVerbContext } from '../../../../../packages/kernel/src/core/commands/MeshHistory';
import type { MakeDevelopableParams } from '../../../../../packages/kernel/src/core/verbs/developableVerb';
import { HalfEdgeMesh } from '../../../../../packages/kernel/src/core/half-edge/HalfEdgeMesh';
import { computeMassProperties } from '../../../../../packages/kernel/src/core/half-edge/MassProperties';
import { loadKernel } from '../../../../../packages/kernel/src/core/kernelLoad';
import { readStep, writeStep } from '../../../../../packages/kernel-step/src/stepApi';
import { arbCase, build, similarity, type Units } from './stepCases.testutil';
import { meshOf } from '../../../../../packages/kernel/src/core/half-edge/ModelTable';
import { modelOf, type Model } from '../../../../../packages/kernel/src/core/Model';

const MASS = process.env.STEP_MASS_BIN;
const int = (v: string | undefined, d: number) => (v ? Number.parseInt(v, 10) : d);
const NUM_RUNS = Math.max(1, int(process.env.STEP_MEASURE_NUM_RUNS, 40));
const SEED = int(process.env.STEP_MEASURE_SEED, 0x3A55);
const FIXTURES = join(__dirname, '../../../../../test-models/import/step');
const REL = 1e-6;
/** `mass` answers in millimeters; the kernel's bodies are in meters. */
const MM = 1000;

type Body = { model: Model; mesh: HalfEdgeMesh; matrix?: ArrayLike<number> };

interface Measured {
    volume?: number;
    area?: number;
    centroid?: [number, number, number];
    solids?: number;
    invalid?: string;
    error?: string;
}

/** What `mass` makes of a file: its last line of JSON. */
function measure(text: string, dir: string, name: string): Measured {
    const file = join(dir, `${name.replace(/[^\w.-]+/g, '_')}.step`);
    writeFileSync(file, text);
    const p = spawnSync(MASS!, [file], { encoding: 'utf8', timeout: 60_000 });
    const lines = (p.stdout ?? '').trim().split('\n').filter((l) => l.startsWith('{'));
    if (lines.length === 0) return { error: `mass gave no answer (${p.status}): ${(p.stderr ?? '').trim().split('\n').pop()}` };
    return JSON.parse(lines[lines.length - 1]) as Measured;
}

/** The kernel's own measures of the bodies as placed, in millimeters. */
function ours(bodies: readonly Body[]): { volume: number; area: number; centroid: Vector3; size: number } {
    let volume = 0, area = 0;
    const moment = new Vector3();
    const min = new Vector3(Infinity, Infinity, Infinity), max = new Vector3(-Infinity, -Infinity, -Infinity);
    for (const b of bodies) {
        const m = b.matrix ? new Matrix4().fromArray(b.matrix) : new Matrix4();
        const det = Math.abs(m.determinant());
        const p = computeMassProperties(b.mesh);
        const v = (p.volume ?? 0) * det;
        volume += v;
        // A similarity scales areas by the square of its scale, the cube root of the determinant.
        area += p.area * Math.cbrt(det) ** 2;
        if (p.centroid) moment.addScaledVector(new Vector3(...p.centroid).applyMatrix4(m), v);
        for (const vert of b.mesh.vertices.values()) {
            const q = vert.position.clone().applyMatrix4(m);
            min.min(q);
            max.max(q);
        }
    }
    return { volume: volume * MM ** 3, area: area * MM ** 2, centroid: moment.multiplyScalar(MM / volume), size: max.distanceTo(min) * MM };
}

function check(text: string, bodies: readonly Body[], dir: string, name: string): void {
    const got = measure(text, dir, name);
    expect(got.invalid, `${name}: holds no solid`).toBeUndefined();
    expect(got.error, `${name}: not measured`).toBeUndefined();
    expect(got.solids ?? 0, `${name}: solids`).toBeGreaterThanOrEqual(1);
    expect(got.volume!, `${name}: inside out`).toBeGreaterThan(0);
    const want = ours(bodies);
    expect(Math.abs(got.volume! - want.volume) / want.volume, `${name}: volume ${got.volume} vs ${want.volume}`).toBeLessThan(REL);
    expect(Math.abs(got.area! - want.area) / want.area, `${name}: area ${got.area} vs ${want.area}`).toBeLessThan(REL);
    const off = new Vector3(...got.centroid!).distanceTo(want.centroid);
    expect(off / want.size, `${name}: centroid ${got.centroid} vs ${want.centroid.toArray()}`).toBeLessThan(REL);
}

describe.skipIf(!MASS)('STEP export measured independently (brep-bench mass)', () => {
    let dir = '';
    beforeAll(async () => {
        await loadKernel();
        dir = mkdtempSync(join(tmpdir(), 'step-measure-'));
    });

    // loft-conics carries a curve of degree 14, which the reader refuses: nothing to write.
    const files = [
        ...readdirSync(join(FIXTURES, 'occt')).filter((f) => f.endsWith('.step') && f !== 'loft-conics.step').map((f) => join('occt', f)),
        ...readdirSync(FIXTURES).filter((f) => /\.(step|stp)$/i.test(f)),
    ];
    it.each(files)('%s, read and written, holds the solid the kernel measures', async (file) => {
        const r = await readStep(new Uint8Array(readFileSync(join(FIXTURES, file))));
        if (!r.ok) throw new Error(`read failed: ${JSON.stringify(r).slice(0, 300)}`);
        // Open sheets are written as surfaces, not solids: only closed bodies are measured.
        const bodies: Body[] = r.bodies
            .filter((b) => computeMassProperties(meshOf(b.model)).closed)
            .map((b) => ({ model: b.model, mesh: meshOf(b.model), matrix: r.placements.find((p) => p.bodyId === b.id)?.matrix }));
        if (bodies.length === 0) return;
        for (const units of ['m', 'mm', 'in'] as Units[]) {
            const w = writeStep(bodies, { name: 'measure', units, timestamp: new Date(0) });
            check(w.text, bodies, dir, `${file}.${units}`);
        }
    }, 120_000);

    // Paper panels: a sheet developed from a rail (parallel rulings or rulings
    // through an apex), pushed to a thickness, with a window cut through it.
    const panels: { name: string; rail: MakeDevelopableParams['rail']; family: MakeDevelopableParams['family'] }[] = [
        { name: 'cylindrical', rail: [[0, 0, 0], [1, 1, 0], [2, 1, 0], [3, 0, 0]], family: { kind: 'cylindrical', offset: [0, 0, 2] } },
        { name: 'cylindrical-leaning', rail: [[0, 0, 0], [1, 0.6, 0], [2, -0.4, 0], [3, 0.2, 0]], family: { kind: 'cylindrical', offset: [0.3, 0.2, 2] } },
        { name: 'conic', rail: [[0, 0, 0], [1, 1, 0], [2, 1, 0], [3, 0, 0]], family: { kind: 'conic', apex: [1.5, 0.3, 4], scale: 0.5 } },
    ];
    it.each(panels)('a $name paper panel, pushed and windowed', async ({ rail, family }) => {
        const mesh = new HalfEdgeMesh();
        const ctx = meshVerbContext(mesh);
        const made = await develop(ctx, { kind: 'rail', rail, family });
        expect(made.ok, JSON.stringify(made).slice(0, 300)).toBe(true);
        const faceId = (made as { value?: { faceId: string } }).value!.faceId;
        const pushed = await offset(ctx, { mode: 'push', faceIds: [faceId], distance: 0.05 });
        expect(pushed.ok, JSON.stringify(pushed).slice(0, 300)).toBe(true);
        for (const units of ['m', 'mm'] as Units[]) {
            check(writeStep([{ model: modelOf(mesh) }], { name: 'measure', units, timestamp: new Date(0) }).text, [{ model: modelOf(mesh), mesh }], dir, `panel.${units}`);
        }
        const cutter = new HalfEdgeMesh();
        await draw.cuboid(meshVerbContext(cutter), {
            base: { kind: 'rectangle', corners: [[1.2, -1, 0.6], [1.8, -1, 0.6], [1.8, 2, 0.6], [1.2, 2, 0.6]] },
            height: 0.8,
        });
        const cut = await subtract(ctx, { other: cutter });
        if (!cut.ok) return;
        check(writeStep([{ model: modelOf(mesh) }], { name: 'measure', units: 'mm', timestamp: new Date(0) }).text, [{ model: modelOf(mesh), mesh }], dir, 'panel-window.mm');
    }, 120_000);

    it(`random cylinders and cones through a box (numRuns=${NUM_RUNS})`, async () => {
        let ran = 0;
        await fc.assert(
            fc.asyncProperty(arbCase, async (c) => {
                const mesh = await build(c);
                if (!mesh) return;
                ran++;
                const bodies = [{ model: modelOf(mesh), mesh, matrix: similarity(c.place).toArray() }];
                const w = writeStep(bodies, { name: 'measure', units: c.units, timestamp: new Date(0) });
                check(w.text, bodies, dir, `case-${ran}`);
            }),
            { numRuns: NUM_RUNS, seed: SEED, endOnFailure: true },
        );
        expect(ran).toBeGreaterThan(0);
    }, Math.max(300_000, NUM_RUNS * 30_000));
});
