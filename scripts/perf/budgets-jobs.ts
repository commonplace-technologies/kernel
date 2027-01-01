/**
 * The standard jobs the time and memory budgets hold (budgets.ts): one or
 * more for every public verb, query and file reader or writer, each on a
 * fixed small input, and the growth jobs, each the same job at a size and
 * at twice that size.
 *
 * A job's `make` builds its inputs, untimed, and returns the action that
 * is timed. It is called afresh before every timed run, so an action may
 * change what `make` built. Everything goes through the public entries a
 * host imports, except where a helper needs to find a face by where it is.
 */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import {
    Model, develop, draw, erase, imprint, intersect, loadModel, loft, merge, offset, query, redo, revolve, saveModel, skin,
    subtract, sweep, tessellate, undo, unite, validate,
} from '../../packages/kernel/src/kernel/index';
import { annotate, insert, mirror, section } from '../../packages/kernel/src/kernel/experimental';
import { modelOf } from '../../packages/kernel/src/core/Model';
import { meshOf } from '../../packages/kernel/src/core/half-edge/ModelTable';
import { HalfEdgeMesh } from '../../packages/kernel/src/core/half-edge/HalfEdgeMesh';
import { Vector3 } from '../../packages/kernel/src/core/math/linear';
import { readStep, writeStep } from '../../packages/kernel-step/src/index';
import { readStl, writeStl } from '../../packages/kernel-stl/src/index';
import { readDxf, drawDxf } from '../../packages/kernel-dxf/src/index';
import { readFold, writeFold } from '../../packages/kernel-fold/src/index';
import { read3dm, write3dm } from '../../packages/kernel-3dm/src/index';
import { write3mf } from '../../packages/kernel-3mf/src/index';
import { writeGltf } from '../../packages/kernel-gltf/src/index';
import { writeObj } from '../../packages/kernel-obj/src/index';
import { readIfc } from '../../packages/kernel-ifc/src/index';
import { readCityJson } from '../../packages/kernel-cityjson/src/index';
import { readLandXml } from '../../packages/kernel-civil/src/index';
import { facadeGrid, type V3 } from './scaleModels';

export type Action = () => Promise<unknown> | unknown;
export interface Job {
    /** What the job is, as it reads in the report: `verb: what it does`. */
    key: string;
    make: () => Promise<Action>;
}
export interface GrowthJob {
    /** The job at size n, as `key` reads with n put in for `{n}`. */
    key: string;
    /** The smaller size; the larger is twice it. */
    n: number;
    make: (n: number) => Promise<Action>;
}

/** The repository: the runner (budgets.mjs) starts the bundle there. */
const ROOT = process.cwd();
const file = (path: string) => new Uint8Array(readFileSync(join(ROOT, path)));

function ok<T extends { ok: boolean; error?: unknown }>(label: string, r: T): T {
    if (!r.ok) throw new Error(`${label} refused: ${JSON.stringify(r.error).slice(0, 300)}`);
    return r;
}
/** A reader's or writer's result: it did not refuse. */
function read<T>(label: string, r: T): T {
    const x = r as { ok?: boolean; error?: unknown; refusal?: unknown };
    if (x && x.ok === false) throw new Error(`${label} refused: ${JSON.stringify(x.error ?? x.refusal).slice(0, 300)}`);
    return r;
}
/** The faces a verb made. */
const created = (r: unknown): string[] => [...((r as { created?: { faces?: string[] } }).created?.faces ?? [])];
/** The edges a verb made, by their public edge ids. */
function createdEdges(m: Model, r: unknown): string[] {
    const q = query(m);
    return [...new Set(((r as { created?: { halfEdges?: string[] } }).created?.halfEdges ?? []).map((h) => q.edgeIdOf(h)).filter((e): e is NonNullable<typeof e> => !!e))];
}

