/**
 * The `fold` suite's checks (test-models/corpus/README.md): FOLD files from
 * the FOLD specification, Origami Simulator and Rabbit Ear read with
 * `kernel-fold`, each folded state the file records reached with the
 * kernel's Fold, and the sheet written back as a file the FOLD
 * specification allows.
 */
import { fold, validate } from '@commonplace-technologies/kernel';
import { readFold, writeFold, type FoldReadResult } from '@commonplace-technologies/kernel-fold';
import type { StepOutcome } from './measure';
// The state check reads where the kernel places a stored step, which no
// public name gives: from the kernel's source, as this repository's own.
import { placeStep, storedFoldSteps } from '../../packages/kernel/src/core/folding/FoldSequence';
import { largestPanel } from '../../packages/kernel/src/core/folding/planFold';
import { kernelQuery } from '../../packages/kernel/src/core/half-edge/KernelQuery';
import { meshVerbContext } from '../../packages/kernel/src/core/kernelApi';
import { meshOf } from '../../packages/kernel/src/core/half-edge/ModelTable';
import { HalfEdgeMesh } from '../../packages/kernel/src/core/half-edge/HalfEdgeMesh';

type Read = Extract<FoldReadResult, { ok: true }>;
type Doc = Record<string, unknown> & { file_frames?: Record<string, unknown>[] };
type P3 = [number, number, number];

/** What a case keeps of its file: the parsed document and the read. */
export interface FoldCase {
    doc: Doc;
    read: Read;
}

/**
 * How far a folded state may miss the file's, relative to the sheet's
 * size, and still pass (`ok`); up to `NEAR` it is `near`. A file writes
 * coordinates to about six decimals and Origami Simulator's folded forms
 * come from a simulation whose faces stretch a little, so a part in ten
 * thousand is the bar; a wrong crease angle misses by far more.
 */
export const FOLD_STATE_REL = 1e-4;
const NEAR = 1e-3;

const pointOf = (p: unknown): P3 | null =>
    Array.isArray(p) && (p.length === 2 || p.length === 3) && p.every((x) => typeof x === 'number' && Number.isFinite(x))
        ? [p[0], p[1], p[2] ?? 0] : null;

/** Frame `k`'s own vertex coordinates (0 the key frame), when it gives them. */
function frameCoords(doc: Doc, k: number): P3[] | null {
    const frame = k === 0 ? doc : doc.file_frames?.[k - 1];
    const c = frame?.vertices_coords;
    if (!Array.isArray(c)) return null;
    const pts = c.map(pointOf);
    return pts.every((p) => p !== null) ? (pts as P3[]) : null;
}

export async function readFoldCase(text: string): Promise<FoldCase | StepOutcome> {
    let doc: Doc;
    try { doc = JSON.parse(text) as Doc; } catch { return { status: 'read-failed', detail: 'not JSON' }; }
    const read = await readFold(text);
    if (!read.ok) return { status: 'read-failed', detail: `${read.error.code}: ${read.error.message}` };
    return { doc, read };
}

/** The import step: every face the file lists is a face of the sheet, and the sheet passes the validator. */
export function foldImportStep(c: FoldCase): StepOutcome {
    const { doc, read } = c;
    const faces = kernelQuery(meshOf(read.model)).faceIds().length;
    const listed = Array.isArray(doc.faces_vertices) ? doc.faces_vertices.length : null;
    const problems = validate(meshOf(read.model), { expectClosed: false }).problems;
    const lost = read.ledger.filter((l) => l.effect === 'lost').length;
    const detail = `${faces} faces${listed !== null ? ` of ${listed} listed` : ' traced'}, ${read.foldStepCount} fold steps`;
    if (problems.length) return { status: 'wrong', detail: `validator: ${problems[0].message.split(':')[0]}`, lost };
    if (listed !== null && faces !== listed) return { status: 'wrong', detail, lost };
    return { status: 'ok', detail, lost };
}

