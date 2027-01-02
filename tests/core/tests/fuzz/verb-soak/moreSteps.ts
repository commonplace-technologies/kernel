/**
 * The verb fuzzer's steps for the verbs it did not call before the testing
 * audit of 1 January 2027: `erase`, `fillet` (an edge and a corner),
 * `patch` (a frame of four lines), `develop` (a rail with a cylindrical or
 * conic family, and a tangent developable), `regrain`, `merge`,
 * `annotate`, `insert`, `foldLayers`, `foldCurvedCrease`, `section`, and
 * drawing an ellipse, a curve and points (loose, or on a face they
 * imprint). And `sweep-path`: a sweep along an arc, a line and an arc, or
 * lines that bend very slightly (`sweepPath.ts`), which the grid sweep in
 * `VerbFuzzer.ts` never draws. `VerbFuzzer.ts` runs them with every check it makes of the
 * other steps (validity, refusals that change nothing, undo and redo, paper);
 * the checks particular to a step are here.
 *
 * Operands are grid indices and small integers, as in `arbVerbSequence.ts`,
 * so a case shrinks toward small on-grid operands.
 * @internal
 */
import * as fc from 'fast-check';
import {
    annotate,
    develop,
    draw,
    erase,
    fillet,
    loft,
    fold,
    foldCurvedCrease,
    foldLayers,
    insert,
    loadModel,
    merge,
    MeshHistory,
    Model,
    patch,
    regrain,
    saveModel,
    section,
    sweep,
    type VerbResult,
} from '../../../../../packages/kernel/src/kernel';
import { modelOf } from '../../../../../packages/kernel/src/core/Model';
import { meshOf } from '../../../../../packages/kernel/src/core/half-edge/ModelTable';
import { unfoldFaces } from '../../../../../packages/kernel/src/core/analysis/Unfolding';
import type { FuzzDocument } from './VerbFuzzer';
import { madeVolumeBreaks } from './stepIntent';
import { sweepPathPlan } from './sweepPath';

type P3 = [number, number, number];

const p = (x: number, y: number, z: number): P3 => [x, y, z];

/**
 * A step of a verb this file adds.
 * @internal
 */
export type MoreStep =
    /**
     * A square or circle `size` grid steps wide swept, centered, along an arc, a line and an arc
     * joined tangent (and a line after), or lines that bend very slightly: see `sweepPath.ts`.
     */
    | { op: 'sweep-path'; size: number; circle: boolean; kind: number; tangent: number; side: number; radius: number; degrees: number; lead: number; bend: number; legs: number }
    /** `what`: 0 a face, 1 an edge, 2 a vertex, picked by `index` in the document's order. */
    | { op: 'erase'; what: number; index: number }
    /** An edge fillet of radius `radius / 8` grid steps, or (`corner`) a corner fillet of two edges of one mesh. */
    | { op: 'fillet'; edge: number; radius: number; corner: boolean; other: number }
    /**
     * A box `size` grid steps wide, `lift[0]` high, lofted to a top turned `lift[1]` × 15°,
     * its face `lift[2]` erased, and the opening patched.
     */
    | { op: 'patch'; size: [number, number]; lift: [number, number, number, number]; divide: boolean; nudge: boolean }
    /** `kind` 0 a cylindrical rail, 1 a conic rail, 2 a tangent developable, from four grid controls. */
    | { op: 'develop'; kind: number; controls: [P3, P3, P3, P3]; along: P3; scale: number; far: number }
    /** `kind` 0 flip, 1 propagate, 2 all, on the face `face` (among the document's faces). */
    | { op: 'regrain'; kind: number; face: number }
    /** Two triangles sharing an edge, their far corners lifted by `a` and `b`, merged. */
    | { op: 'merge'; a: number; b: number }
    /** Color and tag faces from `face`, `count` of them. */
    | { op: 'annotate'; face: number; count: number; color: number; tags: number }
    /** Insert a box (or a cylinder) of its own into a mesh, placed `by` grid steps and turned `turn` quarter turns about z. */
    | { op: 'insert'; into: number; size: P3; round: boolean; by: P3; turn: number }
    /** A sheet, a straight crease folded flat, then the layers folded again about a second line. */
    | { op: 'fold-layers'; size: [number, number]; crease: number; line: number; kind: number }
    /** A sheet with an arc (or a cubic) across it, folded along it. */
    | { op: 'fold-curved'; size: [number, number]; bulge: number; cubic: boolean; degrees: number }
    /** A section of a mesh by a plane through grid point `at` with normal axis `axis` (3: a diagonal). */
    | { op: 'section'; solid: number; at: P3; axis: number }
    /** `shape` 0 an ellipse, 1 a curve, 2 points; on the face `host` (when set) of the document, else loose in the root. */
    | { op: 'sketch'; shape: number; at: P3; a: P3; b: P3; radius: number; host: number | null }
    /** Save every mesh through the public `saveModel` and load it back: each must load, and load back the same. */
    | { op: 'save' }
    /** Save and load back, then carry on from the loaded meshes with a new history, as opening the file does. */
    | { op: 'reload' }
    /** Redo the last undone step. */
    | { op: 'redo' };

