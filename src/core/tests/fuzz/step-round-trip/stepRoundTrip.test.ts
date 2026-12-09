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
import { Matrix4, Quaternion, Vector3 } from '../../../math/linear';
import { beforeAll, describe, expect, it } from 'vitest';
import '../../../kernel';
import { MeshHistory, meshVerbContext } from '../../../commands/MeshHistory';
import { addCuboidShell, closeBottomFromNullFaceLoop } from '../../../half-edge/CuboidBuilder';
import { HalfEdgeMesh } from '../../../half-edge/HalfEdgeMesh';
import { computeMassProperties } from '../../../half-edge/MassProperties';
import { revolve, revolveSweepOfDegrees } from '../../../half-edge/RevolveCompose';
import { readStepFile } from '../../../io/StepFile';
import { handFace } from '../../../math/CurveSurfaceIntersection.testutil';
import { loadKernel } from '../../../kernelLoad';
import { readStep, writeStep, type StepReadResult } from '../../../stepApi';
import { move, subtract, unite } from '../../../verbs/combineVerb';

const int = (v: string | undefined, d: number) => (v ? Number.parseInt(v, 10) : d);
const NUM_RUNS = Math.max(1, int(process.env.FUZZ_STEP_ROUND_TRIP_NUM_RUNS, 12));
const SEED = int(process.env.FUZZ_STEP_ROUND_TRIP_SEED, 0x57E9);
const FIXTURES = join(__dirname, '../../../../../test-models/import/step');

type Units = 'm' | 'mm' | 'in';
type Body = { mesh: HalfEdgeMesh; matrix?: ArrayLike<number> };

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
    return r.bodies.map((b) => ({ mesh: b.mesh, matrix: r.placements.find((p) => p.bodyId === b.id)?.matrix }));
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

const write = (bodies: readonly Body[], units: Units = 'm') => writeStep(bodies, { projectName: 'round-trip', units });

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
        expect(w1.summary.analytic).toBeGreaterThanOrEqual(recognized);
        expect(s2).toEqual(s1);
        expect(w2.summary.analytic).toBe(w1.summary.analytic);
        const v1 = volumeOf(first), v2 = volumeOf(second);
        expect(Math.abs(v2 - v1)).toBeLessThanOrEqual(1e-6 * Math.max(Math.abs(v1), 1e-12));
    }, 120_000);
});

// ── Random solids ────────────────────────────────────────────────────────

const arbUnit = fc.tuple(fc.double({ min: -1, max: 1, noNaN: true }), fc.double({ min: -1, max: 1, noNaN: true }), fc.double({ min: -1, max: 1, noNaN: true }))
    .map(([x, y, z]) => new Vector3(x, y, z))
    .filter((v) => v.length() > 0.2)
    .map((v) => v.normalize());
/** An axis: one of the box's own directions half the time (rims are circles), else any (rims are ellipses). */
const arbAxis = fc.oneof(fc.constantFrom(new Vector3(0, 0, 1), new Vector3(1, 0, 0), new Vector3(0, 1, 0)), arbUnit);

interface Case {
    tool: 'cylinder' | 'frustum';
    op: 'subtract' | 'unite';
    axis: Vector3;
    radius: number;
    offset: [number, number];
    place: { axis: Vector3; angle: number; at: [number, number, number]; scale: number; mirror: boolean };
    units: Units;
    move: { axis: Vector3; angle: number; at: [number, number, number] };
}

const arbCase: fc.Arbitrary<Case> = fc.record({
    tool: fc.constantFrom('cylinder' as const, 'frustum' as const),
    op: fc.constantFrom('subtract' as const, 'unite' as const),
    axis: arbAxis,
    radius: fc.double({ min: 0.08, max: 0.3, noNaN: true }),
    offset: fc.tuple(fc.double({ min: -0.15, max: 0.15, noNaN: true }), fc.double({ min: -0.15, max: 0.15, noNaN: true })),
    place: fc.record({
        axis: arbUnit, angle: fc.double({ min: 0, max: 2 * Math.PI, noNaN: true }),
        at: fc.tuple(fc.double({ min: -50, max: 50, noNaN: true }), fc.double({ min: -50, max: 50, noNaN: true }), fc.double({ min: -50, max: 50, noNaN: true })),
        scale: fc.constantFrom(1, 0.001, 2.5, 40), mirror: fc.boolean(),
    }),
    units: fc.constantFrom('m' as const, 'mm' as const, 'in' as const),
    move: fc.record({
        axis: arbUnit, angle: fc.double({ min: 0, max: 2 * Math.PI, noNaN: true }),
        at: fc.tuple(fc.double({ min: -5, max: 5, noNaN: true }), fc.double({ min: -5, max: 5, noNaN: true }), fc.double({ min: -5, max: 5, noNaN: true })),
    }),
});