/**
 * Two steps a recorded state. `state#k`: where the kernel puts the sheet
 * for step k of the fold sequence it read (its crease angles posed from
 * the ground panel, as `writeFold` places a step: no public name gives
 * this, so it is read from the kernel's source), held to the coordinates
 * the file records for that state, after the best rigid fit (Horn's
 * closed-form absolute orientation by unit quaternions), at the scale the
 * file gives. A file whose own folded faces stretch (a simulation's
 * output, a frame interpolated between two states) is held to that
 * stretch as well. `fold#k`: the kernel's Fold verb taking the flat sheet
 * there (`step`), which may stop short where the mechanism does (panels
 * meet, the creases lock: a crane is not rigidly foldable from flat);
 * when it gets there, it must be where `state#k` is.
 */
export async function foldStatesSteps(c: FoldCase): Promise<Record<string, StepOutcome>> {
    const { doc, read } = c;
    const out: Record<string, StepOutcome> = {};
    const q0 = kernelQuery(meshOf(read.model));
    const faceIds = q0.faceIds();
    const flat = new Map(q0.vertexIds().map((id) => [id, q0.position(id)!] as const));
    const stored = storedFoldSteps(q0, faceIds);
    const faces = Array.isArray(doc.faces_vertices) ? (doc.faces_vertices as number[][]) : [];
    for (let k = 0; k < read.foldStepCount; k++) {
        const want = frameCoords(doc, read.stepFrames[k]);
        const stretch = want ? fileStretch(read.vertexIds, flat, want, faces) : 0;
        const allowed = FOLD_STATE_REL + 2 * stretch;
        const judge = (miss: number) => (miss <= allowed ? 'ok' : miss <= allowed + NEAR ? 'near' : 'wrong') as StepOutcome['status'];
        const note = stretch > FOLD_STATE_REL ? `; the file's faces stretch ${stretch.toExponential(1)}` : '';
        let placed: Map<string, P3> | null = null;
        // A sheet in more than one piece is no one sheet to place (Fold refuses it the same way).
        if (!stored.ok) out[`state#${k + 1}`] = { status: stored.reason === 'steps-lost' ? 'wrong' : 'refused', detail: `the stored steps do not read back (${stored.reason})` };
        else {
            const pos = placeStep(stored.sheet, largestPanel(q0, stored.sheet), stored.steps[k]);
            if (!pos) out[`state#${k + 1}`] = { status: 'wrong', detail: 'the step is not a state the sheet can take' };
            else {
                placed = new Map(stored.sheet.vertexIds.map((id, i) => [id, [pos[i * 3], pos[i * 3 + 1], pos[i * 3 + 2]] as P3]));
                if (!want) out[`state#${k + 1}`] = { status: 'ok', detail: 'angles only' };
                else {
                    const miss = stateMiss(pairsOf(read.vertexIds, (id) => placed!.get(id), want)).rel;
                    out[`state#${k + 1}`] = { status: judge(miss), detail: `misses the file by ${miss.toExponential(1)} of the sheet${note}` };
                }
            }
        }
        const mesh = meshOf(read.model).clone() as HalfEdgeMesh;
        const r = await fold(meshVerbContext(mesh), { faceIds, step: k + 1 });
        const key = `fold#${k + 1}`;
        // A step that is the sheet as it lies (a folded form that lies flat) is there already.
        if (!r.ok && r.error?.code === 'nothing-to-fold') { out[key] = { status: 'ok', detail: 'there already' }; continue; }
        if (!r.ok) { out[key] = { status: 'refused', detail: `${r.error?.code}: ${r.error?.message ?? ''}`.slice(0, 200) }; continue; }
        if (r.value?.outcome !== 'reached') { out[key] = { status: 'refused', detail: `stopped short: ${r.value?.outcome}` }; continue; }
        const q = kernelQuery(mesh);
        const target = placed ? (id: string) => placed!.get(id) : null;
        if (!target) { out[key] = { status: 'ok', detail: 'reached' }; continue; }
        const at = (id: string) => { const p = q.position(id); return p ? [p[0], p[1], p[2]] as P3 : undefined; };
        const ids = read.vertexIds.filter((id): id is string => id !== null);
        const miss = stateMiss(ids.flatMap((id) => { const a = at(id), b = target(id); return a && b ? [[a, b] as [P3, P3]] : []; })).rel;
        out[key] = { status: miss <= FOLD_STATE_REL ? 'ok' : 'wrong', detail: `reached, ${miss.toExponential(1)} of the sheet from the step's state` };
    }
    return out;
}

