/**
 * One process of the model corpus run (scripts/corpus/run.mjs). It reads
 * case ids, one per line, on stdin, and writes one line per case on
 * stdout: `@@corpus ` and the case's outcome as JSON. The parent holds
 * each case to a time limit and starts a new process when one is stopped.
 *
 * Every case is what a program outside this repository would do with the
 * two packages: read the model with `readStep`, or build it with the
 * drawing and editing verbs, then run the suite's steps on it with the
 * postcondition gate on, each on a fresh copy of the model.
 */
import { existsSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { createInterface } from 'node:readline';
import { Matrix4 } from 'three';
import {
    draw,
    intersect,
    loadKernel,
    move,
    offset,
    subtract,
    unite,
    validate,
} from '@commonplace-technologies/kernel';
import { setMeshPostconditionGate } from '../../packages/kernel/src/core/commands/MeshPostconditionGate';
import { readStep, type StepSheet } from '@commonplace-technologies/kernel-step';
import { planFold } from '../../packages/kernel/src/core/folding/planFold';
import { sheetMaterialFrom } from '../../packages/kernel/src/core/folding/SheetPlate';
import { readSheet } from '../../packages/kernel/src/core/analysis/SheetReading';
import { sheetFromPart } from '../../packages/kernel/src/core/analysis/SheetFromPart';
import { readIfc, type IfcReadResult } from '@commonplace-technologies/kernel-ifc';
import { takeBspEngineTally } from '../../packages/kernel/src/core/bsp/MeshBoolean';
import { type CaseOutcome, type Entry, type Manifest, type StepOutcome, type Suite, compareReference, unusableReference } from './measure';
import { replayDeepcad } from './deepcad';
import { type IfcRead, compareElements, comparePlacement, ifcElementsOf } from './ifc';
import { type AttributeReference, attributesStep, documentStep } from './ifc-document';
import { type FoldCase, foldImportStep, foldStatesSteps, foldWriteStep, readFoldCase } from './fold';
import { type StlCase, readStlCase, stlFitStep, stlRoundTripStep } from './stl';
import { type DxfCase, type DxfReference, dxfDrawStep, dxfImportStep, dxfWriteStep, readDxfCase } from './dxf';
import { computeMassProperties, kernelTessellation, meshVerbContext } from '../../packages/kernel/src/core/kernelApi';
import { kernelQuery } from '../../packages/kernel/src/core/half-edge/KernelQuery';
import { meshOf } from '../../packages/kernel/src/core/half-edge/ModelTable';
import { modelOf } from '../../packages/kernel/src/core/Model';
import { HalfEdgeMesh } from '../../packages/kernel/src/core/half-edge/HalfEdgeMesh';
import { facesMeetImplOrNull, loadFacesMeet } from '../../packages/kernel/src/core/half-edge/FacesMeetCore';
import { APPROXIMATION_REL } from '../../packages/kernel/src/core/math/tolerances/basis';

const suite = process.env.CORPUS_SUITE_NAME!;
const manifest = JSON.parse(readFileSync(process.env.CORPUS_MANIFEST!, 'utf8')) as Manifest;
const cache = process.env.CORPUS_CACHE_DIR!;
const entries = new Map<string, Entry>(manifest.entries.map((e) => [e.id, e]));

type Vec = [number, number, number];

/** The models a case runs its steps on: closed solids and open sheets, placed. */
interface Model {
    solids: HalfEdgeMesh[];
    sheets: HalfEdgeMesh[];
    /** Faces the reader left out. */
    lost: number;
    /** The bodies of a STEP file read as sheet-metal parts (`StepBody.sheet`), one each. */
    stepSheets?: StepSheet[];
    /** Why each closed body that reads as sheet metal (`readSheet`) was not made a sheet (`sheetFromPart`'s refusal). */
    nearSheets?: string[];
    /** An IFC model's elements, as read. */
    ifc?: IfcRead;
    /** An IFC model's whole read (its source document included), and the file's bytes. */
    ifcRead?: { read: Extract<IfcReadResult, { ok: true }>; bytes: Uint8Array };
    /** A FOLD file's document and its read. */
    fold?: FoldCase;
    /** An STL file's bytes and its fitted read. */
    stl?: StlCase;
    /** A DXF file's read. */
    dxf?: DxfCase;
}

async function readModel(entry: Entry): Promise<Model | StepOutcome> {
    if (entry.kind === 'deepcad') {
        const r = await replayDeepcad(JSON.parse(readFileSync(join(cache, entry.file), 'utf8')), entry.scale ?? 1);
        if (r.failures.length || r.solids.length === 0) return { status: 'refused', detail: `extrude ${r.built + 1} of ${r.extrudes}: ${r.failures[0] ?? 'nothing built'}` };
        // DeepCAD parts are drawn, not read from STEP: read each solid as a sheet the way `readStep` does.
        const stepSheets: StepSheet[] = [];
        const nearSheets: string[] = [];
        for (const solid of r.solids) {
            const reading = readSheet(solid);
            if (!reading.ok) continue;
            const s = sheetFromPart(solid, reading.sheet);
            if (s.ok) stepSheets.push({ model: modelOf(s.mesh), material: s.material, deviation: s.miss, features: s.features });
            else nearSheets.push(s.reason);
        }
        return { solids: r.solids, sheets: [], lost: 0, stepSheets, nearSheets };
    }
    if (entry.kind === 'fold') {
        const c = await readFoldCase(readFileSync(join(cache, entry.file), 'utf8'));
        if (!('read' in c)) return c;
        return { solids: [], sheets: [meshOf(c.read.model)], lost: c.read.ledger.filter((l) => l.effect === 'lost').length, fold: c };
    }
    if (entry.kind === 'stl') {
        const c = await readStlCase(new Uint8Array(readFileSync(join(cache, entry.file))));
        if (!('read' in c)) return c;
        const model: Model = { solids: [], sheets: [], lost: c.read.ledger.filter((l) => l.effect === 'lost').length, stl: c };
        for (const b of c.read.bodies) (b.open ? model.sheets : model.solids).push(meshOf(b.model));
        return model;
    }
    if (entry.kind === 'dxf') {
        const c = await readDxfCase(new Uint8Array(readFileSync(join(cache, entry.file))));
        if (!('read' in c)) return c;
        return { solids: [], sheets: [], lost: 0, dxf: c };
    }
    if (entry.kind === 'ifc') {
        // Bodies stay in their element's frame: the steps measure volumes and cut boxes, which a placement does not change.
        const bytes = new Uint8Array(readFileSync(join(cache, entry.file)));
        const read = await readIfc(bytes);
        if (!read.ok) return { status: 'read-failed', detail: `${read.error.code}: ${read.error.message}` };
        const model: Model = { solids: [], sheets: [], lost: Object.values(read.stats.refused).reduce((a, b) => a + b, 0), ifc: ifcElementsOf(read), ifcRead: { read, bytes } };
        for (const e of read.elements) for (const b of e.bodies) (b.open ? model.sheets : model.solids).push(meshOf(b.model));
        return model;
    }
    const read = await readStep(new Uint8Array(readFileSync(join(cache, entry.file))));
    if (!read.ok) return { status: 'read-failed', detail: `${read.error.code}: ${read.error.message}` };
    const model: Model = { solids: [], sheets: [], lost: read.ledger.filter((l) => l.effect === 'lost').length, stepSheets: [], nearSheets: [] };
    for (const body of read.bodies) {
        if (body.sheet) model.stepSheets!.push(body.sheet);
        else if (!body.open) {
            const near = nearSheet(meshOf(body.model));
            if (near) model.nearSheets!.push(near);
        }
        const placed = read.placements.filter((p) => p.bodyId === body.id);
        for (const p of placed.length ? placed : [null]) {
            const mesh = placed.length > 1 ? meshOf(body.model).clone() : meshOf(body.model);
            const matrix = p ? new Matrix4().fromArray(p.matrix) : null;
            if (matrix && !matrix.equals(new Matrix4())) {
                const moved = await move(meshVerbContext(mesh), { matrix });
                if (!moved.ok) return { status: 'read-failed', detail: `placing a body: ${moved.error?.code}` };
            }
            (body.open ? model.sheets : model.solids).push(mesh);
        }
    }
    return model;
}

let dxfReferences: { cases: Record<string, DxfReference>; aside: Record<string, string> } | null = null;

/**
 * ezdxf's reading of a DXF case (test-models/corpus/dxf/reference.json), if
 * it read the file, and the reason it is set aside, if it is
 * (reference-set-aside.json).
 */
function dxfReference(entry: Entry): { ref?: DxfReference; aside?: string } {
    if (!dxfReferences) {
        const dir = dirname(process.env.CORPUS_MANIFEST!);
        const read = <T>(name: string, fallback: T): T => (existsSync(join(dir, name)) ? JSON.parse(readFileSync(join(dir, name), 'utf8')) as T : fallback);
        dxfReferences = { cases: read<{ cases: Record<string, DxfReference> }>('reference.json', { cases: {} }).cases, aside: read<Record<string, string>>('reference-set-aside.json', {}) };
    }
    return { ref: dxfReferences.cases[entry.id], aside: dxfReferences.aside[entry.id] };
}

let setAside: Record<string, string> | null = null;

/**
 * Why OpenCASCADE's measures of a STEP case are not the ones to hold the
 * kernel to, where they were checked by hand and found wrong
 * (reference-set-aside.json beside the suite's manifest); else null.
 */
function referenceSetAside(entry: Entry): string | null {
    if (!setAside) {
        const path = join(dirname(process.env.CORPUS_MANIFEST!), 'reference-set-aside.json');
        setAside = existsSync(path) ? JSON.parse(readFileSync(path, 'utf8')) as Record<string, string> : {};
    }
    const why = setAside[entry.id];
    return why ? `OpenCASCADE's measures are set aside (reference-set-aside.json): ${why}` : null;
}

/** The model's box: its vertices and its faces' triangles, which follow the curved faces (a disc's rim bulges past its vertices). */
function bounds(mesh: HalfEdgeMesh): { min: Vec; max: Vec } {
    const q = kernelQuery(mesh);
    const min: Vec = [Infinity, Infinity, Infinity];
    const max: Vec = [-Infinity, -Infinity, -Infinity];
    const add = (x: number, y: number, z: number) => {
        const p = [x, y, z];
        for (let i = 0; i < 3; i++) { min[i] = Math.min(min[i], p[i]); max[i] = Math.max(max[i], p[i]); }
    };
    for (const id of q.vertexIds()) add(...q.position(id)!);
    const tris = kernelTessellation(mesh).selectedFaceTriangles(new Set(q.faceIds()));
    if (tris) for (let i = 0; i + 2 < tris.length; i += 3) add(tris[i], tris[i + 1], tris[i + 2]);
    return { min, max };
}

/**
 * Time spent judging an edit's result (the validator, volumes, rule 45, a
 * Boolean asked whether a box missed), not making it. runCase leaves it out
 * of the operation's time and reports it as `<op> checks`, so a new check
 * does not read as a slower kernel (scripts/quality/measure.mjs, perf.yml).
 * The `import` step is left as it is: it edits nothing, so its whole time
 * is the judging of what was read, and that is what it has always reported.
 */
let checkingMs = 0;
function checking<T>(f: () => T): T {
    const t = performance.now();
    try { return f(); } finally { checkingMs += performance.now() - t; }
}
async function checkingAsync<T>(f: () => Promise<T>): Promise<T> {
    const t = performance.now();
    try { return await f(); } finally { checkingMs += performance.now() - t; }
}

const volumeOf = (mesh: HalfEdgeMesh) => checking(() => computeMassProperties(mesh).volume);
const problemsOf = (mesh: HalfEdgeMesh, closed: boolean) => checking(() => new Set(validate(mesh, { expectClosed: closed }).problems.map((p) => p.message.split(':')[0])));

/** What a step is recorded as when its edit left two faces passing through each other. */
const CROSSES = 'validator: faces that share no edge pass through each other (rule 45)';

/**
 * Whether an edit left two faces of `mesh` passing through each other
 * that did not in `start`, the mesh it began from (validator rule 45,
 * which the public `validate` does not run). A file's own crossings, far
 * from the edit, are not the edit's.
 */
const crossesAnew = (mesh: HalfEdgeMesh, start: HalfEdgeMesh): boolean => checking(() => facesMeetImplOrNull()?.crossesAnew(mesh, () => start) ?? false);

/** The import step: the read model's measures against OpenCASCADE's measures of the same file. */
function importStep(entry: Entry, model: Model): StepOutcome {
    const all = [...model.solids, ...model.sheets];
    if (model.fold) return foldImportStep(model.fold);
    if (model.dxf) {
        const { ref, aside } = dxfReference(entry);
        return dxfImportStep(model.dxf, ref, aside);
    }
    if (model.ifc) {
        // A file can hold no body the reader reads (a georeferencing or spatial-structure example): that is not a failure.
        const problems = model.solids.flatMap((m) => [...problemsOf(m, true)]);
        if (problems.length) return { status: 'wrong', detail: `validator: ${problems[0]}`, lost: model.lost };
        return { status: 'ok', detail: model.ifc.summary, lost: model.lost };
    }
    if (all.length === 0) return { status: 'read-failed', detail: 'no body read' };
    const problems = model.solids.flatMap((m) => [...problemsOf(m, true)]);
    if (problems.length) return { status: 'wrong', detail: `validator: ${problems[0]}`, lost: model.lost };
    if (!entry.reference) return { status: 'ok', lost: model.lost };
    const unusable = unusableReference(entry.reference) ?? referenceSetAside(entry);
    if (unusable) return { status: 'unchecked', detail: unusable, lost: model.lost };
    const shells = all.flatMap((m) => computeMassProperties(m).shells);
    const { status, misses } = compareReference({ shells }, entry.reference);
    return misses.length ? { status, detail: misses.join(', '), lost: model.lost } : { status, lost: model.lost };
}

/**
 * Subtract a box from each solid (the first three): 0.4 of the solid's
 * extent on each axis, centered a little off the solid's center so it does
 * not sit on a plane of symmetry. The result must pass the validator and
 * hold less volume; a box that misses the material (`disjoint`) is not a
 * failure.
 */
async function subtractBoxStep(model: Model, size: number): Promise<Record<string, StepOutcome>> {
    const out: Record<string, StepOutcome> = {};
    for (const [i, solid] of model.solids.slice(0, 3).entries()) {
        const key = `subtract-box#${i}`;
        const host = solid.clone();
        const before = volumeOf(host) ?? 0;
        const { min, max } = bounds(host);
        const ext = max.map((v, k) => v - min[k]);
        const c = min.map((v, k) => (v + max[k]) / 2 + 0.0137 * ext[k]);
        const lo = c.map((v, k) => v - (size / 2) * ext[k]) as Vec;
        const hi = c.map((v, k) => v + (size / 2) * ext[k]) as Vec;
        const cutter = new HalfEdgeMesh();
        const drawn = await draw.cuboid(meshVerbContext(cutter), {
            base: { kind: 'rectangle', corners: [[lo[0], lo[1], lo[2]], [hi[0], lo[1], lo[2]], [hi[0], hi[1], lo[2]], [lo[0], hi[1], lo[2]]] },
            height: hi[2] - lo[2],
        });
        if (!drawn.ok) { out[key] = { status: 'threw', detail: `cutter: ${drawn.error?.code}` }; continue; }
        const r = await subtract(meshVerbContext(host), { other: cutter });
        if (!r.ok) {
            out[key] = r.error?.code === 'disjoint' ? { status: 'ok', detail: 'the box missed the material' } : { status: 'refused', detail: r.error?.code ?? 'unknown' };
            continue;
        }
        const engine = r.value?.engine, faceted = r.value?.faceted ?? 0;
        const problems = [...problemsOf(host, true)];
        const after = volumeOf(host);
        if (problems.length) out[key] = { status: 'wrong', detail: `validator: ${problems[0]}`, engine, faceted };
        else if (crossesAnew(host, solid)) out[key] = { status: 'wrong', detail: CROSSES, engine, faceted };
        else if (!(after !== null && after > 0 && after < before)) {
            // The volume did not go down: right only where the box missed the material (it fell in a gap, or
            // inside a hole), which the kernel's own intersection of the two says.
            const missed = after !== null && Math.abs(after - before) <= 1e-6 * Math.abs(before) && !(await checkingAsync(() => intersect(meshVerbContext(solid.clone()), { other: cutter }))).ok;
            out[key] = missed ? { status: 'ok', detail: 'the box missed the material', engine, faceted } : { status: 'wrong', detail: `volume ${after} from ${before}`, engine, faceted };
        }
        else out[key] = { status: 'ok', engine, faceted };
    }
    return out;
}

/** Polygons a push must add, in planes the part had no face in, per curved face it loses before the loss reads as faceting. */
const FACETS_PER_CURVED_FACE = 8;

/** A mesh's curved faces, counted, and its flat ones: each one's plane, and whether straight edges bound it. */
function facesOf(mesh: HalfEdgeMesh): { curved: number; flat: { n: Vec; at: Vec; polygon: boolean }[] } {
    const q = kernelQuery(mesh);
    let curved = 0;
    const flat: { n: Vec; at: Vec; polygon: boolean }[] = [];
    for (const id of q.faceIds()) {
        const f = q.face(id)!;
        const corner = f.outline.length > 0 ? q.position(f.outline[0]) : null;
        if (!f.flat) curved++;
        else if (f.normal && corner) flat.push({ n: [...f.normal] as Vec, at: [...corner] as Vec, polygon: f.edgeIds.every((e) => q.edge(e)?.curve === 'line') });
    }
    return { curved, flat };
}

/** How many polygons of `after` lie in no plane that a flat face of `before` lies in: what a curved face comes back as when it is faceted. */
function newPolygons(before: ReturnType<typeof facesOf>, after: ReturnType<typeof facesOf>, size: number): number {
    const dot = (a: Vec, b: Vec) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
    return after.flat.filter(({ n, at, polygon }) => polygon && !before.flat.some((o) =>
        Math.hypot(...n.map((v, k) => v - Math.sign(dot(n, o.n)) * o.n[k])) <= APPROXIMATION_REL
        && Math.abs(dot(o.n, at) - dot(o.n, o.at)) <= APPROXIMATION_REL * size)).length;
}

/**
 * Push faces of each model (the first three, solids then sheets): two
 * faces, curved and flat in turn, each out and in by 5% of the model's
 * box diagonal, each push on a fresh copy. A committed push must add no
 * validator problem, must not rebuild curved faces as facets, and must
 * move a solid's volume the way it pushed.
 */
async function pushFacesStep(model: Model, faces: number, distance: number): Promise<Record<string, StepOutcome>> {
    const out: Record<string, StepOutcome> = {};
    const hosts = [...model.solids.map((m) => [m, true] as const), ...model.sheets.map((m) => [m, false] as const)].slice(0, 3);
    for (const [i, [mesh, closed]] of hosts.entries()) {
        const q = kernelQuery(mesh);
        const ids = q.faceIds();
        const flat = ids.filter((id) => q.face(id)!.flat), curved = ids.filter((id) => !q.face(id)!.flat);
        const pick: string[] = [];
        for (let k = 0; pick.length < faces && (k < flat.length || k < curved.length); k++) {
            if (k < curved.length) pick.push(curved[k]);
            if (pick.length < faces && k < flat.length) pick.push(flat[k]);
        }
        const { min, max } = bounds(mesh);
        const d = Math.hypot(...max.map((v, k) => v - min[k])) * distance;
        for (const [j, faceId] of pick.entries()) {
            for (const sign of [1, -1]) {
                const key = `push#${i}.${j}${sign > 0 ? '+' : '-'}`;
                const host = mesh.clone();
                const problemsBefore = problemsOf(host, closed);
                const facesBefore = checking(() => facesOf(host));
                const volBefore = closed ? volumeOf(host) : null;
                const r = await offset(meshVerbContext(host), { mode: 'push', faceIds: [faceId], distance: sign * d });
                if (!r.ok) { out[key] = { status: 'refused', detail: r.error?.code ?? 'unknown' }; continue; }
                const added = [...problemsOf(host, closed)].filter((p) => !problemsBefore.has(p));
                const facesAfter = checking(() => facesOf(host));
                const lost = facesBefore.curved - facesAfter.curved;
                const volAfter = closed ? volumeOf(host) : null;
                if (added.length) out[key] = { status: 'wrong', detail: `validator: ${added[0]}` };
                else if (crossesAnew(host, mesh)) out[key] = { status: 'wrong', detail: CROSSES };
                else if (lost > 0 && checking(() => newPolygons(facesBefore, facesAfter, d / distance)) >= FACETS_PER_CURVED_FACE * lost) out[key] = { status: 'wrong', detail: 'faceted' };
                else if (volBefore !== null && volAfter !== null && sign * (volAfter - volBefore) < -1e-6 * Math.abs(volBefore)) out[key] = { status: 'wrong', detail: 'volume moved the wrong way' };
                else out[key] = { status: 'ok' };
            }
        }
    }
    return out;
}

const BOOLEANS = { fuse: unite, cut: subtract, tuc: subtract, common: intersect } as const;

/** OpenCASCADE's Boolean of the file's two solids, the object first. */
async function booleanStep(model: Model, step: Extract<Suite['steps'][number], { op: 'boolean' }>): Promise<StepOutcome> {
    if (model.solids.length !== 2) return { status: 'read-failed', detail: `${model.solids.length} closed solids read, 2 expected` };
    const [object, tool] = step.kind === 'tuc' ? [model.solids[1], model.solids[0]] : model.solids;
    // A tool that runs through itself as read hands its crossing to the result: only a clean tool is held to rule 45.
    const start = checking(() => ((facesMeetImplOrNull()?.checkFacesMeet(tool).length ?? 1) === 0 ? object.clone() : null));
    const r = await BOOLEANS[step.kind](meshVerbContext(object), { other: tool });
    const empty = !r.ok || object.faces.size === 0;
    if (step.expectEmpty) return empty ? { status: 'ok' } : { status: 'wrong', detail: 'a result where OpenCASCADE has none' };
    if (!r.ok) return { status: 'refused', detail: r.error?.code ?? 'unknown' };
    const engine = r.value?.engine, faceted = r.value?.faceted ?? 0;
    const problems = checking(() => validate(object, { expectClosed: true }).problems);
    if (problems.length) return { status: 'wrong', detail: `validator: ${problems[0].message}`, engine, faceted };
    if (start && crossesAnew(object, start)) return { status: 'wrong', detail: CROSSES, engine, faceted };
    if (!step.reference) return { status: 'ok', engine, faceted };
    const { status, misses } = checking(() => compareReference(computeMassProperties(object), step.reference));
    return misses.length ? { status, detail: misses.join(', '), engine, faceted } : { status, engine, faceted };
}

/**
 * An IFC model's element volumes against IfcOpenShell's measures of the same
 * file (`reference`), or against the net volumes the file's own quantity
 * sets give (`quantities`), and their boxes against IfcOpenShell's
 * (`placement`): test-models/corpus/ifc/reference/<id>.json.
 */
function ifcVolumeStep(entry: Entry, model: Model, op: 'reference' | 'quantities' | 'placement'): StepOutcome {
    if (!model.ifc) return { status: 'unchecked', detail: 'not an IFC model' };
    const path = join(dirname(process.env.CORPUS_MANIFEST!), 'reference', `${entry.id}.json`);
    if (!existsSync(path)) return { status: 'unchecked', detail: 'no reference measures' };
    const asidePath = join(dirname(process.env.CORPUS_MANIFEST!), op === 'placement' ? 'placement-set-aside.json' : 'reference-set-aside.json');
    const aside = existsSync(asidePath) ? (JSON.parse(readFileSync(asidePath, 'utf8')) as Record<string, Record<string, string>>)[entry.id] : undefined;
    const reference = JSON.parse(readFileSync(path, 'utf8'));
    if (op === 'placement') return comparePlacement(model.ifc, reference, aside);
    return compareElements(model.ifc, reference, op === 'reference' ? 'volume' : 'netVolume', aside);
}

/** The source document's checks (scripts/corpus/ifc-document.ts). */
async function ifcDocumentStep(entry: Entry, model: Model, op: 'document' | 'attributes'): Promise<StepOutcome> {
    if (!model.ifcRead) return { status: 'unchecked', detail: 'not an IFC model' };
    const { read, bytes } = model.ifcRead;
    if (op === 'document') return await documentStep(bytes, read);
    const dir = dirname(process.env.CORPUS_MANIFEST!);
    const path = join(dir, 'attributes', `${entry.id}.json`);
    if (!existsSync(path)) return { status: 'unchecked', detail: 'no reference attributes (IfcOpenShell does not read this schema)' };
    const asidePath = join(dir, 'attributes-set-aside.json');
    const aside = existsSync(asidePath) ? (JSON.parse(readFileSync(asidePath, 'utf8')) as Record<string, Record<string, string>>)[entry.id] : undefined;
    return attributesStep(read, JSON.parse(readFileSync(path, 'utf8')) as AttributeReference, aside);
}

/** Why a closed body that reads as sheet metal is not made a sheet, or null when it is one or does not read as one. */
function nearSheet(mesh: HalfEdgeMesh): string | null {
    const reading = readSheet(mesh);
    if (!reading.ok) return null;
    const s = sheetFromPart(mesh, reading.sheet);
    return s.ok ? null : s.reason;
}

/**
 * The bodies read as sheet-metal parts: each one's thickness, bends and
 * deviation (to three figures, in millimeters), and whether a bent one
 * unfolds flat with its plates (`planFold`, progress 0). A part that
 * reads as sheet metal but whose plate is not the part is `refused` with
 * the reason; a file with neither is `unchecked`. So a part that stops
 * reading as a sheet regresses, and one that starts to is improved.
 */
function sheetStep(model: Model): StepOutcome {
    const sheets = model.stepSheets ?? [];
    const near = model.nearSheets ?? [];
    const nearly = near.length ? `${near.length} nearly a sheet (${[...new Set(near)].join(', ')})` : '';
    if (!sheets.length) return near.length ? { status: 'refused', detail: nearly } : { status: 'unchecked', detail: 'no sheet' };
    const mm = (m: number) => Number((m * 1000).toPrecision(3));
    // Below a nanometer is rounding in the plate's arithmetic: it reads 0.
    const within = (m: number) => (m < 1e-9 ? 0 : mm(m));
    const said: string[] = [];
    for (const s of sheets) {
        const q = kernelQuery(meshOf(s.model));
        const bends = q.edgeIds().filter((id) => q.edge(id)?.crease).length;
        if (!bends) {
            said.push(`${mm(s.material.thickness)} mm, flat, within ${within(s.deviation)} mm`);
            continue;
        }
        const flat = planFold(q, { faceIds: q.faceIds(), progress: 0, material: sheetMaterialFrom(s.material) });
        const unfolds = !flat.ok ? `does not unfold (${flat.code})` : flat.outcome === 'reached' ? 'unfolds flat' : `stops unfolding (${flat.outcome})`;
        if (!flat.ok || flat.outcome !== 'reached') return { status: 'wrong', detail: `sheet ${mm(s.material.thickness)} mm with ${bends} bends ${unfolds}` };
        said.push(`${mm(s.material.thickness)} mm, ${bends} bend${bends === 1 ? '' : 's'}, within ${within(s.deviation)} mm, ${unfolds}`);
    }
    return { status: 'ok', detail: `${sheets.length} sheet${sheets.length > 1 ? 's' : ''}: ${said.join('; ')}${nearly ? `; ${nearly}` : ''}` };
}

async function runCase(entry: Entry): Promise<CaseOutcome> {
    const start = performance.now();
    const steps: Record<string, StepOutcome> = {};
    // Each operation's time, kept apart from the steps so a record never holds a time (scripts/quality/measure.mjs reads it).
    const times: Record<string, number> = {};
    const model = await readModel(entry);
    times.read = Math.round(performance.now() - start);
    if (!('solids' in model)) return { id: entry.id, steps: { read: model }, ms: Math.round(performance.now() - start), times };
    for (const step of entry.steps ?? manifest.steps) {
        const stepStart = performance.now();
        checkingMs = 0;
        // A step that throws is that step's outcome; the steps after it still run.
        try {
            if (step.op === 'boolean') steps.boolean = await booleanStep(model, step);
            else if (step.op === 'import') steps.import = importStep(entry, model);
            else if (step.op === 'reference' || step.op === 'quantities' || step.op === 'placement') steps[step.op] = ifcVolumeStep(entry, model, step.op);
            else if (step.op === 'document' || step.op === 'attributes') steps[step.op] = await ifcDocumentStep(entry, model, step.op);
            else if (step.op === 'fold-states') Object.assign(steps, model.fold ? await foldStatesSteps(model.fold) : {});
            else if (step.op === 'stl-fit') steps['stl-fit'] = model.stl ? await stlFitStep(model.stl) : { status: 'unchecked', detail: 'not an STL file' };
            else if (step.op === 'stl-roundtrip') steps['stl-roundtrip'] = await stlRoundTripStep(model.solids);
            else if (step.op === 'sheet') steps.sheet = sheetStep(model);
            else if (step.op === 'dxf-draw') steps['dxf-draw'] = model.dxf ? await dxfDrawStep(model.dxf) : { status: 'unchecked', detail: 'not a DXF file' };
            else if (step.op === 'write') steps.write = model.fold ? await foldWriteStep(model.fold) : model.dxf ? await dxfWriteStep(model.dxf) : { status: 'unchecked', detail: 'not a FOLD or DXF file' };
            else if (step.op === 'subtract-box') Object.assign(steps, await subtractBoxStep(model, step.size ?? 0.4));
            else if (step.op === 'push-faces') Object.assign(steps, await pushFacesStep(model, step.faces ?? 2, step.distance ?? 0.05));
        } catch (error) {
            steps[step.op] = { status: 'threw', detail: String(error instanceof Error ? error.message : error).split('\n')[0] };
        }
        times[step.op] = (times[step.op] ?? 0) + Math.round(performance.now() - stepStart - checkingMs);
        if (checkingMs >= 1) times[`${step.op} checks`] = (times[`${step.op} checks`] ?? 0) + Math.round(checkingMs);
    }
    return { id: entry.id, steps, ms: Math.round(performance.now() - start), times };
}

async function main(): Promise<void> {
    // The kernel's own messages (a refusal's explanation) would bury the run's output; the outcome carries the code.
    if (!process.env.CORPUS_VERBOSE) for (const k of ['log', 'info', 'warn', 'error', 'debug'] as const) console[k] = () => {};
    setMeshPostconditionGate(true);
    await loadKernel();
    await loadFacesMeet();
    process.stdout.write(`@@corpus ${JSON.stringify({ ready: true, suite })}\n`);
    for await (const line of createInterface({ input: process.stdin })) {
        const id = line.trim();
        if (!id) continue;
        const entry = entries.get(id);
        let out: CaseOutcome;
        takeBspEngineTally();
        if (!entry) out = { id, steps: { read: { status: 'threw', detail: 'not in the manifest' } }, ms: 0 };
        else {
            try {
                out = await runCase(entry);
            } catch (error) {
                out = { id, steps: { run: { status: 'threw', detail: String(error instanceof Error ? error.message : error).split('\n')[0] } }, ms: 0 };
            }
        }
        const bsp = takeBspEngineTally();
        if (bsp.alone > 0 || Object.keys(bsp.fallback).length > 0 || Object.keys(bsp.refused).length > 0) out.bsp = bsp;
        out.peakRss = process.resourceUsage().maxRSS * 1024;
        out.heap = process.memoryUsage().heapUsed;
        process.stdout.write(`@@corpus ${JSON.stringify(out)}\n`);
    }
}

void main();
