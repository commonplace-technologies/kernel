/**
 * Fold chosen layers of a sheet already folded flat along a
 * line, as origami does after a base: a flap folded over to the front or
 * the back, or reversed inside or outside the layers it hangs from. The
 * line is drawn on the stack; it becomes a crease in each layer it is
 * folded through, and the part of those layers on one side of it turns
 * over, rigidly, onto the other: a half turn about the line, so the
 * result lies flat in the same plane.
 *
 * Which layers move: the faces picked, cut by the line, and every face
 * joined to their moving part by a crease that does not lie on the line
 * (paper joined past the line goes with it, or it would tear). Where the
 * moved layers go in the stack, and so which way each crease folded
 * shut, is the sheet's layer order (`LayerOrder.ts`) solved for the new
 * state: the layers that stay keep their order, and the kind of fold
 * says the rest.
 *
 * - `to-front`: the moving part lands on the front of the stack (seen
 *   from the ground panel's front), as one piece: its layers' order
 *   reverses and its creases keep their folds.
 * - `to-back`: the same onto the back.
 * - `inside-reverse`: each moving layer turns over inside the layer it
 *   hangs from, toward the other layers at the line, so the flap goes
 *   in between them (the flap's spine folds the other way).
 * - `outside-reverse`: each turns over outside, away from the others,
 *   wrapping round them.
 *
 * The step places the folded state; it does not move the sheet through
 * the fold. A reverse fold is no rigid motion (paper bends as it is
 * made); a flap fold is the half turn about the line. The state is
 * checked as a flat fold: every layer order constraint holds.
 *
 * Squash and petal folds turn layers about two or more lines at once
 * and are not this step.
 *
 * @module
 */
import type { HalfEdgeMesh, HalfEdge, Vertex } from '../half-edge/HalfEdgeMesh';
import { kernelQuery, type KernelQuery } from '../half-edge/KernelQuery';
import { MOUNTAIN_SIGN, readFoldSheet, type FoldSheet, type FoldSheetRefusal } from './FoldSheet';
import { layerOrder, type LayerOrderResult } from './LayerOrder';
import { extendFoldRecord, foldStepsOn } from './FoldSequence';
import { layerOrderFromSteps } from './LayerHistory';
import { largestPanel } from './planFold';
import { checkSheetIsometry, sheetReferenceOf } from './SheetIsometry';
import { drawFilledFromArrangement } from '../half-edge/FaceDetection';
import { reindexMovedVertices } from '../half-edge/ReindexMovedVertices';
import { FOLD_STEP_ANGLE, SHEET_ISOMETRY_REL } from '../math/tolerances/folding';
import { hypot2, hypot3 } from '../math/hypot';

/**
 * Where a layer fold puts its moving part.
 * @internal
 */
export type LayerFoldKind = 'to-front' | 'to-back' | 'inside-reverse' | 'outside-reverse';

/**
 * A layer fold's operands.
 * @internal
 */
export interface LayerFoldRequest {
    /** The sheet, folded flat. */
    readonly faceIds: readonly string[];
    /** Faces of the layers to fold (any part of them). */
    readonly layerFaceIds: readonly string[];
    /** Two points of the fold line, on the stack's plane (projected onto it). */
    readonly from: readonly [number, number, number];
    readonly to: readonly [number, number, number];
    /** A point on the side of the line that moves. */
    readonly moving: readonly [number, number, number];
    readonly kind: LayerFoldKind;
    /** The panel whose front is the stack's front (default the largest). */
    readonly groundFaceId?: string | undefined;
}

/**
 * Why a layer fold is refused.
 * @internal
 */
export type LayerFoldRefusal =
    | FoldSheetRefusal
    | 'has-holes'
    | 'curved-sides'
    | 'not-folded-flat'
    | 'layers-unknown'
    | 'degenerate-line'
    | 'nothing-to-fold'
    | 'line-crosses-twice'
    | 'layers-joined'
    | 'not-a-reverse'
    | 'not-flat-foldable';

/**
 * A refused layer fold: the code, and a sentence for the person.
 * @internal
 */
