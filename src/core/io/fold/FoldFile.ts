/**
 * ADR-123 phase 4 — the FOLD format (`.fold`, Demaine, Ku and Lang,
 * https://github.com/edemaine/fold): the JSON file that origami software
 * exchanges crease patterns and folded states in. Plain data both ways,
 * no kernel: {@link foldToImportIR} turns a file into the import IR (the
 * builder makes the faces and sets the marks), and {@link sheetToFold}
 * writes a sheet as the solver reads it.
 *
 * The conventions, and where the kernel's differ:
 * - `edges_assignment`: `M` mountain, `V` valley, `F` flat (unfolded),
 *   `U` unassigned, `B` boundary, `C` cut, `J` join. Only `M` and `V` are
 *   marks here; an unmarked crease is still a crease.
 * - `edges_foldAngle`, degrees in [−180, 180]: **positive is a valley**.
 *   the kernel's solver signs the other way (`MOUNTAIN_SIGN`); a mark keeps
 *   only the magnitude (`CreaseMark.angle`), the kind carrying the sign.
 * - `faces_vertices` run counter-clockwise seen from the front, as a
 *   face's loop does about its normal here.
 * - `frame_unit` names the length unit; `unit` means none.
 *
 * The file's top-level frame is the sheet. A further frame off it that
 * states its fold angles is a step of the sheet's fold sequence
 * (`ImportDefinition.foldSteps`); other frames are
 * counted, not read. A file of edges alone (no
 * `faces_vertices`) has its faces traced from the edges, which must be
 * flat (2D) and must not cross.
 *
 * @module
 */
import type { FoldCrease, FoldRingEntry, FoldSheet } from '../../folding/FoldSheet';
import { MOUNTAIN_SIGN } from '../../folding/FoldSheet';
import { RigidFoldSolver } from '../../folding/RigidFoldSolver';
import { placeStep, type FoldStep } from '../../folding/FoldSequence';
import { FOLD_FILE_ANGLE_DEGREES, FOLD_FILE_LENGTH_REL, FOLD_FLAT_ANGLE, FOLD_STEP_ANGLE } from '../../math/tolerances/folding';
import { RESOLUTION_REL } from '../../math/tolerances/basis';
import { hypot2, hypot3 } from '../../math/hypot';
import { FOLD_FILE_PLACE_REL } from '../../math/tolerances/folding';
import { anglesFromCoords, developFaces, isFoldedFrame, keepsFaceShapes, resolveFrame, sameMesh, splitCrossings } from './foldStates';
import type { AdapterLedgerEntry } from '../generated-import/ledger';
import type { ImportCrease, ImportFace, ImportFoldStep, ImportIR, ImportLengthUnit, Vec3 } from '../generated-import/ImportIR';
import type { LengthUnit } from '../../kernelShapes';
import type { Writable } from '../../math/Writable';

/**
 * The FOLD fields this reader and writer know: the file and frame
 * metadata, and the vertex, edge and face arrays of one frame.
 * @internal
 */
export interface FoldFrame {
    frame_title?: string;
    frame_classes?: string[];
    frame_unit?: string;
    frame_parent?: number;
    frame_inherit?: boolean;
    vertices_coords?: number[][];
    edges_vertices?: [number, number][];
    edges_assignment?: string[];
    edges_foldAngle?: (number | null)[];
    faces_vertices?: number[][];
    [key: string]: unknown;
}

/** @internal */
export interface FoldDocument extends FoldFrame {
    file_spec?: number;
    file_creator?: string;
    file_title?: string;
    file_classes?: string[];
    file_frames?: FoldFrame[];
}

/**
 * The length units a sheet can be written in (FOLD has no foot: feet are
 * written as inches); meters when none is given.
 * @internal
 */
export type FoldUnits = LengthUnit;

/**
 * The spec version written.
 * @internal
 */
export const FOLD_SPEC = 1.1;

/**
 * The size a unitless pattern is given: its longer side, in millimeters.
 * Unitless files are common (a unit square, or the pixels of an editor),
 * and a sheet of paper is about this size.
 * @internal
 */
export const FOLD_UNITLESS_SIDE_MM = 200;

/**
 * What the reader says when a file cannot be read.
 * @internal
 */
export class FoldReadError extends Error {
    constructor(message: string) {
        super(message);
        this.name = 'FoldReadError';
    }
}

/** FOLD units the IR names directly, and the others as a factor onto one it does. */
const UNIT: Readonly<Record<string, { unit: ImportLengthUnit; factor: number }>> = {
    m: { unit: 'm', factor: 1 },
    cm: { unit: 'cm', factor: 1 },
    mm: { unit: 'mm', factor: 1 },
    um: { unit: 'mm', factor: 0.001 },
    nm: { unit: 'mm', factor: 0.000001 },
    in: { unit: 'in', factor: 1 },
    pt: { unit: 'in', factor: 1 / 72 },
};

const isPoint = (p: unknown): p is number[] =>
    Array.isArray(p) && (p.length === 2 || p.length === 3) && p.every((x) => typeof x === 'number' && Number.isFinite(x));

const isIndexList = (l: unknown, count: number, min: number): l is number[] =>
    Array.isArray(l) && l.length >= min && l.every((i) => Number.isInteger(i) && i >= 0 && i < count);

/**
 * Read a FOLD file's text into the import IR: one definition, its faces,
 * and its mountain and valley creases. Throws {@link FoldReadError} with a
 * sentence for the person when the file is not one this can read.
 * @internal
 */
export function foldToImportIR(text: string, name = 'FOLD sheet'): ImportIR {
    return readFoldFile(text, name).ir;
}

/**
 * {@link foldToImportIR}, with where each of the file's vertices lies in the
 * IR's units (`points[i]`, the file's vertex `i` on the sheet as it is
 * built, laid flat when the file's key frame is folded; `inside[i]` a
 * point inside one of its faces, which tells apart two vertices at one
 * point), and which frame
 * each step of the fold sequence came from (`stepFrames`, 0 the key frame).
 * @internal
 */