/** Two unit vectors square to `axis` and to each other. */
function across(axis: Vector3): [Vector3, Vector3] {
    const a = Math.abs(axis.x) < 0.9 ? new Vector3(1, 0, 0) : new Vector3(0, 1, 0);
    const u = a.sub(axis.clone().multiplyScalar(a.dot(axis))).normalize();
    return [u, axis.clone().cross(u)];
}

/** A cylinder of `radius` along `axis` through `center`, `length` long, centered there. */
function cylinder(center: Vector3, axis: Vector3, radius: number, length: number): HalfEdgeMesh {
    const mesh = new HalfEdgeMesh();
    const { face } = mesh.makeCircleEdge(center.clone().addScaledVector(axis, -length / 2), radius, axis);
    const twin = face.outerLoop!.twin!;
    mesh.extrudeFace(face, length);
    closeBottomFromNullFaceLoop(mesh, twin);
    return mesh;
}

/** A cone frustum turned about `axis` through `center`: radius `r` at one end, `r/2` at the other, `length` long. */
function frustum(center: Vector3, axis: Vector3, r: number, length: number): HalfEdgeMesh {
    const mesh = new HalfEdgeMesh();
    const [u] = across(axis);
    const at = (radial: number, along: number) => center.clone().addScaledVector(u, radial).addScaledVector(axis, along);
    const h = length / 2;
    // A ring profile (its inner side a cylinder of a small radius) clear of the axis, as the revolve verb turns one.
    const inner = r / 8;
    const face = handFace(mesh, [at(inner, -h), at(r, -h), at(r / 2, h), at(inner, h)], () => ({ kind: 'planar' }));
    revolve(mesh, { kind: 'face', face }, { origin: center.clone(), direction: axis.clone() }, revolveSweepOfDegrees(360));
    return mesh;
}

function similarity(p: Case['place']): Matrix4 {
    const m = new Matrix4().compose(new Vector3(...p.at), new Quaternion().setFromAxisAngle(p.axis, p.angle), new Vector3(p.scale, p.scale, p.scale));
    return p.mirror ? m.multiply(new Matrix4().makeScale(-1, 1, 1)) : m;
}

/** The case's solid, or `null` when the Boolean refuses it (a case the property then skips). */
async function build(c: Case): Promise<HalfEdgeMesh | null> {
    const mesh = new HalfEdgeMesh();
    addCuboidShell(mesh, { min: new Vector3(-0.5, -0.4, -0.3), max: new Vector3(0.5, 0.4, 0.3) });
    const [u, v] = across(c.axis);
    const center = new Vector3().addScaledVector(u, c.offset[0]).addScaledVector(v, c.offset[1]);
    // Long enough to pass through the box at any angle when cut; reaching out of it when added.
    const tool = c.tool === 'cylinder' ? cylinder(center, c.axis, c.radius, 2.4) : frustum(center, c.axis, c.radius, 2.4);
    const verb = c.op === 'subtract' ? subtract : unite;
    const r = await verb(meshVerbContext(mesh, new MeshHistory()), { other: tool });
    return r.ok ? mesh : null;
}

describe('STEP round trip — random cylinders and cones through a box', () => {
    it(`keeps every cylinder and cone, and reaches a fixed point (numRuns=${NUM_RUNS})`, async () => {
        let ran = 0;
        await fc.assert(
            fc.asyncProperty(arbCase, async (c) => {
                const mesh = await build(c);
                if (!mesh) return;
                ran++;
                const w0 = write([{ mesh, matrix: similarity(c.place).toArray() }], c.units);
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
                const v0 = volumeOf([{ mesh, matrix: similarity(c.place).toArray() }]);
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