/** The face of `model` whose normal is within ~8° of `n` and whose centroid is nearest `p`. */
function faceAt(model: Model, p: V3, n: V3): string {
    const mesh = meshOf(model);
    let best = '', nearest = Infinity;
    for (const f of mesh.faces.values()) {
        const vs = mesh.getFaceVertices(f);
        if (vs.length < 3) continue;
        const c = [0, 0, 0], normal = [0, 0, 0];
        for (let i = 0; i < vs.length; i++) {
            const a = vs[i].position, b = vs[(i + 1) % vs.length].position;
            c[0] += a.x / vs.length; c[1] += a.y / vs.length; c[2] += a.z / vs.length;
            // Newell's method for the polygon's normal.
            normal[0] += (a.y - b.y) * (a.z + b.z);
            normal[1] += (a.z - b.z) * (a.x + b.x);
            normal[2] += (a.x - b.x) * (a.y + b.y);
        }
        const length = Math.hypot(normal[0], normal[1], normal[2]) || 1;
        if ((normal[0] * n[0] + normal[1] * n[1] + normal[2] * n[2]) / length < 0.99) continue;
        const d = Math.hypot(c[0] - p[0], c[1] - p[1], c[2] - p[2]);
        if (d < nearest) { nearest = d; best = f.id; }
    }
    if (!best) throw new Error('no face there');
    return best;
}
/** Of the faces `ids`, the one with the fewest vertices: the face a drawn outline closed. */
function smallest(model: Model, ids: readonly string[]): string {
    const mesh = meshOf(model);
    let best = '', fewest = Infinity;
    for (const id of ids) {
        const f = mesh.faces.get(id);
        if (!f) continue;
        const n = mesh.getFaceVertices(f, 'all').length;
        if (n < fewest) { fewest = n; best = id; }
    }
    if (!best) throw new Error('no created face');
    return best;
}
const rectangle = (lo: V3, hi: V3): [V3, V3, V3, V3] => [[lo[0], lo[1], lo[2]], [hi[0], lo[1], lo[2]], [hi[0], hi[1], lo[2]], [lo[0], hi[1], lo[2]]];
async function boxInto(m: Model, lo: V3, hi: V3): Promise<void> {
    ok('box', await draw.cuboid(m, { base: { kind: 'rectangle', corners: rectangle(lo, hi) }, height: hi[2] - lo[2] }));
}
async function box(lo: V3, hi: V3): Promise<Model> {
    const m = new Model();
    await boxInto(m, lo, hi);
    return m;
}
async function cylinder(center: V3, radius: number, height: number): Promise<Model> {
    const m = new Model();
    ok('cylinder', await draw.cuboid(m, { base: { kind: 'sector', center, rim: [center[0] + radius, center[1], center[2]], normal: [0, 0, 1], sweepDegrees: 360 }, height }));
    return m;
}
/** A 2 × 2 × 1 box with a round hole pushed through it: flat and curved faces, a small ordinary part. */
async function drilledBox(): Promise<Model> {
    const m = await box([0, 0, 0], [2, 2, 1]);
    const circle = ok('circle', await draw.circle(m, { center: [1, 1, 1], radius: 0.3, hostFaceId: faceAt(m, [1, 1, 1], [0, 0, 1]) }));
    ok('hole', await offset(m, { mode: 'push', faceIds: [smallest(m, created(circle))], distance: -1 }));
    return m;
}
/** `n` separate 1 × 1 × 1 boxes in a row of rows. */
async function boxes(n: number): Promise<Model> {
    const m = new Model();
    const cols = Math.ceil(Math.sqrt(n));
    for (let i = 0; i < n; i++) await boxInto(m, [(i % cols) * 2, Math.floor(i / cols) * 2, 0], [(i % cols) * 2 + 1, Math.floor(i / cols) * 2 + 1, 1]);
    return m;
}
/** A generated façade of about `faces` faces (scaleModels.ts), as a Model. */
const facade = (faces: number) => modelOf(facadeGrid(faces).mesh);
const placed = (model: Model) => [{ model }];
/** A closed outline of `n` points, lying flat: a zigzag along the top of a rectangle, which does not cross itself. */
function zigzag(n: number): V3[] {
    const pts: V3[] = [];
    for (let i = 0; i < n - 2; i++) pts.push([i * 0.01, i % 2 === 0 ? 1 : 1.05, 0]);
    pts.push([(n - 3) * 0.01, 0, 0], [0, 0, 0]);
    return pts;
}
/** A DXF file of `n` separate LINE entities, in millimeters. */
function dxfLines(n: number): string {
    const out = ['0', 'SECTION', '2', 'HEADER', '9', '$INSUNITS', '70', '4', '0', 'ENDSEC', '0', 'SECTION', '2', 'ENTITIES'];
    for (let i = 0; i < n; i++) out.push('0', 'LINE', '8', '0', '10', String(i * 10), '20', '0', '30', '0', '11', String(i * 10 + 5), '21', '5', '31', '0');
    out.push('0', 'ENDSEC', '0', 'EOF');
    return out.join('\n') + '\n';
}
/** A CityJSON file: the fixture's buildings copied `copies` times side by side. */
function cityCopies(copies: number): string {
    const src = JSON.parse(readFileSync(join(ROOT, 'test-models/import/cityjson/twocube.json'), 'utf8'));
    const out = { ...src, CityObjects: {} as Record<string, unknown>, vertices: [] as number[][] };
    const span = 1 + Math.max(...src.vertices.map((v: number[]) => v[0])) - Math.min(...src.vertices.map((v: number[]) => v[0]));
    const shift = (g: unknown, by: number): unknown => (Array.isArray(g) ? g.map((x) => shift(x, by)) : typeof g === 'number' ? g + by : g);
    for (let c = 0; c < copies; c++) {
        const base = out.vertices.length;
        for (const v of src.vertices) out.vertices.push([v[0] + c * span, v[1], v[2]]);
        for (const [id, o] of Object.entries(src.CityObjects as Record<string, { geometry?: { boundaries: unknown }[] }>)) {
            out.CityObjects[`${id}-${c}`] = { ...o, geometry: o.geometry?.map((g) => ({ ...g, boundaries: shift(g.boundaries, base) })) };
        }
    }
    // With a `transform`, vertices are stored scaled: the copies are shifted in stored units, which is all a size test needs.
    return JSON.stringify(out);
}
const bytes = (s: string) => new TextEncoder().encode(s);