export class LayerFoldError extends Error {
    readonly code: LayerFoldRefusal;
    constructor(code: LayerFoldRefusal, message: string) {
        super(message);
        this.code = code;
    }
}

/**
 * What a layer fold did.
 * @internal
 */
export interface LayerFoldResult {
    /** Every crease's fold angle after the step, degrees, by edge id (±180 shut, signed by the side it folded to). */
    readonly angles: Record<string, number>;
    /** The creases drawn along the line. */
    readonly creaseEdgeIds: readonly string[];
    /** The sheet's faces after the step. */
    readonly faceIds: readonly string[];
    /** The faces that turned over. */
    readonly movedFaceIds: readonly string[];
    /** The vertices that moved. */
    readonly movedVertexIds: readonly string[];
    /** Whether every panel side and corner is unchanged (it should be: the step is rigid). */
    readonly sheet: 'kept' | 'lost' | 'unchecked';
}

type P2 = readonly [number, number];
type V3 = [number, number, number];

/** A point where the line crosses a panel's outline: at a corner, or along a side. */
type Crossing = { readonly vertex: number } | { readonly from: number; readonly to: number; readonly t: number };

interface Analysis {
    readonly sheet: FoldSheet;
    readonly angles: Float64Array;
    readonly above: ReadonlyMap<string, number>;
    /** The stack's plane: its front, a point on it, and two axes in it. */
    readonly up: V3;
    readonly origin: V3;
    readonly u: V3;
    readonly w: V3;
    /** The sheet's last stored step (radians per crease), if any. */
    readonly last: Float64Array | undefined;
    /** The line: a point on it and its unit direction, in the plane's 2D frame. */
    readonly at: (p: readonly number[]) => P2;
    readonly a: P2;
    readonly dir: P2;
    /** Signed distance from the line, positive on the moving side. */
    readonly dist: (p: P2) => number;
    readonly tol: number;
    /** The panels that move (some of them cut by the line). */
    readonly moving: ReadonlySet<number>;
    /** Each moving panel the line cuts, with its two crossings. */
    readonly cuts: ReadonlyMap<number, readonly [Crossing, Crossing]>;
}

/**
 * How far off flat or shut a crease of a stack may be and still be read
 * as flat or shut (radians): laying the stack in its plane then shortens
 * a panel side by under the sheet's isometry bound (1 − cos θ ≈ θ²/2).
 */
const NEAR_FLAT = Math.sqrt(2 * SHEET_ISOMETRY_REL);

const pairKey = (i: number, j: number) => (i < j ? `${i},${j}` : `${j},${i}`);

function refuse(code: LayerFoldRefusal, message: string): never {
    throw new LayerFoldError(code, message);
}

const SHEET_MESSAGES: Record<FoldSheetRefusal, string> = {
    'empty': 'No faces were given.',
    'unknown-face': 'A face given is not in the model.',
    'not-flat': 'A face of the sheet is not flat.',
    'not-connected': 'The faces given are not one connected sheet.',
    'not-a-disk': 'The faces given are not one sheet.',
    'branching-edge': 'An edge of the sheet has more than two faces.',
    'curved-edge': 'The sheet has a curved crease.',
    'corrupt-ring': 'The sheet\'s edges around a corner do not close.',
};

/**
 * Read the stack and decide what moves, before anything changes.
 * Throws {@link LayerFoldError}.
 */