export function readFoldFile(text: string, name = 'FOLD sheet'): { ir: ImportIR; points: Vec3[]; inside: (Vec3 | null)[]; stepFrames: number[] } {
    let doc: FoldDocument;
    try {
        doc = JSON.parse(text) as FoldDocument;
    } catch {
        throw new FoldReadError('The file is not JSON, so it is not a FOLD file.');
    }
    if (!doc || typeof doc !== 'object' || Array.isArray(doc)) throw new FoldReadError('The file is not a FOLD object.');
    const keyCoords = doc.vertices_coords;
    if (!Array.isArray(keyCoords) || keyCoords.length === 0) throw new FoldReadError('The file has no vertices_coords, so there is nothing to build.');
    if (!keyCoords.every(isPoint)) throw new FoldReadError('Some vertices_coords are not 2D or 3D points.');
    const n = keyCoords.length;
    const fileEdges = doc.edges_vertices ?? [];
    if (!Array.isArray(fileEdges) || !fileEdges.every((e) => isIndexList(e, n, 2) && e.length === 2 && e[0] !== e[1])) {
        throw new FoldReadError('Some edges_vertices do not name two different vertices of the file.');
    }
    const fileAssignment = Array.isArray(doc.edges_assignment) ? doc.edges_assignment : [];
    const fileFoldAngle = Array.isArray(doc.edges_foldAngle) ? doc.edges_foldAngle : [];
    const fileFaces = doc.faces_vertices;
    if (fileFaces !== undefined && (!Array.isArray(fileFaces) || !fileFaces.every((f) => isIndexList(f, n, 3)))) {
        throw new FoldReadError('Some faces_vertices do not list three or more vertices of the file.');
    }
    const frameCount = Array.isArray(doc.file_frames) ? doc.file_frames.length : 0;
    const ledger: Writable<AdapterLedgerEntry>[] = [];

    // The sheet's coordinates: the key frame's, or, when the key frame is a
    // folded state, the crease pattern a frame gives or the key frame's
    // faces developed into the plane. The folded key frame is then a step.
    let coords: readonly number[][] = keyCoords;
    let keyFolded = false;
    if (fileFaces && isFoldedFrame(doc, fileFaces)) {
        let source = '';
        let pattern: number[][] | null = null;
        for (let k = 1; k <= frameCount && !pattern; k++) {
            const { frame, own } = resolveFrame(doc, k);
            const c = frame.vertices_coords;
            if (!own.has('vertices_coords') || !Array.isArray(frame.frame_classes) || !frame.frame_classes.includes('creasePattern')) continue;
            if (!sameMesh(frame, fileEdges, fileFaces) || !Array.isArray(c) || c.length !== n || !c.every(isPoint) || c.some((p) => (p[2] ?? 0) !== 0)) continue;
            pattern = c;
            source = `the crease pattern its frame ${k} gives`;
        }
        if (!pattern) {
            pattern = developFaces(keyCoords, fileFaces);
            source = 'its faces developed into the plane';
        }
        if (pattern) {
            coords = pattern;
            keyFolded = true;
            ledger.push({ effect: 'changed', subject: 'folded state', reversible: 'exact',
                detail: `The file's key frame is a folded state: the sheet comes in laid flat, from ${source}, and the folded state is the first step of its fold sequence.` });
        } else {
            ledger.push({ effect: 'assumed', subject: 'folded state', reversible: 'from-source',
                detail: 'The file\'s key frame is a folded state whose faces do not develop into one flat sheet (they are cut apart, or lie in more than one piece), so it comes in as it is folded.' });
        }
    }

    // Units: stated, or the sheet given a paper's size and the assumption said.
    const stated = typeof doc.frame_unit === 'string' ? UNIT[doc.frame_unit] : undefined;
    let unit: ImportLengthUnit = stated?.unit ?? 'mm';
    let factor = stated?.factor ?? 1;
    let basis = stated ? `frame_unit "${doc.frame_unit}"` : '';
    if (!stated) {
        const lo = [Infinity, Infinity, Infinity], hi = [-Infinity, -Infinity, -Infinity];
        for (const p of coords) for (let a = 0; a < 3; a++) {
            const x = p[a] ?? 0;
            lo[a] = Math.min(lo[a], x); hi[a] = Math.max(hi[a], x);
        }
        const side = Math.max(hi[0] - lo[0], hi[1] - lo[1], hi[2] - lo[2]);
        factor = side > 0 ? FOLD_UNITLESS_SIDE_MM / side : 1;
        unit = 'mm';
        basis = 'no length unit in the file';
        ledger.push({
            effect: 'assumed', subject: 'units', reversible: 'exact',
            detail: `The file gives no length unit${doc.frame_unit === 'unit' ? ' ("unit")' : ''}, so the sheet was scaled to ${FOLD_UNITLESS_SIDE_MM} mm across its longer side.`,
        });
    }
    // Faces: as the file lists them, or traced from a flat file's edges,
    // split first where they cross.
    let edges: readonly (readonly [number, number])[] = fileEdges;
    let fromEdge: (i: number) => number = (i) => i;
    let faces: number[][];
    if (fileFaces !== undefined) {
        faces = fileFaces;
    } else {
        if (coords.some((p) => p.length === 3 && p[2] !== 0)) {
            throw new FoldReadError('The file has no faces_vertices, and its points are not flat, so its faces cannot be traced from its edges.');
        }
        const size = Math.max(...coords.map((p) => Math.abs(p[0])), ...coords.map((p) => Math.abs(p[1])), Number.MIN_VALUE);
        const split = splitCrossings(coords, fileEdges, FOLD_FILE_PLACE_REL * size);
        if (split.edges.length !== fileEdges.length) {
            ledger.push({ effect: 'changed', subject: 'edges', count: fileEdges.length, reversible: 'exact',
                detail: `Crossed one another or ended on one another; they were split where they meet, into ${split.edges.length} edges.` });
            coords = split.coords;
            edges = split.edges;
            fromEdge = (i) => split.from[i];
        }
        const traced = traceFaces(coords, edges);
        faces = traced.faces;
        if (traced.dangling) {
            ledger.push({ effect: 'lost', subject: 'edges', count: traced.dangling, reversible: 'from-source',
                detail: 'Ended inside a face rather than at another edge, so they divide nothing and were left out.' });
        }
        if (faces.length === 0) throw new FoldReadError('No faces could be traced from the file\'s edges.');
        ledger.push({ effect: 'gained', subject: 'faces', count: faces.length, reversible: 'exact',
            detail: 'The file lists edges only; its faces were traced from them.' });
    }
    const point = (i: number): Vec3 => [coords[i][0] * factor, coords[i][1] * factor, (coords[i][2] ?? 0) * factor];
    const tagOf = (i: number) => (typeof fileAssignment[fromEdge(i)] === 'string' ? (fileAssignment[fromEdge(i)] as string).toUpperCase() : 'U');
    // A loop that runs out along an edge and straight back (a slit, or a
    // crease ending inside the face) bounds nothing there: the edge is
    // taken out of the loop.
    const spikes = new Set<string>();
    faces = faces.map((f) => stripSpikes(f, spikes));
    if (spikes.size) {
        ledger.push({ effect: 'lost', subject: 'edges', count: spikes.size, reversible: 'from-source',
            detail: 'End inside a face rather than at another edge (its loop runs out along them and back), so they divide nothing and were left out.' });
    }
    // The sheet is cut along its cut edges: the faces either side of one
    // take their own copies of its vertices (`cutApart`). Faces from the
    // file keep its vertices apart where it numbers them apart, so a cut
    // made by doubling vertices stays cut; traced faces with no cut are
    // joined by position, within the builder's band.
    const cut = cutApart(faces, edges, edges.map((_, i) => tagOf(i)), coords.length, fileFaces !== undefined ? null : coords);
    const vertexOf = (id: number) => (id < coords.length ? id : cut.copies[id - coords.length]);
    const at = (id: number) => point(vertexOf(id));
    const byId = fileFaces !== undefined || cut.copies.length > 0;
    // A face with a hole comes as one loop bridged out to the hole and back
    // (`keyhole`); split it into its outline and holes.
    const importFaces: ImportFace[] = cut.faces.map((f) => {
        const { outer, holes } = unbridge(f);
        const ids = byId ? { ids: [...outer, ...holes.flat()] } : {};
        return holes.length ? { outer: outer.map(at), holes: holes.map((h) => h.map(at)), ...ids } : { outer: outer.map(at), ...ids };
    });

    // Creases: M and V marks, and any other edge the file folds.
    const creases: ImportCrease[] = [];
    let cuts = 0;
    edges.forEach(([a, b], i) => {
        const tag = tagOf(i);
        if (tag === 'C') { cuts++; return; }
        if (spikes.has(pairKey(a, b))) return;
        const raw = fileFoldAngle[fromEdge(i)];
        const angle = typeof raw === 'number' && Number.isFinite(raw) ? raw : null;
        let kind: ImportCrease['kind'] | null = tag === 'M' ? 'mountain' : tag === 'V' ? 'valley' : null;
        if (!kind && (tag === 'U' || tag === 'F') && angle !== null && Math.abs(angle) > 0) kind = angle > 0 ? 'valley' : 'mountain';
        if (!kind) return;
        const magnitude = angle === null ? null : Math.min(180, Math.abs(angle));
        const crease: ImportCrease = { ends: [point(a), point(b)], kind };
        if (magnitude !== null && magnitude > 0 && magnitude < 180) crease.angle = magnitude;
        creases.push(crease);
    });
    if (cuts) {
        ledger.push({ effect: 'kept', subject: 'cuts', count: cuts, reversible: 'from-source',
            detail: 'The file cuts the sheet along these edges, and the sheet comes in cut there.' });
    }

    // The fold sequence: the key frame when it is folded, then each further
    // frame with the sheet's mesh (inherited or the same) that gives its
    // fold angles, or its folded coordinates to read them off. A frame of
    // the crease pattern is not a step.
    const foldSteps: ImportFoldStep[] = [];
    const stepFrames: number[] = [];
    let unsigned = 0;
    const stepOf = (frameIndex: number, title: unknown, { angles, fromCoords }: FrameAngles) => {
        // A frame whose coordinates lie flat restates the crease pattern: no step.
        if (fromCoords && angles.every((a) => a === null || a === 0)) return false;
        const step: ImportFoldStep = { creases: [] };
        if (typeof title === 'string' && title.trim()) step.title = title.trim();
        edges.forEach(([a, b], i) => {
            const tag = tagOf(i);
            const raw = angles[fromEdge(i)];
            if (tag === 'B' || tag === 'C' || typeof raw !== 'number' || !Number.isFinite(raw)) return;
            step.creases.push({ ends: [point(a), point(b)], degrees: -MOUNTAIN_SIGN * Math.max(-180, Math.min(180, raw)) });
        });
        if (!step.creases.length) return false;
        foldSteps.push(step);
        stepFrames.push(frameIndex);
        return true;
    };
    /**
     * A frame's angles: read off its own coordinates when it gives them
     * (they are the state; a frame's angles may be a target, as Origami
     * Simulator writes), else its own angles. Not after a split, whose
     * vertices are not the file's. `undefined` when a crease folded shut
     * has no sign, `'stretched'` when the coordinates change a face's
     * shape (not a folded state of the sheet).
     */
    type FrameAngles = { angles: readonly unknown[]; fromCoords: boolean };
    const anglesOf = (frame: FoldFrame, own: Set<string>): FrameAngles | null | undefined | 'stretched' => {
        const c = frame.vertices_coords;
        if (own.has('vertices_coords') && Array.isArray(c) && c.length === n && c.every(isPoint) && edges === fileEdges) {
            if (!keepsFaceShapes(coords, c, faces)) return 'stretched';
            const read = anglesFromCoords(c, faces, fileEdges, fileAssignment);
            if (!read) return read;
            // Angles the frame states that its coordinates bear out (to a
            // step's closure) are taken as stated: exact, where those read
            // off the coordinates carry their rounding.
            const stated = own.has('edges_foldAngle') && Array.isArray(frame.edges_foldAngle) && frame.edges_foldAngle.length === fileEdges.length ? frame.edges_foldAngle : null;
            const agree = stated && read.every((a, i) => {
                const s = stated[i];
                if (a === null) return true;
                return typeof s === 'number' && Number.isFinite(s) && Math.abs(s - a) <= (FOLD_STEP_ANGLE * 180) / Math.PI;
            });
            return agree ? { angles: read.map((a, i) => (a === null ? a : stated![i])), fromCoords: true } : { angles: read, fromCoords: true };
        }
        if (own.has('edges_foldAngle') && Array.isArray(frame.edges_foldAngle) && frame.edges_foldAngle.length === fileEdges.length) return { angles: frame.edges_foldAngle, fromCoords: false };
        return null;
    };
    let stretched = 0;
    if (keyFolded) {
        const angles = anglesOf(doc, new Set(Object.keys(doc)));
        if (angles === undefined) unsigned++;
        else if (angles === 'stretched') stretched++;
        else if (angles && !stepOf(0, doc.frame_title ?? 'Folded', angles)) {
            // Marked folded, but its faces lie flat: it is the crease pattern.
            const said = ledger.find((l) => l.subject === 'folded state');
            if (said) said.detail = 'The file\'s key frame is marked as a folded form, but its faces lie flat: it is read as the crease pattern, laid in the plane.';
        }
    }
    let read = 0;
    for (let k = 1; k <= frameCount; k++) {
        const { frame, own } = resolveFrame(doc, k);
        if (!frame || typeof frame !== 'object' || (Array.isArray(frame.frame_classes) && frame.frame_classes.includes('creasePattern'))) continue;
        if (!sameMesh(frame, fileEdges, fileFaces)) continue;
        const angles = anglesOf(frame, own);
        if (angles === undefined) { unsigned++; continue; }
        if (angles === 'stretched') { stretched++; continue; }
        if (!angles) continue;
        if (stepOf(k, frame.frame_title, angles)) read++;
    }
    if (unsigned) {
        ledger.push({ effect: 'lost', subject: 'fold steps', count: unsigned, reversible: 'from-source',
            detail: 'Fold a crease shut that the file marks neither mountain nor valley, so which way it folds is not known.' });
    }
    if (stretched) {
        ledger.push({ effect: 'lost', subject: 'fold steps', count: stretched, reversible: 'from-source',
            detail: 'Change the shape of the sheet\'s faces (a frame drawn between two states, or another sheet), so they are not folded states of it.' });
    }
    const notLoaded: ImportIR['notLoaded'] = [];
    if (frameCount > read) notLoaded.push({ what: 'further frames (folded states and steps)', count: frameCount - read });
    if (foldSteps.length) {
        ledger.push({ effect: 'kept', subject: 'fold steps', count: foldSteps.length, reversible: 'exact',
            detail: 'The file folds the sheet through these states; each is a step Fold can take the sheet to.' });
    }
    const orders = (Array.isArray(doc.faceOrders) ? doc.faceOrders.length : 0) + (Array.isArray(doc.edgeOrders) ? doc.edgeOrders.length : 0);
    if (orders) notLoaded.push({ what: 'layer orders', count: orders });

    const title = typeof doc.frame_title === 'string' && doc.frame_title.trim()
        ? doc.frame_title.trim()
        : typeof doc.file_title === 'string' && doc.file_title.trim() ? doc.file_title.trim() : name;
    const ir: ImportIR = {
        irVersion: 1,
        units: { unit, basis },
        format: `FOLD ${typeof doc.file_spec === 'number' ? doc.file_spec : ''}`.trim(),
        definitions: [{ id: 'fold', name: title, faces: importFaces, ...(creases.length ? { creases } : {}), ...(foldSteps.length ? { foldSteps } : {}) }],
        instances: [],
        notLoaded,
        ledger,
    };
    // A point inside a face at each of the file's vertices, to tell apart two at one point (a cut).
    const inside: (Vec3 | null)[] = keyCoords.map(() => null);
    for (const f of cut.faces) {
        const corners = f.map(at);
        const mid: Vec3 = [0, 1, 2].map((a) => corners.reduce((t, c) => t + c[a], 0) / corners.length) as Vec3;
        for (const id of f) if (id < n && !inside[id]) inside[id] = mid;
    }
    return { ir, points: keyCoords.map((_, i) => point(i)), inside, stepFrames };
}