export const JOBS: Job[] = [
    // --- draw ---------------------------------------------------------------
    { key: 'draw.cuboid: a box', make: async () => { const m = new Model(); return () => boxInto(m, [0, 0, 0], [2, 2, 1]); } },
    { key: 'draw.cuboid: a cylinder', make: async () => () => cylinder([0, 0, 0], 1, 2) },
    { key: 'draw.line: a rectangle on a box face', make: async () => { const m = await box([0, 0, 0], [2, 2, 1]); return async () => ok('line', await draw.line(m, { points: [[0.5, 0.5, 1], [1.5, 0.5, 1], [1.5, 1.5, 1], [0.5, 1.5, 1]], closed: true })); } },
    { key: 'draw.line: 100 points on a closed zigzag', make: async () => { const m = new Model(); return async () => ok('zigzag', await draw.line(m, { points: zigzag(100), closed: true })); } },
    { key: 'draw.rectangle: on a box face', make: async () => { const m = await box([0, 0, 0], [2, 2, 1]); return async () => ok('rectangle', await draw.rectangle(m, { corners: [[0.5, 0.5, 1], [1.5, 0.5, 1], [1.5, 1.5, 1], [0.5, 1.5, 1]] })); } },
    { key: 'draw.circle: on a box face', make: async () => { const m = await box([0, 0, 0], [2, 2, 1]); const top = faceAt(m, [1, 1, 1], [0, 0, 1]); return async () => ok('circle', await draw.circle(m, { center: [1, 1, 1], radius: 0.3, hostFaceId: top })); } },
    { key: 'draw.arc: through three points', make: async () => { const m = new Model(); return async () => ok('arc', await draw.arc(m, { start: [1, 0, 0], through: [Math.SQRT1_2, Math.SQRT1_2, 0], end: [0, 1, 0] })); } },
    { key: 'draw.ellipse: free-standing', make: async () => { const m = new Model(); return async () => ok('ellipse', await draw.ellipse(m, { center: [0, 0, 0], axis: [2, 0, 0], secondRadius: 1, normal: [0, 0, 1] })); } },
    { key: 'draw.curve: a cubic Bézier', make: async () => { const m = new Model(); return async () => ok('curve', await draw.curve(m, { controls: [[0, 0, 0], [1, 2, 0], [3, 2, 0], [4, 0, 0]] })); } },
    { key: 'draw.points: 100 points', make: async () => { const m = new Model(); const pts: V3[] = Array.from({ length: 100 }, (_, i) => [i % 10, Math.floor(i / 10), 0]); return async () => ok('points', await draw.points(m, { points: pts })); } },
    // --- edits ----------------------------------------------------------------
    { key: 'offset: push a pocket into a box', make: async () => { const m = await box([0, 0, 0], [2, 2, 1]); const r = ok('line', await draw.line(m, { points: [[0.5, 0.5, 1], [1.5, 0.5, 1], [1.5, 1.5, 1], [0.5, 1.5, 1]], closed: true })); const f = smallest(m, created(r)); return async () => ok('push', await offset(m, { mode: 'push', faceIds: [f], distance: -0.3 })); } },
    { key: 'offset: push a circle through a box', make: async () => { const m = await box([0, 0, 0], [2, 2, 1]); const r = ok('circle', await draw.circle(m, { center: [1, 1, 1], radius: 0.3, hostFaceId: faceAt(m, [1, 1, 1], [0, 0, 1]) })); const f = smallest(m, created(r)); return async () => ok('push', await offset(m, { mode: 'push', faceIds: [f], distance: -1 })); } },
    { key: 'subtract: a box from a box', make: async () => { const m = await box([0, 0, 0], [2, 2, 1]); const o = await box([0.5, 0.5, -1], [1.5, 1.5, 2]); return async () => ok('subtract', await subtract(m, { other: o })); } },
    { key: 'subtract: a cylinder from a box', make: async () => { const m = await box([0, 0, 0], [2, 2, 1]); const o = await cylinder([0.7, 0.9, -0.5], 0.4, 2); return async () => ok('subtract', await subtract(m, { other: o })); } },
    { key: 'unite: two overlapping boxes', make: async () => { const m = await box([0, 0, 0], [2, 2, 1]); const o = await box([1, 1, 0.5], [3, 3, 1.5]); return async () => ok('unite', await unite(m, { other: o })); } },
    { key: 'intersect: two overlapping boxes', make: async () => { const m = await box([0, 0, 0], [2, 2, 1]); const o = await box([1, 1, 0.5], [3, 3, 1.5]); return async () => ok('intersect', await intersect(m, { other: o })); } },
    { key: 'develop: a cylindrical sheet on a rail', make: async () => { const m = new Model(); return async () => ok('develop', await develop(m, { kind: 'rail', rail: [[0, 0, 0], [1, 1, 0], [2, 1, 0], [3, 0, 0]], family: { kind: 'cylindrical', offset: [0, 0, 2] } })); } },
    {
        key: 'sweep: a square along a line and an arc',
        make: async () => {
            const m = new Model();
            const profile = ok('profile', await draw.line(m, { points: [[-0.2, -0.2, 0], [0.2, -0.2, 0], [0.2, 0.2, 0], [-0.2, 0.2, 0]], closed: true }));
            const a = ok('path', await draw.line(m, { points: [[0, 0, 0], [0, 0, 2]] }));
            const b = ok('arc', await draw.arc(m, { start: [0, 0, 2], through: [0.6, 0, 2.6 + 0.2], end: [2, 0, 3] }));
            const path = [...createdEdges(m, a), ...createdEdges(m, b)];
            const face = smallest(m, created(profile));
            return async () => ok('sweep', await sweep(m, { profileFaceId: face, pathEdgeIds: path }));
        },
    },
    {
        key: 'revolve: a rectangle a whole turn',
        make: async () => {
            const m = new Model();
            const r = ok('profile', await draw.line(m, { points: [[1, 0, 0], [2, 0, 0], [2, 0, 1], [1, 0, 1]], closed: true }));
            const face = smallest(m, created(r));
            return async () => ok('revolve', await revolve(m, { profile: { kind: 'face', faceId: face }, axis: { from: [0, 0, 0], to: [0, 0, 1] }, degrees: 360 }));
        },
    },
    {
        key: 'loft: a square to a smaller square above it',
        make: async () => {
            const m = new Model();
            const a = ok('a', await draw.line(m, { points: [[0, 0, 0], [2, 0, 0], [2, 2, 0], [0, 2, 0]], closed: true }));
            const b = ok('b', await draw.line(m, { points: [[0.5, 0.5, 2], [1.5, 0.5, 2], [1.5, 1.5, 2], [0.5, 1.5, 2]], closed: true }));
            const [fa, fb] = [smallest(m, created(a)), smallest(m, created(b))];
            return async () => ok('loft', await loft(m, { sourceFaceId: fa, targetFaceIds: [fb] }));
        },
    },
    {
        key: 'skin: between two lines',
        make: async () => {
            const m = new Model();
            const a = ok('a', await draw.line(m, { points: [[0, 0, 0], [2, 0, 0]] }));
            const b = ok('b', await draw.line(m, { points: [[0, 1, 1], [2, 1.5, 1]] }));
            const [ea, eb] = [createdEdges(m, a)[0], createdEdges(m, b)[0]];
            return async () => ok('skin', await skin(m, { firstRailEdgeId: ea, secondRailEdgeId: eb }));
        },
    },
    {
        key: 'imprint: two crossing twisted sheets',
        make: async () => {
            // Two twisted four-sided sheets, the second right across the first (built on the mesh, as
            // imprintIntersectionsVerb.test.ts does: no public verb draws a twisted quad).
            const mesh = new HalfEdgeMesh();
            const quad = (pts: V3[]) => {
                const vs = pts.map(([x, y, z]) => mesh.addVertex(new Vector3(x, y, z)));
                for (let i = 0; i < 4; i++) mesh.makeFaceEdge(vs[i], vs[(i + 1) % 4]);
                return [...mesh.faces.values()].at(-1)!.id;
            };
            const fa = quad([[-2, -2, 0], [2, -2, 1.2], [2, 2, -0.6], [-2, 2, 1]]);
            const fb = quad([[-3, 0.3, -3], [3, -0.4, -3], [3, 1.0, 3], [-3, -0.8, 3]]);
            const m = modelOf(mesh);
            return async () => ok('imprint', await imprint(m, { firstFaceId: fa, secondFaceId: fb }));
        },
    },
    {
        key: 'merge: two triangles into a quad',
        make: async () => {
            // A diagonal across a box's top cuts it into two triangles.
            const m = await box([0, 0, 0], [2, 2, 1]);
            ok('split', await draw.line(m, { points: [[0, 0, 1], [2, 2, 1]] }));
            const halves = [faceAt(m, [1.5, 0.5, 1], [0, 0, 1]), faceAt(m, [0.5, 1.5, 1], [0, 0, 1])];
            if (halves[0] === halves[1]) throw new Error('the line did not split the top');
            return async () => ok('merge', await merge(m, { entityIds: halves }));
        },
    },
    { key: 'erase: a line', make: async () => { const m = new Model(); const r = ok('line', await draw.line(m, { points: [[0, 0, 0], [1, 1, 0]] })); const e = createdEdges(m, r); return async () => ok('erase', await erase(m, { entityIds: e })); } },
    { key: 'mirror: a copy of a drilled box', make: async () => { const m = await drilledBox(); return async () => ok('mirror', await mirror(m, { plane: { origin: [3, 0, 0], normal: [1, 0, 0] }, copy: true })); } },
    { key: 'insert: a drilled box into a model', make: async () => { const m = await box([0, 0, 0], [1, 1, 1]); const o = await drilledBox(); return async () => ok('insert', await insert(m, { other: o, matrix: { elements: [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 5, 0, 0, 1] } })); } },
    { key: 'annotate: color and tag a face', make: async () => { const m = await box([0, 0, 0], [1, 1, 1]); const f = faceAt(m, [0.5, 0.5, 1], [0, 0, 1]); return async () => ok('annotate', await annotate(m, { faceIds: [f], color: '#b5533c', tags: ['brick'] })); } },
    { key: 'undo: a push', make: async () => { const m = await drilledBox(); return () => undo(m); } },
    { key: 'redo: a push', make: async () => { const m = await drilledBox(); undo(m); return () => redo(m); } },
    // --- queries, on a 2,000-face façade ---------------------------------------
    { key: 'validate: a 2k-face façade', make: async () => { const m = facade(2000); return () => validate(m); } },
    { key: 'tessellate: a 2k-face façade', make: async () => { const m = facade(2000); return () => tessellate(m).frame({ curvature: false, faceDebug: false }); } },
    { key: 'tessellate: a drilled box', make: async () => { const m = await drilledBox(); return () => tessellate(m).frame({ curvature: false, faceDebug: false }); } },
    { key: 'query: every face record of a 2k-face façade', make: async () => { const m = facade(2000); return () => { const q = query(m); return q.faceIds().map((id) => q.face(id)); }; } },
    { key: 'query: mass properties of a drilled box', make: async () => { const m = await drilledBox(); return () => query(m).massProperties(); } },
    { key: 'query: 100 rays picked against a 2k-face façade', make: async () => { const m = facade(2000); return () => { const q = query(m); for (let i = 0; i < 100; i++) q.pickFace([i * 0.3, -10, 3], [0, 1, 0]); }; } },
    { key: 'section: a 2k-face façade across its middle', make: async () => { const m = facade(2000); return () => section(m, { origin: [0, 0.1, 2], normal: [0, 1, 0] }); } },
    { key: 'saveModel: a 2k-face façade', make: async () => { const m = facade(2000); return () => JSON.stringify(saveModel(m)); } },
    { key: 'loadModel: a 2k-face façade', make: async () => { const doc = JSON.parse(JSON.stringify(saveModel(facade(2000)))); return () => loadModel(doc); } },
    // --- readers and writers --------------------------------------------------
    { key: 'writeStep: a drilled box', make: async () => { const m = await drilledBox(); return () => read('writeStep', writeStep(placed(m))); } },
    { key: 'readStep: a drilled box', make: async () => { const text = (writeStep(placed(await drilledBox())) as { text: string }).text; const b = bytes(text); return async () => read('readStep', await readStep(b)); } },
    { key: 'readStep: a 41-part assembly (as1_pe_203)', make: async () => { const b = file('test-models/import/step/as1_pe_203.stp'); return async () => read('readStep', await readStep(b)); } },
    { key: 'writeStl: a drilled box', make: async () => { const m = await drilledBox(); return () => read('writeStl', writeStl(placed(m))); } },
    { key: 'readStl: a drilled box', make: async () => { const w = writeStl(placed(await drilledBox())) as { bytes?: Uint8Array; text?: string }; const b = w.bytes ?? bytes(w.text ?? ''); return async () => read('readStl', await readStl(b)); } },
    { key: 'readDxf: 200 lines', make: async () => { const t = dxfLines(200); return async () => read('readDxf', await readDxf(t)); } },
    { key: 'drawDxf: 200 lines into a model', make: async () => { const d = read('readDxf', await readDxf(dxfLines(200))) as { drawing?: unknown; value?: unknown }; const drawing = (d.drawing ?? d.value ?? d) as Parameters<typeof drawDxf>[1]; return async () => { const m = new Model(); return read('drawDxf', await drawDxf(m, drawing)); }; } },
    { key: 'readFold: a box net', make: async () => { const b = file('test-models/import/fold/box.fold'); return async () => read('readFold', await readFold(b)); } },
    { key: 'writeFold: a developed sheet', make: async () => { const m = new Model(); ok('develop', await develop(m, { kind: 'rail', rail: [[0, 0, 0], [1, 1, 0], [2, 1, 0], [3, 0, 0]], family: { kind: 'cylindrical', offset: [0, 0, 2] } })); return () => writeFold(m); } },
    { key: 'read3dm: a sphere', make: async () => { const b = file('test-models/cases/files/3dm/2026-10-31-sphere.3dm'); return async () => read('read3dm', await read3dm(b)); } },
    { key: 'write3dm: a drilled box', make: async () => { const m = await drilledBox(); return async () => read('write3dm', await write3dm(placed(m))); } },
    { key: 'write3mf: a drilled box', make: async () => { const m = await drilledBox(); return () => read('write3mf', write3mf(placed(m))); } },
    { key: 'writeGltf: a drilled box', make: async () => { const m = await drilledBox(); return () => read('writeGltf', writeGltf(placed(m))); } },
    { key: 'writeObj: a drilled box', make: async () => { const m = await drilledBox(); return () => read('writeObj', writeObj(placed(m))); } },
    { key: 'readIfc: a wall with an opening and a column', make: async () => { const b = file('test-models/import/ifc/wall-opening-column.ifc'); return async () => read('readIfc', await readIfc(b)); } },
    { key: 'readCityJson: two cubes', make: async () => { const b = file('test-models/import/cityjson/twocube.json'); return async () => read('readCityJson', await readCityJson(b)); } },
    { key: 'readLandXml: an alignment test file (cplx_test)', make: async () => { const b = file('test-models/import/landxml/cplx_test.xml'); return async () => read('readLandXml', await readLandXml(b)); } },
];

