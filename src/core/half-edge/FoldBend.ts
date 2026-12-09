/**
 * ADR-100 amendment (2026-10-19: auto-fold is one of
 * them) — the fold response to a bend: a face a Move, Rotate or Scale
 * would take out of plane is split along new soft edges so every piece
 * stays flat, and nothing else moves.
 *
 * The creases are decided on the face as it is before the edit, where it
 * is flat, so each one is an ordinary chord between two corners
 * (`makeFaceEdge`); the vertices then go to their targets and each piece
 * is flat there.
 *
 * Which creases: the fewest that work, found greedily. A piece that is
 * not flat at the targets takes the chord that
 *
 *  1. leaves the most of its two sides flat (both, then one),
 *  2. then makes the larger flat side as large as it can be (a corner
 *     lifted off a pentagon cuts off one triangle and leaves the other
 *     four corners whole, not three triangles),
 *  3. then joins fewer corners that move (a quad with one corner lifted
 *     creases on the diagonal away from it, a dog-ear: the far triangle
 *     stays where it was and only the near one tilts, moving the least),
 *  4. then is the shorter at the targets (the diagonal of a quad whose
 *     edge was lifted: the one that makes the flatter pair),
 *  5. then comes first in loop order (deterministic),
 *
 * and the two sides are worked on again until every piece is flat.
 *
 * **Other creases.** Where another first crease is as good by 1 and 2
 * (the other diagonal of that quad), it is an alternative: `variant`
 * picks the alternatives in the order above, for each face, and `Tab`
 * steps through them (ADR-100 amendment A6). A
 * triangle is always flat, so it ends. A chord must be a diagonal of the
 * piece in the face's plane before the edit (inside it, crossing none of
 * its edges, through none of its other corners), and its two corners must
 * not already share an edge.
 *
 * Pure planning reads the mesh only; {@link applyFold} makes the edges.
 */

import { Vector3 } from '../math/linear';
import type { Face, HalfEdgeMesh, Vertex } from './HalfEdgeMesh';
import { TOLERANCES } from '../math/KernelTolerances';
import { facePlanarityBand, scaleFor } from '../math/ScaleRelativeTolerance';
import { collectVertexRing } from './VertexRing';
import { drawFilledFromArrangement } from './FaceDetection';

/** One crease: the ids of the two corners it joins.
 * @internal */
export type FoldChord = readonly [string, string];

/**
 * The creases that keep every face in `faces` flat when the vertices in
 * `targets` go there, or `null` when one of them cannot be folded (a
 * face that is not a simple straight-edged planar loop, or a piece with
 * no usable diagonal).
 * @internal
 */
export function planFold(
    mesh: HalfEdgeMesh,
    faces: readonly Face[],
    targets: ReadonlyMap<string, Vector3>,
    variant = 0,
): { chords: FoldChord[]; variants: number } | { unfoldable: Face } {
    const chords: FoldChord[] = [];
    let variants = 1;
    for (const face of faces) {
        const loop = mesh.getFaceVertices(face, 'outer');
        if (loop.length < 4 || face.innerLoops.length > 0) return { unfoldable: face };
        if (mesh.getFaceHalfEdges(face, 'all').length !== loop.length) return { unfoldable: face };
        const before = loop.map((v) => v.position);
        const n = newell(before);
        if (!(n.lengthSq() > 0)) return { unfoldable: face };
        n.normalize();
        const flat = project(before, n);
        const after = loop.map((v) => targets.get(v.id) ?? v.position);
        const bound = mesh.halfEdges.size + 1;
        const linked = (i: number, j: number) => shareEdge(loop[i], loop[j], bound);
        const moves = loop.map((v) => targets.has(v.id));
        const choice = { variant, count: 1 };
        const out = foldPiece(loop.map((_, i) => i), flat, after, linked, moves, choice);
        if (!out) return { unfoldable: face };
        variants = Math.max(variants, choice.count);
        for (const [i, j] of out) chords.push([loop[i].id, loop[j].id]);
    }
    return { chords, variants };
}