/** The (sheet, file) pairs of the file's vertices that became mesh vertices. */
function pairsOf(ids: readonly (string | null)[], at: (id: string) => P3 | undefined, want: readonly P3[]): [P3, P3][] {
    const pairs: [P3, P3][] = [];
    ids.forEach((id, i) => {
        const p = id ? at(id) : undefined;
        if (p && want[i]) pairs.push([p, want[i]]);
    });
    return pairs;
}

/**
 * How much a recorded state's faces stretch from the flat sheet, over the
 * sheet's size: the largest change in the distance between two corners of
 * one face, the file's lengths first scaled to the sheet's by their ratio
 * summed over every face.
 */
function fileStretch(ids: readonly (string | null)[], flat: ReadonlyMap<string, readonly number[]>, want: readonly P3[], faces: readonly number[][]): number {
    const d = (p: readonly number[], q: readonly number[]) => Math.hypot(p[0] - q[0], p[1] - q[1], (p[2] ?? 0) - (q[2] ?? 0));
    const pairs: [number, number][] = [];
    for (const f of faces) for (let a = 0; a < f.length; a++) for (let b = a + 1; b < f.length; b++) {
        const ia = ids[f[a]], ib = ids[f[b]];
        if (ia && ib && flat.has(ia) && flat.has(ib) && want[f[a]] && want[f[b]]) pairs.push([f[a], f[b]]);
    }
    if (!pairs.length) return 0;
    let sumFlat = 0, sumWant = 0, size = 0;
    for (const [a, b] of pairs) {
        const lf = d(flat.get(ids[a]!)!, flat.get(ids[b]!)!);
        sumFlat += lf; sumWant += d(want[a], want[b]); size = Math.max(size, lf);
    }
    const s = sumFlat / (sumWant || 1);
    let worst = 0;
    for (const [a, b] of pairs) worst = Math.max(worst, Math.abs(s * d(want[a], want[b]) - d(flat.get(ids[a]!)!, flat.get(ids[b]!)!)));
    let lo = [Infinity, Infinity, Infinity], hi = [-Infinity, -Infinity, -Infinity];
    for (const p of flat.values()) { lo = lo.map((x, i) => Math.min(x, p[i])); hi = hi.map((x, i) => Math.max(x, p[i])); }
    return worst / (Math.hypot(hi[0] - lo[0], hi[1] - lo[1], hi[2] - lo[2]) || size || 1);
}

/**
 * The largest distance between the folded sheet's vertices and the file's,
 * over the sheet's size (twice the farthest vertex from the centroid),
 * after scaling the file's to the sheet's (the ratio of their root-mean-
 * square distances from the centroid) and the best rigid fit.
 */
export function stateMiss(pairs: readonly [P3, P3][]): { rel: number } {
    if (pairs.length < 3) return { rel: 0 };
    const centroid = (k: 0 | 1) => {
        const c: P3 = [0, 0, 0];
        for (const p of pairs) for (let a = 0; a < 3; a++) c[a] += p[k][a] / pairs.length;
        return c;
    };
    const ca = centroid(0), cb = centroid(1);
    const A = pairs.map(([p]) => [p[0] - ca[0], p[1] - ca[1], p[2] - ca[2]] as P3);
    let B = pairs.map(([, p]) => [p[0] - cb[0], p[1] - cb[1], p[2] - cb[2]] as P3);
    const spread = (X: P3[]) => Math.sqrt(X.reduce((s, p) => s + p[0] ** 2 + p[1] ** 2 + p[2] ** 2, 0));
    const scale = spread(A) / (spread(B) || 1);
    B = B.map((p) => [p[0] * scale, p[1] * scale, p[2] * scale]);
    const R = hornRotation(B, A);
    let worst = 0;
    for (let i = 0; i < A.length; i++) {
        const b = B[i];
        const rb: P3 = [0, 1, 2].map((r) => R[r][0] * b[0] + R[r][1] * b[1] + R[r][2] * b[2]) as P3;
        worst = Math.max(worst, Math.hypot(rb[0] - A[i][0], rb[1] - A[i][1], rb[2] - A[i][2]));
    }
    let size = 0;
    for (const p of A) size = Math.max(size, Math.hypot(p[0], p[1], p[2]));
    return { rel: worst / (2 * size || 1) };
}