/**
 * Growth: the same job at n and at 2n. Twice the input may take at most
 * GROWTH_LIMIT times as long (budgets.ts); work in proportion to the input,
 * or to n log n, stays well under it, and work in proportion to n² does not.
 */
export const GROWTH: GrowthJob[] = [
    { key: 'draw.line: a closed zigzag of {n} points', n: 250, make: async (n) => { const m = new Model(); const pts = zigzag(n); return async () => ok('zigzag', await draw.line(m, { points: pts, closed: true })); } },
    { key: 'draw.line: {n} separate lines, one call each', n: 100, make: async (n) => { const m = new Model(); return async () => { for (let i = 0; i < n; i++) ok('line', await draw.line(m, { points: [[i, 0, 0], [i, 1, 0]] })); }; } },
    { key: 'draw.cuboid: {n} separate boxes, one call each', n: 100, make: async (n) => () => boxes(n) },
    { key: 'draw.line: a rectangle on one panel of a {n}-face façade', n: 4000, make: async (n) => { const m = facade(n); return async () => ok('line', await draw.line(m, { points: [[0.4, 0, 0.4], [0.5, 0, 0.4], [0.5, 0, 0.5], [0.4, 0, 0.5]], closed: true })); } },
    { key: 'subtract: a box from {n} separate boxes', n: 50, make: async (n) => { const m = await boxes(n); const o = await box([0.5, 0.5, -1], [1.5, 1.5, 2]); return async () => ok('subtract', await subtract(m, { other: o })); } },
    { key: 'unite: a box with {n} separate boxes', n: 50, make: async (n) => { const m = await boxes(n); const o = await box([0.5, 0.5, 0.5], [1.5, 1.5, 1.5]); return async () => ok('unite', await unite(m, { other: o })); } },
    { key: 'validate: a {n}-face façade', n: 4000, make: async (n) => { const m = facade(n); return () => validate(m); } },
    { key: 'tessellate: a {n}-face façade', n: 4000, make: async (n) => { const m = facade(n); return () => tessellate(m).frame({ curvature: false, faceDebug: false }); } },
    { key: 'saveModel: a {n}-face façade', n: 16000, make: async (n) => { const m = facade(n); return () => JSON.stringify(saveModel(m)); } },
    { key: 'loadModel: a {n}-face façade', n: 4000, make: async (n) => { const doc = JSON.parse(JSON.stringify(saveModel(facade(n)))); return () => loadModel(doc); } },
    { key: 'writeStep: a {n}-face façade', n: 4000, make: async (n) => { const m = facade(n); return () => read('writeStep', writeStep(placed(m))); } },
    { key: 'readStep: {n} boxes', n: 50, make: async (n) => { const b = bytes((writeStep(placed(await boxes(n))) as { text: string }).text); return async () => read('readStep', await readStep(b)); } },
    { key: 'readStl: a {n}-face façade', n: 2000, make: async (n) => { const w = writeStl(placed(facade(n))) as { bytes?: Uint8Array; text?: string }; const b = w.bytes ?? bytes(w.text ?? ''); return async () => read('readStl', await readStl(b)); } },
    { key: 'writeObj: a {n}-face façade', n: 4000, make: async (n) => { const m = facade(n); return () => read('writeObj', writeObj(placed(m))); } },
    { key: 'readDxf: {n} lines', n: 10000, make: async (n) => { const t = dxfLines(n); return async () => read('readDxf', await readDxf(t)); } },
    { key: 'readCityJson: {n} copies of two cubes', n: 50, make: async (n) => { const b = bytes(cityCopies(n)); return async () => read('readCityJson', await readCityJson(b)); } },
];