/**
 * Make the creases `chords` on `mesh` (at the gesture's start, where the
 * faces they cross are flat), soft.
 * @internal
 */
export function applyFold(mesh: HalfEdgeMesh, chords: readonly FoldChord[]): void {
    for (const [a, b] of chords) {
        const va = mesh.vertices.get(a);
        const vb = mesh.vertices.get(b);
        if (!va || !vb) continue;
        const he = drawFilledFromArrangement(mesh, () => [mesh.makeFaceEdge(va, vb)], false)[0];
        he.isSoft = true;
        if (he.twin) he.twin.isSoft = true;
    }
}

interface Crease { a: number; b: number; flatSides: number; size: number; moved: number; len: number }

/** Rules 1–4 of the module comment: negative when `x` is the better crease. */
function compareCreases(x: Crease, y: Crease): number {
    if (x.flatSides !== y.flatSides) return y.flatSides - x.flatSides;
    if (x.size !== y.size) return y.size - x.size;
    if (x.moved !== y.moved) return x.moved - y.moved;
    if (x.len < y.len * (1 - TOLERANCES.foldCreaseRel)) return -1;
    if (y.len < x.len * (1 - TOLERANCES.foldCreaseRel)) return 1;
    return 0;
}

/**
 * The creases of one piece (indices into the face loop), or `null`.
 * `choice`, given for the face's whole loop only, picks its first crease
 * among the alternatives and reports how many there are.
 */
function foldPiece(
    piece: number[],
    flat: readonly { x: number; y: number }[],
    after: readonly Vector3[],
    linked: (i: number, j: number) => boolean,
    moves: readonly boolean[],
    choice?: { variant: number; count: number },
): Array<[number, number]> | null {
    if (piece.length <= 3 || isFlat(piece.map((i) => after[i]))) return [];
    const candidates: Crease[] = [];
    const k = piece.length;
    for (let a = 0; a < k; a++) {
        for (let b = a + 2; b < k; b++) {
            if (a === 0 && b === k - 1) continue;
            const i = piece[a];
            const j = piece[b];
            if (linked(i, j) || !isDiagonal(piece, a, b, flat)) continue;
            const left = piece.slice(a, b + 1);
            const right = [...piece.slice(b), ...piece.slice(0, a + 1)];
            const lFlat = isFlat(left.map((x) => after[x]));
            const rFlat = isFlat(right.map((x) => after[x]));
            candidates.push({
                a, b,
                flatSides: (lFlat ? 1 : 0) + (rFlat ? 1 : 0),
                size: Math.max(lFlat ? left.length : 0, rFlat ? right.length : 0),
                moved: (moves[i] ? 1 : 0) + (moves[j] ? 1 : 0),
                len: after[i].distanceToSquared(after[j]),
            });
        }
    }
    if (candidates.length === 0) return null;
    // A stable sort keeps loop order among equals (rule 5).
    candidates.sort(compareCreases);
    const alternatives = candidates.filter((c) => c.flatSides === candidates[0].flatSides && c.size === candidates[0].size);
    let best = candidates[0];
    if (choice) {
        choice.count = alternatives.length;
        best = alternatives[choice.variant % alternatives.length];
    }
    const left = piece.slice(best.a, best.b + 1);
    const right = [...piece.slice(best.b), ...piece.slice(0, best.a + 1)];
    const l = foldPiece(left, flat, after, linked, moves);
    const r = foldPiece(right, flat, after, linked, moves);
    if (!l || !r) return null;
    return [[piece[best.a], piece[best.b]], ...l, ...r];
}