/**
 * The faces a flat graph of edges bounds, each counter-clockwise: every
 * edge walked both ways, turning at each vertex to the edge just before
 * the one it came in by (clockwise of it), keeping the loops that wind
 * counter-clockwise (the outside winds the other way). Edges ending at a
 * vertex of no other edge are taken off first, and counted.
 */
function traceFaces(coords: readonly number[][], edges: readonly (readonly [number, number])[]): { faces: number[][]; dangling: number } {
    const n = coords.length;
    const around: Set<number>[] = Array.from({ length: n }, () => new Set());
    for (const [a, b] of edges) { around[a].add(b); around[b].add(a); }
    let dangling = 0;
    const stack = around.flatMap((s, v) => (s.size === 1 ? [v] : []));
    while (stack.length) {
        const v = stack.pop()!;
        if (around[v].size !== 1) continue;
        const [w] = around[v];
        around[v].delete(w);
        around[w].delete(v);
        dangling++;
        if (around[w].size === 1) stack.push(w);
    }
    const sorted = around.map((s, v) => [...s].sort((p, q) =>
        Math.atan2(coords[p][1] - coords[v][1], coords[p][0] - coords[v][0])
        - Math.atan2(coords[q][1] - coords[v][1], coords[q][0] - coords[v][0])));
    const seen = new Set<string>();
    const faces: number[][] = [];
    for (let u = 0; u < n; u++) {
        for (const v0 of sorted[u]) {
            if (seen.has(`${u},${v0}`)) continue;
            const loop: number[] = [];
            let a = u, b = v0;
            for (let guard = 0; guard <= edges.length * 2 && !seen.has(`${a},${b}`); guard++) {
                seen.add(`${a},${b}`);
                loop.push(a);
                const ring = sorted[b];
                const i = ring.indexOf(a);
                const c = ring[(i - 1 + ring.length) % ring.length];
                a = b;
                b = c;
            }
            let area = 0;
            for (let k = 0; k < loop.length; k++) {
                const p = coords[loop[k]], q = coords[loop[(k + 1) % loop.length]];
                area += p[0] * q[1] - q[0] * p[1];
            }
            if (area > 0 && loop.length >= 3) faces.push(loop);
        }
    }
    return { faces, dangling };
}