function analyze(q: KernelQuery, request: LayerFoldRequest): Analysis {
    const read = readFoldSheet(q, request.faceIds);
    if (!read.ok) refuse(read.reason, SHEET_MESSAGES[read.reason]);
    const { sheet } = read;
    if (sheet.holeLoops.length || sheet.panelHoles.some((h) => h.length)) refuse('has-holes', 'A layer fold folds a sheet without holes.');
    if (sheet.panelCurvedEdges.some((e) => e.length)) refuse('curved-sides', 'A layer fold folds a sheet of straight-sided panels.');
    let ground: number;
    if (request.groundFaceId !== undefined) {
        ground = sheet.panelIds.indexOf(request.groundFaceId);
        if (ground < 0) refuse('unknown-face', 'The ground face is not a face of the sheet.');
    } else {
        ground = largestPanel(q, sheet);
    }
    const up: V3 = [sheet.panelNormals[ground * 3], sheet.panelNormals[ground * 3 + 1], sheet.panelNormals[ground * 3 + 2]];
    const o = sheet.panelVertices[ground][0];
    const origin: V3 = [sheet.positions[o * 3], sheet.positions[o * 3 + 1], sheet.positions[o * 3 + 2]];
    // The stack laid exactly in its plane. A rigid fold closes its last
    // creases only to about the square root of its closure (1e-4 rad on
    // the bird base), so a stack a hair off flat is taken as flat when
    // laying it so keeps every panel side to the sheet's isometry bound.
    const positions = flattened(sheet.positions, origin, up);
    const isometryTol = SHEET_ISOMETRY_REL * sheet.scale;
    for (const loop of sheet.panelVertices) for (let k = 0; k < loop.length; k++) {
        const i = loop[k], j = loop[(k + 1) % loop.length];
        if (Math.abs(span(sheet.positions, i, j) - span(positions, i, j)) > isometryTol) {
            refuse('not-folded-flat', 'The sheet is not folded flat: every crease must be flat or folded shut.');
        }
    }
    const steps = foldStepsOn(q, sheet);
    const last = steps?.at(-1)?.angles;
    const angles = new Float64Array(sheet.creases.length);
    for (let c = 0; c < sheet.creases.length; c++) {
        const { angle0, mark } = sheet.creases[c];
        const off = Math.PI - Math.abs(angle0);
        if (Math.abs(angle0) <= NEAR_FLAT) angles[c] = 0;
        else if (off > NEAR_FLAT) refuse('not-folded-flat', 'The sheet is not folded flat: every crease must be flat or folded shut.');
        else if (off > FOLD_STEP_ANGLE) angles[c] = Math.sign(angle0) * Math.PI; // its panels say which way
        else if (last && Math.PI - Math.abs(last[c]) <= NEAR_FLAT) angles[c] = Math.sign(last[c]) * Math.PI;
        else if (mark) angles[c] = (mark.kind === 'mountain' ? MOUNTAIN_SIGN : -MOUNTAIN_SIGN) * Math.PI;
        else refuse('layers-unknown', 'A crease of the sheet is folded shut with no record of which way: fold it with Fold, or mark it.');
    }
    // The creases alone may allow more than one order; the stored steps
    // say which the stack was folded to.
    const order: LayerOrderResult = layerOrderFromSteps(sheet, positions, angles, ground, steps, { up });
    if (order.verdict !== 'order') {
        refuse('not-folded-flat', order.verdict === 'not-flat'
            ? 'The sheet is not folded flat: every crease must be flat or folded shut.'
            : 'The sheet\'s layers have no order as it is folded.');
    }
    const u = axisAcross(up);
    const w: V3 = [up[1] * u[2] - up[2] * u[1], up[2] * u[0] - up[0] * u[2], up[0] * u[1] - up[1] * u[0]];
    const at = (p: readonly number[]): P2 => {
        const x = p[0] - origin[0], y = p[1] - origin[1], z = p[2] - origin[2];
        return [x * u[0] + y * u[1] + z * u[2], x * w[0] + y * w[1] + z * w[2]];
    };
    // A corner this near the line is on it: it stays, and the moving
    // panels' sides beside it change length by twice this at most, inside
    // the sheet's isometry bound. A folded stack's corners carry its fold's
    // rounding (corners that should meet are 1e-8 of the sheet apart after
    // a few steps), so the line drawn through one may miss it by that much.
    const tol = SHEET_ISOMETRY_REL * sheet.scale / 2;
    const a = at(request.from), b = at(request.to);
    const len = hypot2(b[0] - a[0], b[1] - a[1]);
    if (!(len > tol)) refuse('degenerate-line', 'The fold line\'s two points are the same point on the stack.');
    const dir: P2 = [(b[0] - a[0]) / len, (b[1] - a[1]) / len];
    const raw = (p: P2) => (p[0] - a[0]) * -dir[1] + (p[1] - a[1]) * dir[0];
    const m = raw(at(request.moving));
    if (Math.abs(m) <= tol) refuse('degenerate-line', 'The moving point lies on the fold line.');
    const sign = Math.sign(m);
    const dist = (p: P2) => sign * raw(p);

    const nv = sheet.vertexIds.length;
    const side = new Int8Array(nv);
    for (let v = 0; v < nv; v++) {
        const d = dist(at([positions[v * 3], positions[v * 3 + 1], positions[v * 3 + 2]]));
        side[v] = Math.abs(d) <= tol ? 0 : d > 0 ? 1 : -1;
    }

    // The layers picked, grown across every crease whose moving part they share.
    const index = new Map(sheet.panelIds.map((id, i) => [id, i]));
    const moving = new Set<number>();
    const queue: number[] = [];
    for (const id of request.layerFaceIds) {
        const p = index.get(id);
        if (p === undefined) refuse('unknown-face', 'A layer face given is not a face of the sheet.');
        if (!moving.has(p) && sheet.panelVertices[p].some((v) => side[v] > 0)) { moving.add(p); queue.push(p); }
    }
    if (!moving.size) refuse('nothing-to-fold', 'None of the layers picked has a part on the moving side of the line.');
    const creasesOf: number[][] = sheet.panelIds.map(() => []);
    sheet.creases.forEach((c, k) => { creasesOf[c.out].push(k); creasesOf[c.in].push(k); });
    while (queue.length) {
        const p = queue.pop()!;
        for (const k of creasesOf[p]) {
            const c = sheet.creases[k];
            if (side[c.start] <= 0 && side[c.end] <= 0) continue; // on the line, or where the layer stays
            const other = c.out === p ? c.in : c.out;
            if (!moving.has(other)) { moving.add(other); queue.push(other); }
        }
    }

    // Nothing that stays may share a corner on the moving side with what moves.
    const panelsAt: number[][] = sheet.vertexIds.map(() => []);
    sheet.panelVertices.forEach((loop, p) => { for (const v of loop) panelsAt[v].push(p); });
    for (let v = 0; v < nv; v++) {
        if (side[v] <= 0) continue;
        const ps = panelsAt[v];
        if (ps.some((p) => moving.has(p)) && ps.some((p) => !moving.has(p))) {
            refuse('layers-joined', 'A layer that stays is joined, past the line, to one that moves: folding them apart would tear the sheet.');
        }
    }

    const cuts = new Map<number, readonly [Crossing, Crossing]>();
    for (const p of moving) {
        const loop = sheet.panelVertices[p];
        if (!loop.some((v) => side[v] < 0)) continue;
        const found: Crossing[] = [];
        for (let k = 0; k < loop.length; k++) {
            const i = loop[k], j = loop[(k + 1) % loop.length];
            if (side[i] === 0) found.push({ vertex: i });
            else if (side[i] * side[j] < 0) {
                const di = dist(at([positions[i * 3], positions[i * 3 + 1], positions[i * 3 + 2]]));
                const dj = dist(at([positions[j * 3], positions[j * 3 + 1], positions[j * 3 + 2]]));
                found.push({ from: i, to: j, t: di / (di - dj) });
            }
        }
        if (found.length !== 2) refuse('line-crosses-twice', 'The fold line crosses a layer more than once (a panel that is not convex).');
        cuts.set(p, [found[0], found[1]]);
    }
    return { sheet, angles, above: order.above, up, origin, u, w, last, at, a, dir, dist, tol, moving, cuts };
}