/** Whether `points` share a plane, by the kernel's face-planarity band (ADR-083). */
function isFlat(points: readonly Vector3[]): boolean {
    if (points.length <= 3) return true;
    const n = newell(points);
    if (!(n.lengthSq() > 0)) return false;
    n.normalize();
    const band = facePlanarityBand(scaleFor(points), TOLERANCES.facePlanarity, TOLERANCES.facePlanarity);
    const c = n.dot(points[0]);
    for (const p of points) if (Math.abs(n.dot(p) - c) > band) return false;
    return true;
}

function newell(points: readonly Vector3[]): Vector3 {
    const n = new Vector3();
    for (let i = 0; i < points.length; i++) {
        const p = points[i];
        const q = points[(i + 1) % points.length];
        n.x += (p.y - q.y) * (p.z + q.z);
        n.y += (p.z - q.z) * (p.x + q.x);
        n.z += (p.x - q.x) * (p.y + q.y);
    }
    return n;
}

/** The loop in 2D coordinates of the plane with unit normal `n`, wound counter-clockwise. */
function project(points: readonly Vector3[], n: Vector3): Array<{ x: number; y: number }> {
    const u = Math.abs(n.x) < 0.9 ? new Vector3(1, 0, 0) : new Vector3(0, 1, 0);
    u.sub(n.clone().multiplyScalar(n.dot(u))).normalize();
    const w = n.clone().cross(u);
    return points.map((p) => ({ x: p.dot(u), y: p.dot(w) }));
}

function shareEdge(a: Vertex, b: Vertex, bound: number): boolean {
    for (const h of collectVertexRing(a, bound, 'FoldBend.shareEdge')) if (h.vertex === b) return true;
    return false;
}

/**
 * Whether piece corners `a` and `b` (positions in `piece`) see each other
 * inside the piece, in its plane before the edit.
 */
function isDiagonal(piece: readonly number[], a: number, b: number, flat: readonly { x: number; y: number }[]): boolean {
    const P = flat[piece[a]];
    const Q = flat[piece[b]];
    const dx = Q.x - P.x;
    const dy = Q.y - P.y;
    const len2 = dx * dx + dy * dy;
    if (!(len2 > 0)) return false;
    const eps = TOLERANCES.foldCreaseRel * len2;
    const k = piece.length;
    for (let m = 0; m < k; m++) {
        if (m === a || m === b) continue;
        // Through another corner.
        const R = flat[piece[m]];
        const cr = dx * (R.y - P.y) - dy * (R.x - P.x);
        const t = ((R.x - P.x) * dx + (R.y - P.y) * dy) / len2;
        if (Math.abs(cr) <= eps && t > 0 && t < 1) return false;
    }
    for (let m = 0; m < k; m++) {
        const m2 = (m + 1) % k;
        if (m === a || m === b || m2 === a || m2 === b) continue;
        if (segmentsCross(P, Q, flat[piece[m]], flat[piece[m2]])) return false;
    }
    // Inside: the midpoint is in the piece (even-odd).
    const mx = (P.x + Q.x) / 2;
    const my = (P.y + Q.y) / 2;
    let inside = false;
    for (let m = 0, l = k - 1; m < k; l = m++) {
        const A = flat[piece[m]];
        const B = flat[piece[l]];
        if ((A.y > my) !== (B.y > my) && mx < ((B.x - A.x) * (my - A.y)) / (B.y - A.y) + A.x) inside = !inside;
    }
    return inside;
}

function segmentsCross(
    p: { x: number; y: number }, q: { x: number; y: number },
    r: { x: number; y: number }, s: { x: number; y: number },
): boolean {
    const o = (a: { x: number; y: number }, b: { x: number; y: number }, c: { x: number; y: number }) =>
        (b.x - a.x) * (c.y - a.y) - (b.y - a.y) * (c.x - a.x);
    const d1 = o(r, s, p);
    const d2 = o(r, s, q);
    const d3 = o(p, q, r);
    const d4 = o(p, q, s);
    return ((d1 > 0 && d2 < 0) || (d1 < 0 && d2 > 0)) && ((d3 > 0 && d4 < 0) || (d3 < 0 && d4 > 0));
}