/** FOLD's unit names for a document unit, and meters per that unit. */
function foldUnitFor(units: FoldUnits | null | undefined): { name: string; perMeter: number } {
    switch (units) {
        case 'mm': return { name: 'mm', perMeter: 1000 };
        case 'cm': return { name: 'cm', perMeter: 100 };
        case 'in': return { name: 'in', perMeter: 1 / 0.0254 };
        // FOLD has no foot: a foot document writes inches.
        case 'ft': return { name: 'in', perMeter: 1 / 0.0254 };
        default: return { name: 'm', perMeter: 1 };
    }
}

/**
 * A sheet as a FOLD document: the crease pattern laid flat in the top-
 * level frame (2D, counter-clockwise faces, each marked crease at the
 * angle its mark asks for), and, when the sheet is folded, the folded
 * state as a second frame (3D, every crease at the angle it is folded
 * to). `ground` is the panel a folded sheet is unfolded onto; `units` the
 * document's unit, which the lengths are written in.
 *
 * Given `steps` (a fold sequence, `FoldSequence`),
 * each is written as a further frame instead, in order, its vertices
 * where its crease angles put them (`placeStep`). Throws when a step is
 * not a state the sheet can take.
 *
 * The document depends on the sheet alone, not on the order the mesh
 * keeps its faces and vertices in, so a sheet read from a written file is
 * written the same again:
 * - the pattern lies in the plane's own axes (the world's x and y for a
 *   sheet on the ground, else x, or y, laid onto its plane), its corner
 *   at the origin, every length written to one step
 *   ({@link FOLD_FILE_LENGTH_REL} of the size) and every angle to
 *   {@link FOLD_FILE_ANGLE_DEGREES};
 * - vertices are numbered by where they lie in the pattern, edges by their
 *   vertices, faces by their first vertex, each face starting at its
 *   lowest;
 * - each folded frame keeps one panel where it lies in the pattern: the
 *   largest, the nearest the origin of equal ones.
 * @internal
 */