/**
 * The steps that only read the document: no undo step of their own.
 * @internal
 */
export const READ_ONLY_OPS = new Set<string>(['section', 'save', 'reload']);

const cell = fc.integer({ min: 0, max: 6 });
const at = fc.tuple(cell, cell, cell);
const small = fc.integer({ min: -3, max: 3 });
const off = fc.tuple(small, small, small);
const index = fc.nat({ max: 1024 });
const len = fc.integer({ min: 1, max: 6 });

/**
 * The arbitraries, weighted so the verbs that edit solids (erase, fillet,
 * merge, insert) come up as often as the rest together.
 * @internal
 */
export const arbMoreStep: fc.Arbitrary<MoreStep> = fc.oneof(
    {
        weight: 2,
        arbitrary: fc.record({
            op: fc.constant('sweep-path' as const), size: fc.integer({ min: 1, max: 2 }), circle: fc.boolean(), kind: fc.nat({ max: 2 }),
            tangent: fc.nat({ max: 4 }), side: fc.nat({ max: 3 }), radius: fc.integer({ min: 2, max: 5 }), degrees: fc.constantFrom(30, 90, 135, 180),
            lead: fc.nat({ max: 2 }), bend: fc.integer({ min: -5, max: 5 }), legs: fc.integer({ min: 2, max: 4 }),
        }),
    },
    { weight: 3, arbitrary: fc.record({ op: fc.constant('erase' as const), what: fc.nat({ max: 2 }), index }) },
    { weight: 3, arbitrary: fc.record({ op: fc.constant('fillet' as const), edge: index, radius: fc.integer({ min: 1, max: 8 }), corner: fc.boolean(), other: index }) },
    { weight: 1, arbitrary: fc.record({ op: fc.constant('patch' as const), size: fc.tuple(len, len), lift: fc.tuple(small, small, small, small), divide: fc.boolean(), nudge: fc.boolean() }) },
    { weight: 1, arbitrary: fc.record({ op: fc.constant('develop' as const), kind: fc.nat({ max: 2 }), controls: fc.tuple(off, off, off, off), along: off, scale: fc.integer({ min: 2, max: 4 }), far: fc.integer({ min: 1, max: 4 }) }) },
    { weight: 1, arbitrary: fc.record({ op: fc.constant('regrain' as const), kind: fc.nat({ max: 2 }), face: index }) },
    { weight: 2, arbitrary: fc.record({ op: fc.constant('merge' as const), a: index, b: index }) },
    { weight: 1, arbitrary: fc.record({ op: fc.constant('annotate' as const), face: index, count: fc.integer({ min: 1, max: 3 }), color: fc.nat({ max: 3 }), tags: fc.nat({ max: 2 }) }) },
    { weight: 2, arbitrary: fc.record({ op: fc.constant('insert' as const), into: index, size: fc.tuple(len, len, len), round: fc.boolean(), by: at, turn: fc.nat({ max: 3 }) }) },
    { weight: 1, arbitrary: fc.record({ op: fc.constant('fold-layers' as const), size: fc.tuple(fc.integer({ min: 2, max: 6 }), len), crease: fc.nat({ max: 4 }), line: fc.nat({ max: 4 }), kind: fc.nat({ max: 3 }) }) },
    { weight: 1, arbitrary: fc.record({ op: fc.constant('fold-curved' as const), size: fc.tuple(fc.integer({ min: 2, max: 6 }), fc.integer({ min: 2, max: 6 })), bulge: fc.integer({ min: 1, max: 3 }), cubic: fc.boolean(), degrees: fc.constantFrom(-150, -90, -30, 30, 90, 150) }) },
    { weight: 1, arbitrary: fc.record({ op: fc.constant('section' as const), solid: index, at, axis: fc.nat({ max: 3 }) }) },
    { weight: 2, arbitrary: fc.record({ op: fc.constant('sketch' as const), shape: fc.nat({ max: 2 }), at, a: off, b: off, radius: fc.integer({ min: 1, max: 4 }), host: fc.option(index, { nil: null }) }) },
);

