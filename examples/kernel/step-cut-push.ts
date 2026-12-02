/**
 * The kernel without the app: read a STEP part, subtract a box from it,
 * push one flat face of the result, and write STEP back.
 *
 *   npx tsx examples/kernel/step-cut-push.ts [in.step] [out.step]
 *
 * With no arguments it reads a small OpenCASCADE-built fixture (a box with
 * a blind hole) and writes `step-cut-push.out.step` beside this file.
 *
 * It imports the two packages by name, `@commonplace-technologies/kernel` and
 * `@commonplace-technologies/kernel-step`, as a program outside this repository would.
 *
 * Every modeling step goes through the same verbs the host's tools
 * call on commit, with the postcondition gate on: a step either commits a
 * mesh the validator accepts, or returns a typed refusal and leaves the
 * model as it was. The script prints which happened, and what each step
 * did to the faces and the volume.
 */
import { readFileSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
    HalfEdgeMesh,
    computeMassProperties,
    draw,
    kernelQuery,
    loadKernel,
    meshVerbContext,
    offset,
    setMeshPostconditionGate,
    subtract,
    validate,
    type VerbResult,
} from '@commonplace-technologies/kernel';
import { readStep, writeStep } from '@commonplace-technologies/kernel-step';

const here = dirname(fileURLToPath(import.meta.url));
/** The fixture read when no file is named. */
export const DEFAULT_INPUT = join(here, '../../test-models/import/step/occt/box-blind-hole.step');

/** What a run did, for a caller that wants more than the printed lines. */
export interface RunSummary {
    /** Volume and area as read, integrated on the faces' surfaces. */
    read: { volume: number | null; area: number } | null;
    subtract: boolean;
    /** The engine that made the subtract's result, and the faces it left. */
    engine: 'exact' | 'bsp' | undefined;
    facesAfterSubtract: number;
    push: boolean;
    /** Validator problems on the final mesh. */
    problems: number;
    stepBytes: number;
}

/** How many faces of each surface kind a mesh holds. */
function faceKinds(mesh: HalfEdgeMesh): string {
    const q = kernelQuery(mesh);
    const count = new Map<string, number>();
    for (const id of q.faceIds()) {
        const kind = q.face(id)!.surface;
        count.set(kind, (count.get(kind) ?? 0) + 1);
    }
    return [...count].sort().map(([k, n]) => `${n} ${k}`).join(', ');
}

function describe(label: string, mesh: HalfEdgeMesh): void {
    const { problems } = validate(mesh, { expectClosed: true });
    // Area and volume are integrated on the faces' own surfaces, not on facets.
    const mass = computeMassProperties(mesh);
    console.log(`  ${label}: ${kernelQuery(mesh).counts().faces} faces (${faceKinds(mesh)}), area ${mass.area.toPrecision(10)}, `
        + `volume ${mass.volume === null ? 'open' : Math.abs(mass.volume).toPrecision(10)}, `
        + (problems.length === 0 ? 'validator clean' : `${problems.length} validator problems: ${problems[0].message}`));
}

function report<T>(step: string, r: VerbResult<T>): boolean {
    if (r.ok) {
        const made = r.created.faces.length + r.removed.faces.length > 0
            ? ` (+${r.created.faces.length} / -${r.removed.faces.length} faces)` : '';
        console.log(`${step}: committed${made}`);
    } else {
        console.log(`${step}: refused [${r.error?.code}] ${r.error?.message}`);
    }
    for (const n of r.notices) console.log(`  notice: ${JSON.stringify(n)}`);
    return r.ok;
}

type Point = [number, number, number];

/** The corners of the mesh's axis-aligned bounding box. */
function bounds(mesh: HalfEdgeMesh): { min: Point; max: Point } {
    const q = kernelQuery(mesh);
    const min: Point = [Infinity, Infinity, Infinity];
    const max: Point = [-Infinity, -Infinity, -Infinity];
    for (const id of q.vertexIds()) {
        const p = q.position(id)!;
        for (let i = 0; i < 3; i++) {
            min[i] = Math.min(min[i], p[i]);
            max[i] = Math.max(max[i], p[i]);
        }
    }
    return { min, max };
}