export function sheetToFold(
    sheet: FoldSheet,
    options: { ground: number; units?: FoldUnits | null; title?: string; creator?: string; steps?: readonly FoldStep[] },
): FoldDocument {
    const { name, perMeter } = foldUnitFor(options.units);
    const degreesOf = (radians: number) => roundAngle(-MOUNTAIN_SIGN * (radians * 180) / Math.PI);
    const nv = sheet.vertexIds.length;

    // Every edge once: the creases, then each panel's boundary sides.
    // `crease` is the crease's index, −1 on the boundary.
    type Edge = { a: number; b: number; assignment: string; target: number; now: number; crease: number };
    const raw: Edge[] = [];
    const creaseAt = new Map<string, number>();
    let folded = false;
    sheet.creases.forEach((c, i) => {
        creaseAt.set(pairKey(c.start, c.end), i);
        const flat = Math.abs(c.angle0) < FOLD_FLAT_ANGLE;
        if (!flat) folded = true;
        const now = flat ? 0 : degreesOf(c.angle0);
        if (c.mark) {
            const degrees = c.mark.angle ?? 180;
            raw.push({ a: c.start, b: c.end, assignment: c.mark.kind === 'mountain' ? 'M' : 'V', target: roundAngle(c.mark.kind === 'valley' ? degrees : -degrees), now, crease: i });
        } else {
            raw.push({ a: c.start, b: c.end, assignment: flat ? 'F' : MOUNTAIN_SIGN * c.angle0 > 0 ? 'M' : 'V', target: now, now, crease: i });
        }
    });
    const boundary = new Set<string>();
    const loops = sheet.panelVertices.flatMap((outline, p) => [outline, ...(sheet.panelHoles?.[p] ?? [])]);
    for (const loop of loops) {
        loop.forEach((v, k) => {
            const w = loop[(k + 1) % loop.length];
            const key = pairKey(v, w);
            if (creaseAt.has(key) || boundary.has(key)) return;
            boundary.add(key);
            raw.push({ a: v, b: w, assignment: 'B', target: 0, now: 0, crease: -1 });
        });
    }

    // The pattern: the sheet unfolded onto its ground panel's plane, in
    // that plane's own axes, its corner at the origin, in the file's unit.
    let flatPositions: Float64Array = sheet.positions;
    if (folded) {
        const solver = new RigidFoldSolver(sheet, { ground: options.ground });
        solver.unfold();
        flatPositions = solver.positions();
    }
    const [u, v] = planeAxes(sheet, options.ground);
    const unrounded: number[][] = [];
    for (let i = 0; i < nv; i++) {
        const x = flatPositions[i * 3], y = flatPositions[i * 3 + 1], z = flatPositions[i * 3 + 2];
        unrounded.push([(x * u[0] + y * u[1] + z * u[2]) * perMeter, (x * v[0] + y * v[1] + z * v[2]) * perMeter]);
    }
    const minX = Math.min(...unrounded.map((p) => p[0]));
    const minY = Math.min(...unrounded.map((p) => p[1]));
    const size = Math.max(...unrounded.map((p) => p[0] - minX), ...unrounded.map((p) => p[1] - minY));
    const roundLength = lengthRounder(size);
    const pattern = unrounded.map(([x, y]) => [roundLength(x - minX), roundLength(y - minY)]);

    // The panel each folded frame keeps where it lies in the pattern, and
    // the creases in the pattern's order: the solver carries each panel
    // from the ground through a tree of creases taken in their order, and
    // a step that closes only to its tolerance lands a little differently
    // along another tree.
    const ground = patternGround(sheet, pattern);
    // Folded from the pattern as written, not from the sheet, its panels
    // and creases in the pattern's order: a sheet read back from the file
    // is the pattern to the last digit, and is folded by the same
    // arithmetic.
    const { sheet: ordered, panelOrder, creaseOrder } = inPatternOrder(sheet, pattern);
    const solverSheet = patternSheet(ordered, pattern, perMeter);
    const solverGround = panelOrder.indexOf(ground);
    const placed = (positions: Float64Array): number[][] => {
        const out: number[][] = [];
        for (let i = 0; i < nv; i++) out.push([0, 1, 2].map((a) => roundLength(positions[i * 3 + a])));
        return out;
    };
    type Frame = { title: string; coords: number[][]; angles: (e: Edge) => number };
    const frames: Frame[] = [];
    /** The sheet posed at `angles` (radians, a crease's each), at its angles as written. */
    const pose = (angles: ArrayLike<number>) => placeStep(solverSheet, solverGround, { angles: Float64Array.from(creaseOrder, (i) => (-MOUNTAIN_SIGN * degreesOf(angles[i]) * Math.PI) / 180) });
    if (options.steps?.length) {
        options.steps.forEach((step, k) => {
            const positions = pose(step.angles);
            if (!positions) throw new Error(`Step ${k + 1} of the fold sequence is not a state the sheet can take.`);
            frames.push({ title: step.title ?? `Step ${k + 1}`, coords: placed(positions), angles: (e) => (e.crease < 0 ? 0 : degreesOf(step.angles[e.crease])) });
        });
    } else if (folded) {
        // Posed again at its angles as written, so that the frame is the
        // one the file's angles give, as it will be when read back.
        const positions = pose(sheet.creases.map((c) => (Math.abs(c.angle0) < FOLD_FLAT_ANGLE ? 0 : c.angle0))) ?? sheet.positions;
        // Titled as a step: read back, it is the sheet's one step (a mesh
        // keeps no step titles).
        frames.push({ title: 'Step 1', coords: placed(positions), angles: (e) => e.now });
    }

    // Numbering: vertices by where they lie in the pattern, then in each
    // frame, then by the faces round them (the two sides of a cut).
    const faceMid = sheet.panelVertices.map((f) => [0, 1].map((a) => f.reduce((t, i) => t + pattern[i][a], 0) / f.length));
    const nearFace: number[][] = Array.from({ length: nv }, () => [Infinity, Infinity]);
    sheet.panelVertices.forEach((f, p) => {
        for (const i of [...f, ...(sheet.panelHoles?.[p] ?? []).flat()]) if (compareRows(faceMid[p], nearFace[i]) < 0) nearFace[i] = faceMid[p];
    });
    const keyOf = (i: number) => [...pattern[i], ...frames.flatMap((f) => f.coords[i]), ...nearFace[i]];
    const order = Array.from({ length: nv }, (_, i) => i).sort((i, j) => compareRows(keyOf(i), keyOf(j)) || i - j);
    const renumber = new Int32Array(nv);
    order.forEach((old, k) => { renumber[old] = k; });
    const edges = raw.map((e) => {
        const [a, b] = [renumber[e.a], renumber[e.b]];
        return { ...e, a: Math.min(a, b), b: Math.max(a, b) };
    }).sort((p, q) => p.a - q.a || p.b - q.b);
    const lowestFirst = (loop: readonly number[]) => {
        const l = loop.map((i) => renumber[i]);
        const at = l.indexOf(Math.min(...l));
        return [...l.slice(at), ...l.slice(0, at)];
    };
    const flat = order.map((old) => pattern[old]);
    const faces = sheet.panelVertices.map((f, p) => keyhole(
        lowestFirst(f),
        (sheet.panelHoles?.[p] ?? []).map(lowestFirst).sort((h, g) => h[0] - g[0]),
        flat,
    )).sort(compareRows);

    const doc: FoldDocument = {
        file_spec: FOLD_SPEC,
        file_creator: options.creator ?? 'Commonplace kernel',
        ...(options.title ? { file_title: options.title } : {}),
        file_classes: ['singleModel'],
        frame_title: 'Crease pattern',
        frame_classes: ['creasePattern'],
        frame_attributes: ['2D', 'manifold', 'nonSelfTouching'],
        frame_unit: name,
        vertices_coords: flat,
        edges_vertices: edges.map((e): [number, number] => [e.a, e.b]),
        edges_assignment: edges.map((e) => e.assignment),
        edges_foldAngle: edges.map((e) => e.target),
        faces_vertices: faces,
    };
    if (frames.length) {
        doc.file_frames = frames.map((f): FoldFrame => ({
            frame_title: f.title,
            frame_classes: ['foldedForm'],
            frame_attributes: ['3D'],
            frame_parent: 0,
            frame_inherit: true,
            vertices_coords: order.map((old) => f.coords[old]),
            edges_foldAngle: edges.map(f.angles),
        }));
    }
    return doc;
}