/**
 * How many new faces that are not paper a step's value says it made: a
 * Boolean, the facets of curved walls its BSP fallback left
 * (`CombineValue.faceted`); a patch, its fill when it says it is not
 * developable (`PatchFrameValue.build`, each piece's when it divided).
 * @internal
 */
export function statedLosses(step: { op: string }, value: unknown): number {
    if (step.op === 'combine') return (value as { faceted?: number } | undefined)?.faceted ?? 0;
    if (step.op !== 'patch' || !value || typeof value !== 'object') return 0;
    const v = value as { build?: string | null; pieces?: readonly { build?: string | null }[] };
    const loose = (b?: string | null) => b === 'twisted-ruled' || b === 'doubly-curved';
    return v.pieces ? v.pieces.filter((x) => loose(x.build)).length : loose(v.build) ? 1 : 0;
}

/**
 * The steps of a long session besides the verbs: save, reload, redo.
 * @internal
 */
export const arbSessionStep: fc.Arbitrary<MoreStep> = fc.oneof(
    { weight: 2, arbitrary: fc.constant({ op: 'save' as const }) },
    { weight: 1, arbitrary: fc.constant({ op: 'reload' as const }) },
    { weight: 2, arbitrary: fc.constant({ op: 'redo' as const }) },
);

/**
 * Every mesh of `doc` saved through the public API and loaded back, by id;
 * the problems, when one does not load or loads back different.
 */
function roundTrips(doc: FuzzDocument): { loaded: Map<string, unknown>; problems: string[] } {
    const loaded = new Map<string, unknown>();
    const problems: string[] = [];
    for (const [id, mesh] of doc.meshes()) {
        const back = loadModel(JSON.parse(JSON.stringify(saveModel(modelOf(mesh)))));
        if (!back.ok) { problems.push(`mesh ${id} does not load back: ${back.error.code}: ${back.error.message}`); continue; }
        const json = meshOf(back.model).toJSON();
        if (JSON.stringify(json) !== JSON.stringify(mesh.toJSON())) problems.push(`mesh ${id} loads back different`);
        loaded.set(id, json);
    }
    return { loaded, problems };
}

const COLORS = ['#c04020', 'rgb(10, 200, 30)', 'steelblue', 'hsl(200 50% 50%)'];
const TAGS = [[], ['a'], ['a', 'b c']];

/** A drawn sheet's area, as its unfolded pieces measure it. */
function unfoldedArea(doc: FuzzDocument, mesh: Parameters<typeof unfoldFaces>[0]): number | string {
    void doc;
    const pattern = unfoldFaces(mesh, [...mesh.faces.keys()]);
    if (pattern.refused.length) return `the folded sheet does not unfold: ${pattern.refused.map((r) => r.code).join(', ')}`;
    let area = 0;
    for (const piece of pattern.islands.flatMap((i) => i.pieces)) {
        piece.loops.forEach((loop, i) => {
            let a = 0;
            for (let k = 0; k < loop.length; k++) {
                const [x0, y0] = loop[k], [x1, y1] = loop[(k + 1) % loop.length];
                a += x0 * y1 - x1 * y0;
            }
            area += (i === 0 ? 1 : -1) * Math.abs(a) / 2;
        });
    }
    return area;
}

/**
 * A check that a folded sheet still unfolds to its area, to `rel` of it: a
 * curved panel unfolds along its tessellated outline, so a curved crease
 * is measured to its chords' sag.
 */
function keepsArea(doc: FuzzDocument, mesh: Parameters<typeof unfoldFaces>[0], area: number, rel = 1e-9): () => string[] {
    return () => {
        const got = unfoldedArea(doc, mesh);
        if (typeof got === 'string') return [got];
        return Math.abs(got - area) > rel * Math.max(doc.grid ** 2, area) ? [`the fold changed the sheet's area: ${area} -> ${got}`] : [];
    };
}

type Ran = { result: VerbResult<unknown>; check?: () => string[]; intent?: () => string[] } | null;

