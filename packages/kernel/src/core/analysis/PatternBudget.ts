/**
 * The flat pattern's chord budget, per part. A curved edge on a pattern
 * is drawn as a run of chords, each within the budget of the true curve;
 * the budget is {@link PATTERN_DEVIATION_REL} of the size of the part the
 * edge is on: the box of the vertices of the connected shell of faces its
 * face belongs to, the measure the whole model's size took. It was once
 * the whole model's size, which drew an 80 mm lid as a 2 mm-off decagon in
 * a model that also held a part 20 m away. A model of one part keeps the
 * budget it had (a box grown by Bézier control polygons
 * is larger, so its chords were coarser than before).
 *
 * Every face of one shell has one budget, so the two halves of a shared
 * edge are sampled alike and a net hinges them as before.
 * @internal
 */
import type { Face, HalfEdgeMesh } from '../half-edge/HalfEdgeMesh';
import { growBox, growBoxByEdge, MAX_BOUNDARY_WALK_STEPS } from '../half-edge/FaceBounds';
import { contextLinearTolerance } from '../math/ScaleRelativeTolerance';
import { hypot3 } from '../math/hypot';
import { FLAT_PATTERN_CHORD_REL } from '../math/tolerances/other';

/**
 * Chord budget for a curved boundary edge on a flat pattern, as a
 * fraction of the part's size: 0.1 mm per meter of its box's diagonal.
 * A pattern is cut from, so it is held tighter than the viewport's
 * render budget.
 * @internal
 */
export const PATTERN_DEVIATION_REL = FLAT_PATTERN_CHORD_REL;

/** The part size of every face, while a pattern is being made ({@link withPartBudgets}). */
const scopes = new WeakMap<HalfEdgeMesh, Map<string, number>>();

/** The fraction of a part's size a chord may stray: {@link PATTERN_DEVIATION_REL} but inside {@link withChordRel}. */
let chordRel: number = PATTERN_DEVIATION_REL;

/** A box `[minX, minY, minZ, maxX, maxY, maxZ]`, empty. */
const emptyBox = () => new Float64Array([Infinity, Infinity, Infinity, -Infinity, -Infinity, -Infinity]);

/** Grow `box` by `face`'s boundary: its vertices, or (`curves`) its edges' extents too. */
function growByFace(box: Float64Array, face: Face, curves: boolean): void {
    for (const start of [face.outerLoop, ...(face.innerLoops ?? [])]) {
        if (!start) continue;
        let h = start;
        let steps = 0;
        do {
            if (curves) growBoxByEdge(box, h);
            else growBox(box, h.vertex.position);
            if (!h.next || ++steps > MAX_BOUNDARY_WALK_STEPS) break;
            h = h.next;
        } while (h !== start);
    }
}

/**
 * The diagonal of the vertex box of `shell`; a shell whose vertices span
 * nothing (a disc with one seam vertex) takes its curves' box instead.
 */
function shellSize(shell: readonly Face[]): number {
    for (const curves of [false, true]) {
        const box = emptyBox();
        for (const f of shell) growByFace(box, f, curves);
        const size = diagonalOf(box);
        if (size > 0) return size;
    }
    return 0;
}

function diagonalOf(box: Float64Array): number {
    return box[0] <= box[3] ? hypot3(box[3] - box[0], box[4] - box[1], box[5] - box[2]) : 0;
}

/** The faces of `face`'s shell (the faces reachable across edges). */
function shellOf(mesh: HalfEdgeMesh, face: Face): Face[] {
    const out: Face[] = [];
    let ids: Set<string>;
    // A ring that does not close (ADR-109) leaves the face its own part.
    try { ids = mesh.getConnectedComponent(face.id); } catch { return [face]; }
    for (const id of ids) {
        const f = mesh.faces.get(id);
        if (f) out.push(f);
    }
    return out.length ? out : [face];
}

/**
 * The size of the part `face` is on: the diagonal of its shell's vertex
 * box (its curves' box when the vertices span nothing; 0 for a part of no
 * extent).
 * @internal
 */
export function partSize(mesh: HalfEdgeMesh, face: Face): number {
    const known = scopes.get(mesh)?.get(face.id);
    if (known !== undefined) return known;
    return shellSize(shellOf(mesh, face));
}

/**
 * The chord budget of the part `face` is on.
 * @internal
 */
export function partDeviation(mesh: HalfEdgeMesh, face: Face): number {
    return contextLinearTolerance(partSize(mesh, face), chordRel, chordRel);
}

/**
 * Run `fn` with chords held to `rel` of each part's size instead of
 * {@link PATTERN_DEVIATION_REL}: a dense run to fit or measure a curve
 * on. `fn` must not await.
 * @internal
 */
export function withChordRel<T>(rel: number, fn: () => T): T {
    const was = chordRel;
    chordRel = rel;
    try {
        return fn();
    } finally {
        chordRel = was;
    }
}

/**
 * Run `fn` with every face's budget read once: a pattern of many faces
 * reads each shell once instead of once per face. `fn` must not await.
 * @internal
 */
export function withPartBudgets<T>(mesh: HalfEdgeMesh, fn: () => T): T {
    if (scopes.has(mesh)) return fn();
    const budgets = new Map<string, number>();
    for (const face of mesh.faces.values()) {
        if (budgets.has(face.id)) continue;
        const shell = shellOf(mesh, face);
        const size = shellSize(shell);
        for (const f of shell) budgets.set(f.id, size);
        budgets.set(face.id, size);
    }
    scopes.set(mesh, budgets);
    try {
        return fn();
    } finally {
        scopes.delete(mesh);
    }
}