/**
 * `sheet` with its panels and creases in the order of where they lie in
 * `pattern` (`panelOrder[k]`, `creaseOrder[k]` the one that comes k-th),
 * each crease running from its end that comes first, every reference to
 * a panel or crease moved with it. The solver carries each panel from
 * the ground through a tree of creases taken in their order, and places a
 * vertex at the mean of where its panels carry it: a step that closes
 * only to its tolerance lands a little differently along another tree or
 * summed in another order.
 */
function inPatternOrder(sheet: FoldSheet, pattern: readonly (readonly number[])[]): { sheet: FoldSheet; panelOrder: number[]; creaseOrder: number[] } {
    const mid = (p: number) => [0, 1].map((k) => sheet.panelVertices[p].reduce((t, i) => t + pattern[i][k], 0) / sheet.panelVertices[p].length);
    const panelKey = sheet.panelVertices.map((f, p) => [...mid(p), ...f.map((i) => pattern[i]).sort(compareRows).flat()]);
    const panelOrder = panelKey.map((key, p) => ({ p, key })).sort((a, b) => compareRows(a.key, b.key) || a.p - b.p).map((x) => x.p);
    const toPanel = new Int32Array(panelOrder.length);
    panelOrder.forEach((old, k) => { toPanel[old] = k; });
    const flip = sheet.creases.map((c) => compareRows(pattern[c.start], pattern[c.end]) > 0);
    const creaseKey = (c: FoldCrease, i: number) => {
        const [a, b] = flip[i] ? [pattern[c.end], pattern[c.start]] : [pattern[c.start], pattern[c.end]];
        const [p, q] = flip[i] ? [c.in, c.out] : [c.out, c.in];
        return [...a, ...b, ...panelKey[p].slice(0, 2), ...panelKey[q].slice(0, 2)];
    };
    const creaseOrder = sheet.creases.map((c, i) => ({ i, key: creaseKey(c, i) })).sort((a, b) => compareRows(a.key, b.key) || a.i - b.i).map((x) => x.i);
    const toCrease = new Int32Array(creaseOrder.length);
    creaseOrder.forEach((old, k) => { toCrease[old] = k; });
    // Reversed, a crease turns its `in` panel about the other way along
    // it: its panels swap, and so does each way it is met or crossed.
    const entry = (e: FoldRingEntry): FoldRingEntry => ({ crease: toCrease[e.crease], dir: flip[e.crease] ? (-e.dir as 1 | -1) : e.dir, after: toPanel[e.after] });
    const byPanel = <T>(list: readonly T[]) => (list ? panelOrder.map((p) => list[p]) : list);
    const normals = new Float64Array(sheet.panelNormals.length);
    panelOrder.forEach((old, k) => normals.set(sheet.panelNormals.subarray(old * 3, old * 3 + 3), k * 3));
    return {
        panelOrder,
        creaseOrder,
        sheet: {
            ...sheet,
            panelIds: byPanel(sheet.panelIds),
            panelVertices: byPanel(sheet.panelVertices),
            panelHoles: byPanel(sheet.panelHoles),
            panelCurvedEdges: byPanel(sheet.panelCurvedEdges),
            panelFill: byPanel(sheet.panelFill),
            panelNormals: normals,
            creases: creaseOrder.map((i) => {
                const c = sheet.creases[i];
                return flip[i]
                    ? { ...c, start: c.end, end: c.start, out: toPanel[c.in], in: toPanel[c.out] }
                    : { ...c, out: toPanel[c.out], in: toPanel[c.in] };
            }),
            creaseByEdge: new Map([...sheet.creaseByEdge].map(([id, i]) => [id, toCrease[i]])),
            rings: sheet.rings.map((r) => r.map(entry)),
            holeLoops: sheet.holeLoops.map((h) => ({ ...h, entries: h.entries.map(entry) })),
        },
    };
}