/**
 * The rotation taking points X onto Y best, in the least-squares sense:
 * Horn's method, the unit quaternion that is the eigenvector of the
 * largest eigenvalue of his 4 × 4 matrix, found with the Jacobi eigenvalue
 * algorithm. No reflection: a mirrored state is a miss.
 */
function hornRotation(X: readonly P3[], Y: readonly P3[]): number[][] {
    const S = [[0, 0, 0], [0, 0, 0], [0, 0, 0]];
    for (let i = 0; i < X.length; i++) for (let a = 0; a < 3; a++) for (let b = 0; b < 3; b++) S[a][b] += X[i][a] * Y[i][b];
    const [[xx, xy, xz], [yx, yy, yz], [zx, zy, zz]] = S;
    const N = [
        [xx + yy + zz, yz - zy, zx - xz, xy - yx],
        [yz - zy, xx - yy - zz, xy + yx, zx + xz],
        [zx - xz, xy + yx, -xx + yy - zz, yz + zy],
        [xy - yx, zx + xz, yz + zy, -xx - yy + zz],
    ];
    const V = [[1, 0, 0, 0], [0, 1, 0, 0], [0, 0, 1, 0], [0, 0, 0, 1]];
    for (let sweep = 0; sweep < 64; sweep++) {
        let off = 0;
        for (let p = 0; p < 4; p++) for (let r = p + 1; r < 4; r++) off += N[p][r] ** 2;
        if (off < 1e-30) break;
        for (let p = 0; p < 4; p++) for (let r = p + 1; r < 4; r++) {
            if (Math.abs(N[p][r]) < 1e-300) continue;
            const theta = (N[r][r] - N[p][p]) / (2 * N[p][r]);
            const t = Math.sign(theta || 1) / (Math.abs(theta) + Math.sqrt(theta * theta + 1));
            const cs = 1 / Math.sqrt(t * t + 1), sn = t * cs;
            for (let k = 0; k < 4; k++) {
                const a = N[k][p], b = N[k][r];
                N[k][p] = cs * a - sn * b; N[k][r] = sn * a + cs * b;
            }
            for (let k = 0; k < 4; k++) {
                const a = N[p][k], b = N[r][k];
                N[p][k] = cs * a - sn * b; N[r][k] = sn * a + cs * b;
            }
            for (let k = 0; k < 4; k++) {
                const a = V[k][p], b = V[k][r];
                V[k][p] = cs * a - sn * b; V[k][r] = sn * a + cs * b;
            }
        }
    }
    let top = 0;
    for (let k = 1; k < 4; k++) if (N[k][k] > N[top][top]) top = k;
    const [w, x, y, z] = [V[0][top], V[1][top], V[2][top], V[3][top]];
    return [
        [w * w + x * x - y * y - z * z, 2 * (x * y - w * z), 2 * (x * z + w * y)],
        [2 * (x * y + w * z), w * w - x * x + y * y - z * z, 2 * (y * z - w * x)],
        [2 * (x * z - w * y), 2 * (y * z + w * x), w * w - x * x - y * y + z * z],
    ];
}

/**
 * The write step: the sheet written with `writeFold`, the file held to
 * the FOLD specification ({@link foldSpecProblems}), read back to the
 * same faces, creases and fold steps, and written again from what was
 * read back as the same file.
 */