const NONE = { vertices: [], halfEdges: [], faces: [] };

/** A read's outcome: nothing changed. */
const read = (): VerbResult<unknown> => ({ ok: true, value: undefined, notices: [], created: NONE, removed: NONE, became: { faces: [], halfEdges: [], bodies: [] } } as unknown as VerbResult<unknown>);

/** A refusal made here, when a step's own setup fails in a way that is a defect. */
const setupRefused = (code: string, message: string): VerbResult<unknown> => ({
    ok: false, value: undefined, notices: [], error: { code, message, kind: 'internal' },
    created: { vertices: [], halfEdges: [], faces: [] }, removed: { vertices: [], halfEdges: [], faces: [] }, became: { faces: [], halfEdges: [], bodies: [] },
} as unknown as VerbResult<unknown>);

/**
 * The step's verb on `doc`, after drawing what it needs; `null` when the
 * document has no operand for it (skipped).
 * @internal
 */
export async function runMoreStep(doc: FuzzDocument, step: MoreStep): Promise<Ran> {
    // The document's grid step (`FuzzDocument.scale`): `g` of grid steps is a length or a direction,
    // `at` of them and `P` of lengths a point from its origin; directions stay `p`.
    const G = doc.grid;
    const g = (c: readonly number[]): P3 => [c[0] * G, c[1] * G, c[2] * G];
    const at = (c: readonly number[]): P3 => doc.at(c[0] * G, c[1] * G, c[2] * G);
    const P = (x: number, y: number, z: number): P3 => doc.at(x, y, z);
    switch (step.op) {
        case 'erase': {
            const all = doc.faces();
            const pool: { id: string; path: string[] }[] =
                step.what === 0 ? all.map((f) => ({ id: f.face.id, path: f.path }))
                    : step.what === 1 ? doc.edges().map((e) => ({ id: e.id, path: e.path }))
                        : [...doc.meshes()].flatMap(([id, mesh]) => [...mesh.vertices.keys()].map((v) => ({ id: v, path: id === 'root' ? [] : [id] })));
            if (pool.length === 0) return null;
            const pick = pool[step.index % pool.length];
            doc.markVerb();
            return { result: await erase(doc.ctx(pick.path), { entityIds: [pick.id] }) };
        }
        case 'fillet': {
            const edges = doc.edges();
            if (edges.length === 0) return null;
            const a = edges[step.edge % edges.length];
            const radius = (step.radius / 8) * G;
            if (!step.corner) {
                doc.markVerb();
                return { result: await fillet(doc.ctx(a.path), { kind: 'edge', edgeId: a.id, radius }) };
            }
            const same = edges.filter((e) => e.mesh === a.mesh && e.id !== a.id);
            if (same.length === 0) return null;
            const b = same[step.other % same.length];
            doc.markVerb();
            return { result: await fillet(doc.ctx(a.path), { kind: 'corner', firstEdgeId: a.id, secondEdgeId: b.id, radius }) };
        }
        case 'patch': {
            // A box, or a loft to a top turned `turn` × 15° (twisted walls), with face `face` erased: the opening is patched.
            const path = doc.newContext('Patch');
            const ctx = doc.ctx(path);
            const [w, d] = [step.size[0] * G, step.size[1] * G];
            const h = (Math.abs(step.lift[0]) + 1) * G;
            const bottom = await draw.rectangle(ctx, { corners: [P(0, 0, 0), P(w, 0, 0), P(w, d, 0), P(0, d, 0)] });
            if (!bottom.ok) return { result: bottom };
            const t = (step.lift[1] * Math.PI) / 12;
            const top = await draw.rectangle(ctx, { origin: P(0, 0, h), xAxis: p(Math.cos(t), Math.sin(t), 0), normal: p(0, 0, 1), width: w, depth: d });
            if (!top.ok) return { result: top };
            const solid = await loft(ctx, { sourceFaceId: bottom.created.faces[0], targetFaceIds: [top.created.faces[0]] });
            if (!solid.ok) return { result: solid };
            const mesh = doc.lastMesh!;
            const faces = [...mesh.faces.keys()];
            const gone = await erase(ctx, { entityIds: [faces[Math.abs(step.lift[2]) % faces.length]] });
            if (!gone.ok) return { result: gone };
            const edgeIds = [...mesh.halfEdges.values()].filter((e) => !e.face && e.twin?.face).map((e) => e.id);
            const count = mesh.faces.size;
            doc.markVerb();
            const result = await patch(ctx, { kind: 'frame', edgeIds, divide: step.divide, nudge: step.nudge });
            return { result, check: () => (result.ok && mesh.faces.size <= count ? ['patch committed and made no face'] : []) };
        }
        case 'develop': {
            const path = doc.newContext('Develop');
            const controls = step.controls.map((c, i) => at([c[0] + i * 2, c[1], c[2]])) as [P3, P3, P3, P3];
            doc.markVerb();
            const ctx = doc.ctx(path);
            const params = step.kind === 0 ? { kind: 'rail' as const, rail: controls, family: { kind: 'cylindrical' as const, offset: g(step.along) } }
                : step.kind === 1 ? { kind: 'rail' as const, rail: controls, family: { kind: 'conic' as const, apex: at([step.along[0], step.along[1], step.along[2] + 7]), scale: 1 / step.scale } }
                    : { kind: 'tangent' as const, directrix: controls, farDistance: step.far * G };
            const result = await develop(ctx, params);
            const mesh = doc.lastMesh!;
            return { result, check: () => (result.ok && !(result.value?.faceId && mesh.faces.has(result.value.faceId)) ? ['develop committed and its face is not in the mesh'] : []) };
        }
        case 'regrain': {
            const faces = doc.faces();
            if (faces.length === 0) return null;
            const f = faces[step.face % faces.length];
            doc.markVerb();
            const ctx = doc.ctx(f.path);
            const result = step.kind === 0 ? await regrain(ctx, { kind: 'flip', faceIds: [f.face.id] })
                : step.kind === 1 ? await regrain(ctx, { kind: 'propagate', faceId: f.face.id })
                    : await regrain(ctx, { kind: 'all', heldFaceIds: [f.face.id] });
            return { result };
        }
        case 'merge': {
            // Two triangles sharing an edge, their far corners lifted `a` and `b` quarter steps: merged into one quad.
            const path = doc.newContext('Merge');
            const ctx = doc.ctx(path);
            const [za, zb] = [((step.a % 7) - 3) * G / 4, ((step.b % 7) - 3) * G / 4];
            const one = await draw.line(ctx, { points: [P(0, 0, 0), P(2 * G, 0, 0), P(0, 2 * G, za)], closed: true });
            if (!one.ok) return { result: one };
            const two = await draw.line(ctx, { points: [P(2 * G, 0, 0), P(2 * G, 2 * G, zb), P(0, 2 * G, za)], closed: true });
            if (!two.ok) return { result: two };
            const mesh = doc.lastMesh!;
            doc.markVerb();
            return { result: await merge(ctx, { entityIds: [...mesh.faces.keys()] }) };
        }
        case 'annotate': {
            const faces = doc.faces();
            if (faces.length === 0) return null;
            const first = faces[step.face % faces.length];
            const ids = faces.filter((f) => f.mesh === first.mesh).slice(0, step.count).map((f) => f.face.id);
            const geometry = JSON.stringify([...first.mesh.vertices.values()].map((v) => v.position.toArray()));
            doc.markVerb();
            const result = await annotate(doc.ctx(first.path), { faceIds: ids, color: step.color === 3 ? null : COLORS[step.color], tags: TAGS[step.tags] });
            const check = () => JSON.stringify([...first.mesh.vertices.values()].map((v) => v.position.toArray())) !== geometry ? ['annotate moved geometry'] : [];
            return { result, check };
        }
        case 'insert': {
            const placed = doc.placed();
            if (placed.length === 0) return null;
            const target = placed[step.into % placed.length];
            const other = new Model();
            const [w, d, h] = g(step.size);
            const made = step.round
                ? await draw.cuboid(other, { base: { kind: 'sector', center: p(0, 0, 0), rim: p(w / 2, 0, 0), normal: p(0, 0, 1), sweepDegrees: 360 }, height: h })
                : await draw.cuboid(other, { base: { kind: 'rectangle', corners: [p(0, 0, 0), p(w, 0, 0), p(w, d, 0), p(0, d, 0)] }, height: h });
            if (!made.ok) return { result: setupRefused('insert.setup-refused', `the inserted ${step.round ? 'cylinder' : 'box'} was refused: ${made.error?.code}`) };
            const t = (step.turn % 4) * Math.PI / 2;
            const [c, s] = [Math.round(Math.cos(t)), Math.round(Math.sin(t))];
            const [x, y, z] = at(step.by);
            const faces = target.mesh.faces.size;
            doc.markVerb();
            const result = await insert(doc.ctx(target.path), { other, matrix: { elements: [c, s, 0, 0, -s, c, 0, 0, 0, 0, 1, 0, x, y, z, 1] } });
            return { result, check: () => (result.ok && target.mesh.faces.size <= faces ? ['insert committed and added no face'] : []) };
        }
        case 'fold-layers': {
            // A sheet w × d, a crease at x folded flat (−180°, the right part over onto the left), then the stack folded about a line across it.
            const path = doc.newContext('Layers');
            const ctx = doc.ctx(path);
            const [w, d] = [step.size[0] * G, step.size[1] * G];
            const sheet = await draw.rectangle(ctx, { corners: [P(0, 0, 0), P(w, 0, 0), P(w, d, 0), P(0, d, 0)] });
            if (!sheet.ok) return { result: sheet };
            const mesh = doc.lastMesh!;
            const x = ((step.crease % Math.max(1, step.size[0] - 1)) + 1) * G;
            if (x >= w) return null;
            const line = await draw.line(ctx, { points: [P(x, 0, 0), P(x, d, 0)] });
            if (!line.ok) return { result: line };
            const crease = line.created.halfEdges.map((id) => mesh.halfEdges.get(id)).find((h) => h?.face && h.twin?.face)?.id;
            if (!crease) return { result: setupRefused('fold-layers.no-crease', 'the line did not divide the sheet') };
            const [ox, oy] = P(0, 0, 0);
            const ground = [...mesh.faces.values()].find((f) => mesh.getFaceVertices(f).some((v) => v.position.x === ox && v.position.y === oy))?.id;
            const flat = await fold(ctx, { faceIds: [...mesh.faces.keys()], groundFaceId: ground, angles: [{ edgeId: crease, degrees: -180 }] });
            if (!flat.ok) return { result: flat };
            // The stack lies over [min(0, 2x − w), x] × [0, d]; the line crosses it at y, the moving side above.
            const y = ((step.line % Math.max(1, step.size[1])) + 0.5) * G;
            const above = Math.min(d, y + G / 4);
            doc.markVerb();
            const result = await foldLayers(ctx, {
                faceIds: [...mesh.faces.keys()], layerFaceIds: [...mesh.faces.keys()], groundFaceId: ground,
                from: P(Math.min(0, 2 * x - w) - G, y, 0), to: P(x + G, y, 0), moving: P(x / 2, above, 0),
                kind: (['to-front', 'to-back', 'inside-reverse', 'outside-reverse'] as const)[step.kind % 4],
            });
            return { result, check: keepsArea(doc, mesh, w * d) };
        }
        case 'fold-curved': {
            // A sheet w × d with an arc (or a cubic) across it from the bottom side to the top, bowed `bulge` quarter steps.
            const path = doc.newContext('CurvedFold');
            const ctx = doc.ctx(path);
            const [w, d] = [step.size[0] * G, step.size[1] * G];
            const sheet = await draw.rectangle(ctx, { corners: [P(0, 0, 0), P(w, 0, 0), P(w, d, 0), P(0, d, 0)] });
            if (!sheet.ok) return { result: sheet };
            const mesh = doc.lastMesh!;
            const mid = w / 2, bow = (step.bulge * G) / 4;
            const crease = step.cubic
                ? await draw.curve(ctx, { controls: [P(mid, 0, 0), P(mid + bow, d / 3, 0), P(mid + bow, (2 * d) / 3, 0), P(mid, d, 0)] })
                : await draw.arc(ctx, { start: P(mid, 0, 0), through: P(mid + bow, d / 2, 0), end: P(mid, d, 0) });
            if (!crease.ok) return { result: crease };
            // The drawn edge with the sheet on both sides.
            const creaseEdgeId = crease.created.halfEdges.map((id) => mesh.halfEdges.get(id)).find((h) => h?.face && h.twin?.face)?.id;
            if (!creaseEdgeId) return { result: setupRefused('fold-curved.no-crease', 'the curve did not divide the sheet') };
            doc.markVerb();
            const result = await foldCurvedCrease(ctx, { creaseEdgeId, degrees: step.degrees });
            return { result, check: keepsArea(doc, mesh, w * d, 1e-5) };
        }
        case 'section': {
            const placed = doc.placed();
            if (placed.length === 0) return null;
            const { mesh } = placed[step.solid % placed.length];
            const normal: P3 = ([[1, 0, 0], [0, 1, 0], [0, 0, 1], [1, 1, 1]] as P3[])[step.axis % 4];
            // A read: no verb, nothing to undo. It must not throw, and what it cuts must measure sensibly.
            const cut = section(modelOf(mesh), { origin: at(step.at), normal });
            const bad = cut.regions.filter((r) => !(Number.isFinite(r.area) && r.area >= 0));
            return { result: read(), check: () => (bad.length ? [`section has ${bad.length} regions of area that is negative or not finite`] : []) };
        }
        case 'save': {
            const { problems } = roundTrips(doc);
            return { result: read(), check: () => problems };
        }
        case 'reload': {
            const { loaded, problems } = roundTrips(doc);
            if (problems.length) return { result: read(), check: () => problems };
            for (const [id, mesh] of doc.meshes()) mesh.fromJSON(loaded.get(id));
            doc.cm = new MeshHistory();
            return { result: read() };
        }
        case 'redo': {
            if (!doc.cm.canRedo()) return null;
            doc.cm.redo();
            return { result: read() };
        }
        case 'sweep-path': {
            const plan = sweepPathPlan(step, G);
            const path = doc.newContext('Sweep');
            const ctx = doc.ctx(path);
            const s = plan.half;
            const drawn = step.circle
                ? await draw.circle(ctx, { center: P(0, 0, 0), radius: s, normal: p(0, 0, 1) })
                : await draw.rectangle(ctx, { corners: [P(-s, -s, 0), P(s, -s, 0), P(s, s, 0), P(-s, s, 0)] });
            const faceId = drawn.created.faces[0];
            if (!drawn.ok || !faceId) return { result: drawn };
            const halfEdges: string[] = [];
            for (const piece of plan.pieces) {
                if (piece.kind === 'arc') {
                    const made = await draw.arc(ctx, { center: P(...piece.center), start: P(...piece.start), normal: piece.normal, sweepDegrees: piece.degrees });
                    if (!made.ok) return { result: made };
                    halfEdges.push(...made.created.halfEdges);
                    continue;
                }
                const made = await draw.line(ctx, { points: piece.points.map((q) => P(...q)), closed: piece.kind === 'ring' });
                if (!made.ok) return { result: made };
                if (piece.kind === 'ring') {
                    // A closed line makes a face: erase it, so that only the wire is left to sweep along.
                    const erased = await erase(ctx, { entityIds: made.created.faces });
                    if (!erased.ok) return { result: erased };
                    halfEdges.push(...made.value.halfEdgeIds);
                } else halfEdges.push(...made.created.halfEdges);
            }
            const mesh = doc.lastMesh;
            doc.markVerb();
            const result = await sweep(ctx, { profileFaceId: faceId, pathEdgeIds: halfEdges }, { position: 'center' });
            return { result, intent: () => madeVolumeBreaks(`sweep along ${plan.what}`, mesh, plan.volume) };
        }
        case 'sketch': {
            const faces = doc.faces();
            // Points are loose marks (`draw.points` takes no host face): only an ellipse or a curve is drawn on one.
            const host = step.host === null || faces.length === 0 || step.shape === 2 ? null : faces[step.host % faces.length];
            const path = host ? host.path : [];
            const o = at(step.at);
            const ctx = doc.ctx(path);
            doc.markVerb();
            if (step.shape === 0) {
                const axis = g(step.a);
                if (axis.every((v) => v === 0)) axis[0] = G;
                const result = await draw.ellipse(ctx, { center: o, axis, secondRadius: (step.radius * G) / 2, ...(host ? { hostFaceId: host.face.id } : { normal: p(0, 0, 1) }) });
                return { result };
            }
            if (step.shape === 1) {
                const a = g(step.a), b = g(step.b);
                const result = await draw.curve(ctx, { controls: [o, [o[0] + a[0], o[1] + a[1], o[2] + a[2]], [o[0] + b[0], o[1] + b[1], o[2] + b[2]], [o[0] + step.radius * G, o[1], o[2]]] });
                return { result };
            }
            const result = await draw.points(ctx, { points: [o, [o[0] + step.a[0] * G, o[1] + step.a[1] * G, o[2] + step.a[2] * G]] });
            return { result };
        }
    }
}