/**
 * Fold the layers `request` names, in `mesh`, in place. Throws a
 * {@link LayerFoldError} on refusal, possibly with the mesh part-edited:
 * the caller runs it on a copy first, or puts the mesh back.
 * @internal
 */
export function applyLayerFold(mesh: HalfEdgeMesh, request: LayerFoldRequest): LayerFoldResult {
    const q = kernelQuery(mesh)!;
    const an = analyze(q, request);
    const { sheet, up, origin } = an;
    const reflectKinds = request.kind === 'to-front' || request.kind === 'to-back';

    // Lay the stack exactly in its plane: a panel a hair off it keeps its
    // shape to the square of that hair.
    const moved = new Set<string>();
    sheet.vertexIds.forEach((id) => {
        const v = mesh.vertices.get(id)!;
        const h = (v.position.x - origin[0]) * up[0] + (v.position.y - origin[1]) * up[1] + (v.position.z - origin[2]) * up[2];
        if (h === 0) return;
        v.position.set(v.position.x - h * up[0], v.position.y - h * up[1], v.position.z - h * up[2]);
        mesh.spatialIndex.update({ id: v.id, position: v.position, type: 'vertex' });
        moved.add(id);
    });

    // Split each side the line crosses, once; each piece keeps the crease's mark and record.
    const pieceOf = new Map<string, string>(); // half-edge id → the crease it is a piece of
    const splitAt = new Map<string, Vertex>(); // by the side's two corners
    const halfBetween = (face: string, from: string, to: string): HalfEdge => {
        const f = mesh.faces.get(face)!;
        const h = mesh.getFaceHalfEdges(f).find((x) => x.twin?.vertex.id === from && x.vertex.id === to);
        if (!h) throw new Error('layer fold: a panel side was not found');
        return h;
    };
    const vertexOf = (panel: number, c: Crossing): Vertex => {
        if ('vertex' in c) return mesh.vertices.get(sheet.vertexIds[c.vertex])!;
        const side = c.from < c.to ? `${c.from},${c.to}` : `${c.to},${c.from}`;
        const done = splitAt.get(side);
        if (done) return done;
        const h = halfBetween(sheet.panelIds[panel], sheet.vertexIds[c.from], sheet.vertexIds[c.to]);
        const canon = q.edgeIdOf(h.id) ?? h.id;
        const A = h.twin!.vertex.position, B = h.vertex.position;
        const twin0 = h.twin!;
        const vx = mesh.splitEdge(h, { x: A.x + c.t * (B.x - A.x), y: A.y + c.t * (B.y - A.y), z: A.z + c.t * (B.z - A.z) });
        for (const piece of [h.next!, h.twin!]) {
            if (h.crease) piece.crease = { ...h.crease };
            if (h.foldSteps) piece.foldSteps = [...h.foldSteps];
        }
        for (const x of [h, h.twin!, h.next!, twin0]) pieceOf.set(x.id, canon);
        splitAt.set(side, vx);
        return vx;
    };
    const parentOf = new Map<string, string>();
    const drawn: HalfEdge[] = [];
    for (const [p, [c1, c2]] of an.cuts) {
        const v1 = vertexOf(p, c1), v2 = vertexOf(p, c2);
        const faceId = sheet.panelIds[p];
        const before = new Set(mesh.faces.keys());
        const h = drawFilledFromArrangement(mesh, () => [mesh.makeFaceEdge(v1, v2)], false)[0];
        if (!h?.face || !h.twin?.face) throw new Error('layer fold: the crease did not split its panel');
        drawn.push(h);
        for (const id of mesh.faces.keys()) if (!before.has(id)) parentOf.set(id, faceId);
    }

    const q2 = kernelQuery(mesh)!;
    const faceIds = [...sheet.panelIds.filter((id) => mesh.faces.has(id)), ...parentOf.keys()];
    const read2 = readFoldSheet(q2, faceIds);
    if (!read2.ok) throw new Error(`layer fold: the cut sheet does not read (${read2.reason})`);
    const s2 = read2.sheet;
    const oldIndex = new Map(sheet.panelIds.map((id, i) => [id, i]));
    const parent = s2.panelIds.map((id) => oldIndex.get(parentOf.get(id) ?? id)!);
    const p2 = (v: number): P2 => an.at([s2.positions[v * 3], s2.positions[v * 3 + 1], s2.positions[v * 3 + 2]]);
    const inM = s2.panelIds.map((_, k) => {
        if (!an.moving.has(parent[k])) return false;
        if (!an.cuts.has(parent[k])) return true;
        const loop = s2.panelVertices[k];
        let x = 0, y = 0;
        for (const v of loop) { const pt = p2(v); x += pt[0]; y += pt[1]; }
        return an.dist([x / loop.length, y / loop.length]) > 0;
    });

    // The moving part turns half a turn about the line.
    const positions = Float64Array.from(s2.positions);
    const { u, w } = an;
    const across: P2 = [-an.dir[1], an.dir[0]];
    const nW: V3 = [across[0] * u[0] + across[1] * w[0], across[0] * u[1] + across[1] * w[1], across[0] * u[2] + across[1] * w[2]];
    const lineAt: V3 = [origin[0] + an.a[0] * u[0] + an.a[1] * w[0], origin[1] + an.a[0] * u[1] + an.a[1] * w[1], origin[2] + an.a[0] * u[2] + an.a[1] * w[2]];
    const turns = new Set<number>();
    s2.panelVertices.forEach((loop, k) => { if (inM[k]) for (const v of loop) if (Math.abs(an.dist(p2(v))) > an.tol) turns.add(v); });
    s2.panelVertices.forEach((loop, k) => {
        if (!inM[k] && loop.some((v) => turns.has(v))) throw new Error('layer fold: a layer that stays shares a moving corner');
    });
    for (const v of turns) {
        const d = [positions[v * 3] - lineAt[0], positions[v * 3 + 1] - lineAt[1], positions[v * 3 + 2] - lineAt[2]];
        const off = d[0] * nW[0] + d[1] * nW[1] + d[2] * nW[2];
        const h = d[0] * up[0] + d[1] * up[1] + d[2] * up[2];
        for (let x = 0; x < 3; x++) positions[v * 3 + x] -= 2 * off * nW[x] + 2 * h * up[x];
    }

    // Each crease's fold before, and the state after with the free creases' signs unknown.
    const oldAngleOf = (edgeId: string): number | undefined => {
        const old = an.sheet.creaseByEdge.get(pieceOf.get(edgeId) ?? edgeId);
        return old === undefined ? undefined : an.angles[old];
    };
    // The state the step starts from, for the fold record: the last stored
    // step where the stack is that (to its flat tolerance), else as laid flat.
    const startAngleOf = (edgeId: string): number => {
        const old = an.sheet.creaseByEdge.get(pieceOf.get(edgeId) ?? edgeId);
        if (old === undefined) return 0;
        const flat = an.angles[old], stored = an.last?.[old];
        return stored !== undefined && Math.abs(stored - flat) <= NEAR_FLAT ? stored : flat;
    };
    const beforeDeg = new Map<string, number>();
    const angles = new Float64Array(s2.creases.length);
    const free = new Set<number>();
    const isShut = (a: number) => Math.abs(Math.abs(a) - Math.PI) <= FOLD_STEP_ANGLE;
    s2.creases.forEach((c, k) => {
        const was = oldAngleOf(c.edgeId) ?? 0;
        beforeDeg.set(c.edgeId, (startAngleOf(c.edgeId) * 180) / Math.PI);
        if (inM[c.out] === inM[c.in]) {
            angles[k] = was;
            if (!reflectKinds && inM[c.out] && isShut(was)) free.add(k);
        } else if (isShut(was)) {
            angles[k] = 0; // folded back open along the line
        } else {
            angles[k] = Math.PI;
            free.add(k);
        }
    });

    // What the stack already says, and what the kind of fold adds.
    const oldTop = (i: number, j: number) => (i === j ? undefined : an.above.get(pairKey(i, j)));
    const fixed = new Map<string, number>();
    const n2 = s2.panelIds.length;
    for (let k = 0; k < n2; k++) for (let l = k + 1; l < n2; l++) {
        const t = oldTop(parent[k], parent[l]);
        if (!inM[k] && !inM[l]) {
            if (t !== undefined) fixed.set(pairKey(k, l), t === parent[k] ? k : l);
        } else if (inM[k] && inM[l]) {
            if (reflectKinds && t !== undefined) fixed.set(pairKey(k, l), t === parent[k] ? l : k);
        } else if (reflectKinds) {
            const m = inM[k] ? k : l, r = inM[k] ? l : k;
            fixed.set(pairKey(k, l), request.kind === 'to-front' ? m : r);
        }
    }
    // A reverse fold: the flap's layers at the line part in two, between
    // some layer and the next (where the flap opens). Inside, the upper
    // group turns down and the lower group up, so the flap lies between
    // them; outside, the upper group turns up over the top and the lower
    // down under the bottom. Each part is tried from the middle of the
    // stack outward; the first with a flat fold is taken.
    const attempts: ReadonlyMap<string, number>[] = [];
    if (reflectKinds) attempts.push(fixed);
    else {
        const along = (v: number) => { const pt = p2(v); return (pt[0] - an.a[0]) * an.dir[0] + (pt[1] - an.a[1]) * an.dir[1]; };
        const hinges = s2.creases.flatMap((c) => {
            if (inM[c.out] === inM[c.in]) return [];
            const m = inM[c.out] ? c.out : c.in, r = inM[c.out] ? c.in : c.out;
            const s = along(c.start), e = along(c.end);
            return [{ m, r, lo: Math.min(s, e), hi: Math.max(s, e), meets: [] as number[], depth: 0 }];
        });
        hinges.forEach((h, i) => hinges.forEach((g, j) => {
            if (i === j || Math.min(h.hi, g.hi) - Math.max(h.lo, g.lo) <= an.tol) return;
            const t = oldTop(parent[h.r], parent[g.r]);
            if (t === undefined) return;
            h.meets.push(j);
            if (t === parent[g.r]) h.depth++;
        }));
        const deepest = Math.max(0, ...hinges.map((h) => h.meets.length));
        if (deepest === 0) refuse('not-a-reverse', 'A reverse fold turns a flap over among the layers at the line, and the flap is one layer there.');
        const parts = [...Array(deepest).keys()].map((k) => k + 1).sort((x, y) => Math.abs(x - (deepest + 1) / 2) - Math.abs(y - (deepest + 1) / 2));
        const inside = request.kind === 'inside-reverse';
        for (const part of parts) {
            const known = new Map(fixed);
            const upper = (h: (typeof hinges)[0]) => h.depth < part;
            for (const h of hinges) {
                const set = (r: number, mOnTop: boolean) => known.set(pairKey(h.m, r), mOnTop ? h.m : r);
                set(h.r, upper(h) !== inside);
                for (const j of h.meets) {
                    const g = hinges[j];
                    // Inside: an upper layer goes under every upper layer and over every lower one.
                    if (inside) set(g.r, !upper(g));
                    else set(g.r, upper(h));
                }
            }
            attempts.push(known);
        }
    }
    let solved: LayerOrderResult = { verdict: 'undecided', steps: 0 };
    for (const known of attempts) {
        solved = layerOrder(s2, positions, angles, 0, { up, free, fixed: known });
        if (solved.verdict === 'order') break;
    }
    if (solved.verdict !== 'order') {
        refuse('not-flat-foldable', solved.verdict === 'undecided'
            ? 'The layer order of the folded state could not be decided.'
            : 'Folded so, the layers would have to pass through one another.');
    }
    const facing = s2.panelVertices.map((loop) => {
        const nrm = newell(positions, loop);
        return nrm[0] * up[0] + nrm[1] * up[1] + nrm[2] * up[2] >= 0 ? 1 : -1;
    });
    for (const k of free) {
        const { out: a, in: b } = s2.creases[k];
        const top = solved.above.get(pairKey(a, b));
        if (top === undefined) refuse('not-flat-foldable', 'A crease folded shut has panels that do not lie on one another.');
        const valley = (top === b) === (facing[a] > 0);
        angles[k] = (valley ? -MOUNTAIN_SIGN : MOUNTAIN_SIGN) * Math.PI;
    }
    const check = layerOrder(s2, positions, angles, 0, { up });
    if (check.verdict !== 'order') refuse('not-flat-foldable', 'Folded so, the layers would have to pass through one another.');

    // Commit: positions, the fold record (it says which way each shut crease folded), marks.
    const prior = foldStepsOn(q2, s2);
    s2.vertexIds.forEach((id, i) => {
        const v = mesh.vertices.get(id)!;
        const x = positions[i * 3], y = positions[i * 3 + 1], z = positions[i * 3 + 2];
        if (v.position.x === x && v.position.y === y && v.position.z === z) return;
        v.position.set(x, y, z);
        mesh.spatialIndex.update({ id: v.id, position: v.position, type: 'vertex' });
        moved.add(id);
    });
    reindexMovedVertices(mesh, moved);
    const afterDeg = new Map<string, number>();
    s2.creases.forEach((c, k) => afterDeg.set(c.edgeId, (angles[k] * 180) / Math.PI));
    for (const [edgeId, list] of extendFoldRecord(prior, s2, beforeDeg, afterDeg)) {
        const h = mesh.halfEdges.get(edgeId);
        if (!h?.twin) continue;
        h.foldSteps = list;
        h.twin.foldSteps = [...list];
    }
    const drawnIds = new Set(drawn.map((h) => q2.edgeIdOf(h.id) ?? h.id));
    s2.creases.forEach((c, k) => {
        const h = mesh.halfEdges.get(c.edgeId);
        if (!h?.twin || !isShut(angles[k])) return;
        const kind = Math.sign(angles[k]) === MOUNTAIN_SIGN ? 'mountain' as const : 'valley' as const;
        const flipped = h.crease && isShut(oldAngleOf(c.edgeId) ?? 0) && h.crease.kind !== kind;
        if (drawnIds.has(c.edgeId) || flipped) {
            h.crease = { kind, angle: 180 };
            h.twin.crease = { kind, angle: 180 };
        }
    });

    const verdict = checkSheetIsometry(sheetReferenceOf(s2), kernelQuery(mesh)!);
    return {
        angles: Object.fromEntries(afterDeg),
        creaseEdgeIds: [...drawnIds],
        faceIds: [...s2.panelIds],
        movedFaceIds: s2.panelIds.filter((_, k) => inM[k]),
        movedVertexIds: [...moved],
        sheet: verdict.status === 'sheet-changed' ? 'unchecked' : verdict.status,
    };
}