export async function foldWriteStep(c: FoldCase): Promise<StepOutcome> {
    const { read } = c;
    const w = writeFold(meshOf(read.model), { units: 'mm' });
    if (!w.ok) return { status: 'refused', detail: w.error.message };
    const doc = JSON.parse(w.text) as Doc;
    const problems = foldSpecProblems(doc);
    if (problems.length) return { status: 'wrong', detail: `not to the specification: ${problems.slice(0, 3).join('; ')}` };
    const back = await readFold(w.text);
    if (!back.ok) return { status: 'wrong', detail: `does not read back: ${back.error.message}` };
    const count = (r: Read) => {
        const q = kernelQuery(meshOf(r.model));
        return `${q.faceIds().length} faces, ${r.foldStepCount} steps`;
    };
    if (count(back) !== count(read)) return { status: 'wrong', detail: `read back as ${count(back)}, not ${count(read)}` };
    // Written again from the file read back: the same file.
    const again = writeFold(meshOf(back.model), { units: 'mm' });
    if (!again.ok) return { status: 'wrong', detail: `read back, is not written again: ${again.error.message}` };
    if (again.text !== w.text) return { status: 'wrong', detail: 'read back and written again, is not the same file' };
    return { status: 'ok', detail: count(read) };
}

const ASSIGNMENTS = new Set(['B', 'M', 'V', 'F', 'U', 'C', 'J']);
const UNITS = new Set(['unit', 'in', 'pt', 'm', 'cm', 'mm', 'um', 'nm']);
const FRAME_CLASSES = new Set(['creasePattern', 'foldedForm', 'graph', 'linkage']);
const FRAME_ATTRIBUTES = new Set(['2D', '3D', 'abstract', 'manifold', 'nonManifold', 'orientable', 'nonOrientable', 'selfTouching',
    'nonSelfTouching', 'selfIntersecting', 'nonSelfIntersecting', 'cuts', 'noCuts', 'joins', 'noJoins', 'convexFaces', 'nonConvexFaces']);
const FILE_CLASSES = new Set(['singleModel', 'multiModel', 'animation', 'diagrams']);

/**
 * Where a FOLD document departs from the FOLD specification
 * (https://github.com/edemaine/fold/blob/main/doc/spec.md, 1.2): the
 * values each key may take, every index naming a vertex or an edge that
 * exists, each `edges_` array one entry an edge, fold angles in
 * [−180, 180] signed as their assignment (positive a valley), each face
 * counter-clockwise in a 2D crease pattern and each of its sides an edge,
 * a boundary edge on one face and any other on two, and each further frame
 * a frame of the same mesh. Empty when it is a FOLD file.
 */