/** The id of a flat face whose normal points along +Z, else of any flat face. */
function topFlatFace(mesh: HalfEdgeMesh): string | undefined {
    const q = kernelQuery(mesh);
    const flat = q.faceIds().map((id) => q.face(id)!).filter((f) => f.flat);
    return (flat.find((f) => f.normal !== null && f.normal[2] > 0.99) ?? flat[0])?.id;
}

/**
 * Run the example on `input`, writing STEP to `output` when given.
 */
export async function run(input: string, output?: string): Promise<RunSummary> {
    const summary: RunSummary = { read: null, subtract: false, engine: undefined, facesAfterSubtract: 0, push: false, problems: 0, stepBytes: 0 };
    setMeshPostconditionGate(true);

    await loadKernel();

    // 1. Read. The reader builds exact faces or refuses a body; it does not repair.
    console.log(`read ${input}`);
    const read = await readStep(new Uint8Array(readFileSync(input)));
    if (!read.ok) {
        console.log(`read: refused [${read.code}] ${read.message}`);
        return summary;
    }
    for (const entry of read.ledger) if (entry.effect === 'lost') console.log(`  left out: ${entry.detail}`);
    const body = read.bodies.find((b) => !b.open);
    if (!body) {
        console.log('read: no closed solid in the file');
        return summary;
    }
    // One mesh and its history: every step below is an undoable edit on it.
    const part = body.mesh;
    const ctx = meshVerbContext(part);
    describe('as read', part);
    const asRead = computeMassProperties(part);
    summary.read = { volume: asRead.volume, area: asRead.area };

    // 2. Subtract a box that cuts a notch into the middle of one top edge.
    const { min, max } = bounds(part);
    const size = { x: max[0] - min[0], y: max[1] - min[1], z: max[2] - min[2] };
    const at = (fx: number, fy: number, fz: number): Point =>
        [min[0] + fx * size.x, min[1] + fy * size.y, min[2] + fz * size.z];
    const cutter = new HalfEdgeMesh();
    const drawn = await draw.cuboid(meshVerbContext(cutter), {
        base: { shape: 'rectangle', corners: [at(0.4, 0.8, 0.7), at(0.6, 0.8, 0.7), at(0.6, 1.1, 0.7), at(0.4, 1.1, 0.7)] },
        height: 0.4 * size.z,
    });
    if (!report('draw the cutter', drawn)) return summary;
    const cut = await subtract(ctx, { other: cutter });
    summary.subtract = cut.ok;
    if (report('subtract', cut)) {
        // The exact engine answers first; `faceted` counts flat facets left where
        // its fallback could not put a cut curved wall back on its surface.
        console.log(`  engine: ${cut.value?.engine}, faces left faceted: ${cut.value?.faceted}`);
        summary.engine = cut.value?.engine;
        summary.facesAfterSubtract = kernelQuery(part).counts().faces;
        describe('after subtract', part);
    }

    // 3. Push a flat face outward by a twentieth of the part's size.
    const faceId = topFlatFace(part);
    if (faceId) {
        const distance = Math.hypot(size.x, size.y, size.z) * 0.05;
        const pushed = await offset(ctx, { mode: 'push', faceIds: [faceId], distance });
        summary.push = pushed.ok;
        if (report(`push face ${faceId} by ${distance.toPrecision(4)}`, pushed)) describe('after push', part);
    }

    // 4. Undo and redo run on the mesh's own history.
    ctx.commandManager.undo();
    describe('after undo', part);
    ctx.commandManager.redo();
    describe('after redo', part);

    // 5. Write STEP.
    const step = writeStep([{ mesh: part }], { name: 'step-cut-push', author: 'kernel example', timestamp: new Date(0) });
    if (output) writeFileSync(output, step.text);
    console.log(`${output ? `wrote ${output}` : 'STEP'} (${step.text.length} bytes): ${JSON.stringify(step.summary)}`);
    summary.problems = validate(part, { expectClosed: true }).problems.length;
    summary.stepBytes = step.text.length;
    return summary;
}

// Run from the command line, not when imported (the test imports `run`).
if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
    run(resolve(process.argv[2] ?? DEFAULT_INPUT), resolve(process.argv[3] ?? join(here, 'step-cut-push.out.step')))
        .then((s) => { if (!s.read) process.exitCode = 1; })
        .catch((error) => {
            console.error(error);
            process.exitCode = 1;
        });
}