/**
 * Whether {@link applyLayerFold} would fold `request`: it is run on a copy.
 * @internal
 */
export function checkLayerFold(mesh: HalfEdgeMesh, copy: () => HalfEdgeMesh, request: LayerFoldRequest): { ok: true } | { ok: false; code: LayerFoldRefusal; message: string } {
    try {
        analyze(kernelQuery(mesh)!, request);
        applyLayerFold(copy(), request);
        return { ok: true };
    } catch (e) {
        if (e instanceof LayerFoldError) return { ok: false, code: e.code, message: e.message };
        throw e;
    }
}

/** `positions` (3 per vertex) moved along `up` onto the plane through `origin`. */
function flattened(positions: Float64Array, origin: V3, up: V3): Float64Array {
    const out = Float64Array.from(positions);
    for (let v = 0; v < out.length / 3; v++) {
        const h = (out[v * 3] - origin[0]) * up[0] + (out[v * 3 + 1] - origin[1]) * up[1] + (out[v * 3 + 2] - origin[2]) * up[2];
        for (let x = 0; x < 3; x++) out[v * 3 + x] -= h * up[x];
    }
    return out;
}

const span = (p: Float64Array, i: number, j: number) => hypot3(p[i * 3] - p[j * 3], p[i * 3 + 1] - p[j * 3 + 1], p[i * 3 + 2] - p[j * 3 + 2]);

function newell(p: Float64Array, loop: readonly number[]): V3 {
    let x = 0, y = 0, z = 0;
    for (let k = 0; k < loop.length; k++) {
        const a = loop[k] * 3, b = loop[(k + 1) % loop.length] * 3;
        x += (p[a + 1] - p[b + 1]) * (p[a + 2] + p[b + 2]);
        y += (p[a + 2] - p[b + 2]) * (p[a] + p[b]);
        z += (p[a] - p[b]) * (p[a + 1] + p[b + 1]);
    }
    const l = hypot3(x, y, z) || 1;
    return [x / l, y / l, z / l];
}

/** A unit axis across `n` (the same as `LayerOrder`'s, so the two frames agree). */
function axisAcross(n: readonly number[]): V3 {
    const a = Math.abs(n[0]) < 0.9 ? [1, 0, 0] : [0, 1, 0];
    const d = a[0] * n[0] + a[1] * n[1] + a[2] * n[2];
    const x = a[0] - d * n[0], y = a[1] - d * n[1], z = a[2] - d * n[2];
    const l = hypot3(x, y, z);
    return [x / l, y / l, z / l];
}