export function foldSpecProblems(doc: Doc): string[] {
    const out: string[] = [];
    const say = (s: string) => { if (out.length < 20) out.push(s); };
    if (typeof doc.file_spec !== 'number' || doc.file_spec > 1.2) say(`file_spec ${String(doc.file_spec)}`);
    for (const c of (doc.file_classes as unknown[] | undefined) ?? []) if (!FILE_CLASSES.has(c as string)) say(`file class ${String(c)}`);
    const coords = doc.vertices_coords as unknown[] | undefined;
    const edges = doc.edges_vertices as unknown[] | undefined;
    const faces = doc.faces_vertices as unknown[] | undefined;
    if (!Array.isArray(coords)) { say('no vertices_coords'); return out; }
    const n = coords.length;
    const pts = coords.map(pointOf);
    if (pts.some((p) => !p)) say('vertices_coords not 2D or 3D points');
    const isIndex = (i: unknown, count: number) => Number.isInteger(i) && (i as number) >= 0 && (i as number) < count;
    const m = Array.isArray(edges) ? edges.length : 0;
    (edges ?? []).forEach((e, i) => {
        if (!Array.isArray(e) || e.length !== 2 || !isIndex(e[0], n) || !isIndex(e[1], n) || e[0] === e[1]) say(`edge ${i} is not two vertices`);
    });
    const frameCheck = (f: Record<string, unknown>, where: string, isKey: boolean) => {
        for (const c of (f.frame_classes as unknown[] | undefined) ?? []) if (!FRAME_CLASSES.has(c as string)) say(`${where} class ${String(c)}`);
        for (const a of (f.frame_attributes as unknown[] | undefined) ?? []) if (!FRAME_ATTRIBUTES.has(a as string)) say(`${where} attribute ${String(a)}`);
        if (f.frame_unit !== undefined && !UNITS.has(f.frame_unit as string)) say(`${where} unit ${String(f.frame_unit)}`);
        const c = f.vertices_coords;
        if (c !== undefined && (!Array.isArray(c) || c.length !== n || c.some((p) => !pointOf(p)))) say(`${where} vertices_coords not one point a vertex`);
        const attrs = (f.frame_attributes as string[] | undefined) ?? [];
        if (Array.isArray(c) && attrs.includes('2D') && c.some((p) => Array.isArray(p) && p.length === 3 && p[2] !== 0)) say(`${where} says 2D but has 3D points`);
        for (const key of Object.keys(f)) {
            if (key.startsWith('edges_') && key !== 'edges_vertices' && !key.includes(':') && Array.isArray(f[key]) && (f[key] as unknown[]).length !== m) say(`${where} ${key} is not one entry an edge`);
            if (key.startsWith('file_') && !isKey) say(`${where} has ${key}`);
        }
        const assignment = (f.edges_assignment ?? doc.edges_assignment) as unknown[] | undefined;
        const angles = f.edges_foldAngle as unknown[] | undefined;
        if (Array.isArray(f.edges_assignment)) f.edges_assignment.forEach((a, i) => { if (!ASSIGNMENTS.has(a as string)) say(`${where} edge ${i} assignment ${String(a)}`); });
        if (Array.isArray(angles)) angles.forEach((a, i) => {
            if (typeof a !== 'number' || !Number.isFinite(a) || a < -180 || a > 180) { say(`${where} edge ${i} fold angle ${String(a)}`); return; }
            const tag = assignment?.[i];
            if (isKey && ((tag === 'M' && a > 0) || (tag === 'V' && a < 0) || ((tag === 'B' || tag === 'F') && a !== 0))) say(`${where} edge ${i} angle ${a} against its assignment ${String(tag)}`);
        });
    };
    frameCheck(doc, 'key frame', true);
    // Faces: indices, sides that are edges, boundary on one face and others on two, counter-clockwise when flat.
    const sideUse = new Map<string, number>();
    const edgeKey = (a: number, b: number) => (a < b ? `${a},${b}` : `${b},${a}`);
    const edgeAt = new Map<string, number>();
    (edges as [number, number][] | undefined ?? []).forEach((e, i) => edgeAt.set(edgeKey(e[0], e[1]), i));
    const flat = pts.every((p) => !p || p[2] === 0);
    (faces ?? []).forEach((f, i) => {
        if (!Array.isArray(f) || f.length < 3 || f.some((v) => !isIndex(v, n))) { say(`face ${i} is not three or more vertices`); return; }
        let area = 0;
        f.forEach((v, k) => {
            const w = f[(k + 1) % f.length] as number;
            const key = edgeKey(v as number, w);
            sideUse.set(key, (sideUse.get(key) ?? 0) + 1);
            if (m && !edgeAt.has(key)) say(`face ${i} side ${v}-${w} is not an edge`);
            const p = pts[v as number], q = pts[w];
            if (p && q) area += p[0] * q[1] - q[0] * p[1];
        });
        const cp = Array.isArray(doc.frame_classes) && doc.frame_classes.includes('creasePattern');
        if (flat && cp && area <= 0) say(`face ${i} is not counter-clockwise`);
    });
    if (Array.isArray(faces) && faces.length && Array.isArray(doc.edges_assignment)) {
        (edges as [number, number][]).forEach((e, i) => {
            const uses = sideUse.get(edgeKey(e[0], e[1])) ?? 0;
            const tag = (doc.edges_assignment as unknown[])[i];
            if (tag === 'B' ? uses !== 1 : uses !== 2) say(`edge ${i} (${String(tag)}) is a side of ${uses} faces`);
        });
    }
    (doc.file_frames ?? []).forEach((f, k) => {
        const where = `frame ${k + 1}`;
        if (f.frame_parent !== undefined && !(Number.isInteger(f.frame_parent) && (f.frame_parent as number) >= 0 && (f.frame_parent as number) <= k)) say(`${where} parent ${String(f.frame_parent)}`);
        if (f.frame_inherit !== undefined && typeof f.frame_inherit !== 'boolean') say(`${where} frame_inherit is not a Boolean`);
        frameCheck(f, where, false);
    });
    return out;
}