/** −1, 0 or 1 as `a` comes before, with or after `b`, number by number. */
function compareRows(a: readonly number[], b: readonly number[]): number {
    for (let k = 0; k < Math.min(a.length, b.length); k++) if (a[k] !== b[k]) return a[k] < b[k] ? -1 : 1;
    return a.length - b.length;
}

/** An angle, degrees, to the step a file writes angles to ({@link FOLD_FILE_ANGLE_DEGREES}). */
function roundAngle(degrees: number): number {
    const r = Number(degrees.toFixed(Math.round(-Math.log10(FOLD_FILE_ANGLE_DEGREES))));
    return r === 0 ? 0 : r;
}

/**
 * Lengths of a sheet `size` across rounded to one step,
 * {@link FOLD_FILE_LENGTH_REL} of the size's leading decade (fourteen
 * significant digits of the size). A size a hair under a power of ten
 * takes the decade above, so a sheet's own rounding does not move it.
 */
function lengthRounder(size: number): (x: number) => number {
    const decade = size > 0 ? Math.floor(Math.log10(size * (1 + RESOLUTION_REL))) : 0;
    const digits = Math.min(100, Math.max(0, Math.round(-Math.log10(FOLD_FILE_LENGTH_REL)) - decade));
    return (x) => {
        const r = Number(x.toFixed(digits));
        return r === 0 ? 0 : r;
    };
}

/**
 * The panel a frame keeps where it lies in the pattern: the largest (its
 * area in `pattern`), of equal ones (to {@link RESOLUTION_REL}) the one
 * whose corners' middle comes first by x, then y.
 */
function patternGround(sheet: FoldSheet, pattern: readonly (readonly number[])[]): number {
    const shoelace = (loop: readonly number[]) => loop.reduce((t, i, k) => {
        const p = pattern[i], q = pattern[loop[(k + 1) % loop.length]];
        return t + (p[0] * q[1] - q[0] * p[1]) / 2;
    }, 0);
    const areas = sheet.panelVertices.map((f, p) => Math.abs(shoelace(f)) - (sheet.panelHoles?.[p] ?? []).reduce((t, h) => t + Math.abs(shoelace(h)), 0));
    const most = Math.max(...areas);
    const mid = (p: number) => [0, 1].map((a) => sheet.panelVertices[p].reduce((t, i) => t + pattern[i][a], 0) / sheet.panelVertices[p].length);
    let best = -1;
    areas.forEach((area, p) => {
        if (area < most * (1 - RESOLUTION_REL)) return;
        if (best < 0 || compareRows(mid(p), mid(best)) < 0) best = p;
    });
    return Math.max(best, 0);
}

/**
 * `sheet` laid flat as `pattern` (the file's unit, z = 0, its faces
 * counter-clockwise, so facing up): every crease at rest flat, the hole
 * loops measured there, its size in the file's unit.
 */
function patternSheet(sheet: FoldSheet, pattern: readonly (readonly number[])[], perMeter: number): FoldSheet {
    const positions = Float64Array.from(pattern.flatMap(([x, y]) => [x, y, 0]));
    const panelNormals = new Float64Array(sheet.panelIds.length * 3);
    for (let p = 0; p < sheet.panelIds.length; p++) panelNormals[p * 3 + 2] = 1;
    const creases = sheet.creases.map((c) => ({ ...c, angle0: 0 }));
    const holeLoops = sheet.holeLoops.map((h) => {
        const ref: [number, number, number] = [0, 0, 0];
        for (const e of h.entries) for (let a = 0; a < 2; a++) ref[a] += pattern[creases[e.crease].start][a] / h.entries.length;
        return { ...h, ref };
    });
    return { ...sheet, positions, panelNormals, creases, holeLoops, scale: sheet.scale * perMeter };
}

/**
 * The ground panel's plane as two unit axes, from the plane alone: the
 * world's x laid onto it (its y, when the plane is nearly across x), and
 * across that in the plane. A sheet on the ground keeps the world's x and
 * y (y turned over when it faces down), exactly.
 */
function planeAxes(sheet: FoldSheet, ground: number): [Vec3, Vec3] {
    const nx = sheet.panelNormals[ground * 3], ny = sheet.panelNormals[ground * 3 + 1], nz = sheet.panelNormals[ground * 3 + 2];
    // x, unless the plane is within about 45° of across it.
    const [wx, wy, wz] = Math.abs(nx) < Math.SQRT1_2 ? [1, 0, 0] : [0, 1, 0];
    const along = wx * nx + wy * ny + wz * nz;
    let ux = wx - along * nx, uy = wy - along * ny, uz = wz - along * nz;
    const l = hypot3(ux, uy, uz) || 1;
    ux /= l; uy /= l; uz /= l;
    // v = n × u: (u, v, n) right-handed, so a loop counter-clockwise about n is counter-clockwise in (u, v).
    return [[ux, uy, uz], [ny * uz - nz * uy, nz * ux - nx * uz, nx * uy - ny * ux]];
}

const pairKey = (a: number, b: number) => (a < b ? `${a},${b}` : `${b},${a}`);

/**
 * A face with holes as one FOLD face loop: FOLD has no
 * holes, so each hole is bridged from the nearest outline corner (in the
 * laid-flat pattern `flat`) to the hole's nearest corner, round the hole,
 * and back: `…a, b, …hole…, b, a…`. {@link unbridge} reads it back.
 * @internal
 */
export function keyhole(outline: readonly number[], holes: readonly (readonly number[])[], flat: readonly (readonly number[])[]): number[] {
    let loop = [...outline];
    for (const hole of holes) {
        let best = Infinity, at = 0, to = 0;
        loop.forEach((a, i) => hole.forEach((b, j) => {
            const d = hypot2(flat[a][0] - flat[b][0], flat[a][1] - flat[b][1]);
            if (d < best) { best = d; at = i; to = j; }
        }));
        const round = [...hole.slice(to), ...hole.slice(0, to), hole[to]];
        loop = [...loop.slice(0, at + 1), ...round, ...loop.slice(at)];
    }
    return loop;
}

/**
 * A FOLD face loop split back into its outline and holes: wherever it
 * goes out to a vertex and comes back by the same bridge
 * (`…a, b, …, b, a…`), the part between is a hole. A loop with no bridge
 * is all outline.
 * @internal
 */
export function unbridge(face: readonly number[]): { outer: number[]; holes: number[][] } {
    let outer = [...face];
    const holes: number[][] = [];
    for (let found = true; found;) {
        found = false;
        const n = outer.length;
        for (let i = 1; i < n && !found; i++) {
            const j = outer.indexOf(outer[i], i + 1);
            if (j < 0 || j + 1 >= n || outer[j + 1] !== outer[i - 1]) continue;
            holes.push(outer.slice(i, j));
            outer = [...outer.slice(0, i), ...outer.slice(j + 2)];
            found = true;
        }
    }
    return { outer, holes };
}

/**
 * A face loop with its spikes taken out: wherever it runs `…a, b, a…`
 * (out along the edge a–b and straight back, cyclically), `b` and one
 * `a` go, until none is left or the loop is down to three corners. Each
 * edge taken out is added to `taken` (by {@link pairKey}).
 * @internal
 */
export function stripSpikes(face: readonly number[], taken: Set<string>): number[] {
    const loop = [...face];
    for (let i = 0; loop.length > 3 && i < loop.length;) {
        const m = loop.length;
        const prev = loop[(i + m - 1) % m], next = loop[(i + 1) % m];
        if (prev !== next || loop[i] === prev) { i++; continue; }
        taken.add(pairKey(prev, loop[i]));
        // Take out the spike's tip and its return to `prev`.
        if (i + 1 < m) loop.splice(i, 2);
        else { loop.splice(i, 1); loop.shift(); }
        i = Math.max(0, i - 2);
    }
    return loop;
}

/**
 * Faces cut apart along the file's cut edges (assignment `C`): at each
 * end of a cut edge, the corners of the faces round that vertex are put
 * in groups, two faces' corners joined when they share an edge there
 * that is not cut; each group after the first takes a copy of the vertex
 * (numbered from `vertexCount` on, `copies[k]` the vertex the copy
 * `vertexCount + k` stands for). A cut ending inside the sheet leaves its
 * inner end one vertex. With `coords` (faces traced from the edges),
 * vertices at one position are first made one, as the builder would
 * join them.
 * @internal
 */
export function cutApart(
    faces: readonly (readonly number[])[],
    edges: readonly (readonly [number, number])[],
    assignment: readonly unknown[],
    vertexCount: number,
    coords: readonly (readonly number[])[] | null,
): { faces: number[][]; copies: number[] } {
    const same = new Map<string, number>();
    const canon = (v: number): number => {
        if (!coords) return v;
        const key = coords[v].join(',');
        const first = same.get(key);
        if (first === undefined) { same.set(key, v); return v; }
        return first;
    };
    const cutKeys = new Set<string>();
    edges.forEach(([a, b], i) => {
        if (typeof assignment[i] === 'string' && (assignment[i] as string).toUpperCase() === 'C') cutKeys.add(pairKey(canon(a), canon(b)));
    });
    const loops = faces.map((f) => f.map(canon));
    if (!cutKeys.size) return { faces: loops, copies: [] };
    const onCut = new Set<number>();
    for (const k of cutKeys) for (const v of k.split(',')) onCut.add(Number(v));
    // Corners (face, position) at a vertex on a cut, joined across the uncut edges they share.
    const base: number[] = [];
    let count = 0;
    for (const l of loops) { base.push(count); count += l.length; }
    const parent = Int32Array.from({ length: count }, (_, i) => i);
    const find = (i: number): number => { while (parent[i] !== i) { parent[i] = parent[parent[i]]; i = parent[i]; } return i; };
    const union = (a: number, b: number) => { const ra = find(a), rb = find(b); if (ra !== rb) parent[Math.max(ra, rb)] = Math.min(ra, rb); };
    const sides = new Map<string, [number, number][]>();
    loops.forEach((l, f) => l.forEach((a, k) => {
        const b = l[(k + 1) % l.length];
        const key = pairKey(a, b);
        if (cutKeys.has(key)) return;
        // The corners at the edge's smaller and larger vertex.
        const ca = base[f] + k, cb = base[f] + ((k + 1) % l.length);
        const pair: [number, number] = a < b ? [ca, cb] : [cb, ca];
        const list = sides.get(key);
        if (list) list.push(pair); else sides.set(key, [pair]);
    }));
    for (const list of sides.values()) for (let k = 1; k < list.length; k++) { union(list[0][0], list[k][0]); union(list[0][1], list[k][1]); }
    // Each vertex on a cut: its first group keeps it, each other group takes a copy.
    const copies: number[] = [];
    const groupVertex = new Map<number, number>();
    const firstGroup = new Map<number, number>();
    const out = loops.map((l, f) => l.map((v, k) => {
        if (!onCut.has(v)) return v;
        const g = find(base[f] + k);
        const known = groupVertex.get(g);
        if (known !== undefined) return known;
        let id = v;
        if (firstGroup.has(v)) { id = vertexCount + copies.length; copies.push(v); } else firstGroup.set(v, g);
        groupVertex.set(g, id);
        return id;
    }));
    return { faces: out, copies };
}
