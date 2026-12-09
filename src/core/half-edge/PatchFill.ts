/**
 * ADR-117 D3 and D6 — fill a frame of four existing edges with the most
 * buildable surface it admits, as a face on those edges, so the fill stays
 * joined to the faces beside it: flat when the frame is planar, the ruled
 * face when two opposite sides are straight, the translation surface when
 * opposite sides are translates, and otherwise the exact Coons patch of the
 * four curves (a `rational-bezier-bicubic-patch` face).
 *
 * The frame is a loop of four half-edges with no face (an opening in a
 * shell, or the free side of a sheet's boundary), threaded by `.next`.
 * The new face takes the loop as its outer loop, which runs
 * counter-clockwise about the face's normal, and the net is laid on it
 * the way `makeRationalBezierBicubicPatchFace` lays its own: the loop's
 * first half-edge is the `v = 0` side from `P₀₀`, the second the `u = 1`
 * side, the third the `v = 1` side walked back, the fourth the `u = 0`
 * side walked back. The edges keep their curves (a line, an arc, a
 * Bézier): the patch's sides are those curves exactly
 * (`CoonsPatch.coonsNet`).
 *
 * Refused, typed, with the mesh untouched: a loop that is not four
 * half-edges with no face, a side the fill does not take, sides that do
 * not meet, and a doubly curved frame whose Coons net has a weight that is
 * not positive.
 * @internal
 */
import { newEntityId } from './EntityId';
import type { Face, HalfEdge, HalfEdgeMesh } from './HalfEdgeMesh';
import { newFace } from './KernelJournal';
import { edgeStoresRadialRing, requireRadialEdgeOps } from './RadialRingCore';
import {
    coonsNet,
    frameClass,
    sideAsRationalCubic,
    splitCoonsFrame,
    translationNet,
    widerPair,
    type CoonsFrame,
    type CoonsNet,
    type CoonsRefusal,
    type CoonsSplit,
} from '../math/CoonsPatch';
import { makeQuadRuledSurface, type FaceSurface } from './FaceSurface';
import { registerPatchFillReconcile, type PatchFillBaseline, type PatchFillReconciliation } from './PatchFillRecord';
import type { Vector3 } from '../math/linear';
import type { EdgeCurve } from './EdgeCurve';

/**
 * Why a frame was not filled.
 * @internal
 */
export type PatchFillRefusal = CoonsRefusal | 'not-a-frame' | 'not-divisible' | 'no-nudge';

/**
 * ADR-117 D6 — the buildable class of a fill, the first row of the table
 * the frame admits: `planar` (a flat face, no patch), `ruled` (two straight
 * opposite sides: the ruled face between the other two, as Skin makes it),
 * `translation` (opposite sides translates: the translation surface, a
 * patch of planar-quad construction) or `doubly-curved` (the Coons patch).
 * @internal
 */
export type PatchFillClass = 'planar' | 'ruled' | 'translation' | 'doubly-curved';

/**
 * A filled frame: the new face and the class it was filled as.
 * @internal
 */
export interface PatchFillResult {
    face: Face;
    fill: PatchFillClass;
}

/**
 * Fill the faceless loop through `start` with the most buildable surface
 * its frame admits (ADR-117 D6).
 * @internal
 */
export function fillFrameWithPatch(mesh: HalfEdgeMesh, start: HalfEdge): PatchFillResult | PatchFillRefusal {
    const loop = frameLoopFrom(start);
    if (!loop) return 'not-a-frame';
    const filled = frameSurface(loop);
    if (typeof filled === 'string') return filled;
    const { fill, surface } = filled;
    const face = faceOverLoop(mesh, loop, surface);
    mesh.records.patchFills.set(face.id, { start: loop[0].id });
    return { face, fill };
}

/** A new face on the faceless `loop`, with `surface`. */
function faceOverLoop(mesh: HalfEdgeMesh, loop: HalfEdge[], surface: FaceSurface): Face {
    const face: Face = newFace({
        id: newEntityId(),
        outerLoop: loop[0],
        innerLoops: [],
        surface,
    });
    mesh.faces.set(face.id, face);
    for (const e of loop) e.face = face;
    // ADR-110 phase 3 — a free half of an edge with more than one use was
    // just given a face: its ring takes it.
    for (const e of loop) {
        if (edgeStoresRadialRing(e)) requireRadialEdgeOps('fillFrameWithPatch').resortEdgeRing(mesh, e);
    }
    mesh.reindexFace(face);
    return face;
}

/**
 * The faceless loop of four half-edges through `start`, threaded by
 * `.next`, or `null`.
 * @internal
 */
export function frameLoopFrom(start: HalfEdge): HalfEdge[] | null {
    const loop: HalfEdge[] = [];
    let h: HalfEdge | null = start;
    while (h && loop.length <= 4) {
        if (h.face !== null || !h.twin) return null;
        loop.push(h);
        h = h.next;
        if (h === start) break;
    }
    return h === start && loop.length === 4 ? loop : null;
}

/**
 * The surface the four-sided loop admits, by the D6 table, without
 * touching the mesh: what the Patch tool shows before commit.
 * @internal
 */
export function frameSurface(loop: HalfEdge[]): { fill: PatchFillClass; surface: FaceSurface } | PatchFillRefusal {
    const frame = loopFrame(loop);
    if (typeof frame === 'string') return frame;
    const ruled = makeQuadRuledSurface(loop);
    return frameFill(frame, ruled.kind === 'ruled' ? ruled : null);
}

/**
 * The four sides of a loop as a frame, in their parameter's direction:
 * the third and fourth half-edges walk theirs back.
 */
function loopFrame(loop: HalfEdge[]): CoonsFrame | CoonsRefusal {
    const origin = (e: HalfEdge) => e.twin!.vertex.position;
    const dest = (e: HalfEdge) => e.vertex.position;
    const sides = [
        sideAsRationalCubic(loop[0].curve, origin(loop[0]), dest(loop[0])),
        sideAsRationalCubic(loop[1].curve, origin(loop[1]), dest(loop[1])),
        sideAsRationalCubic(loop[2].curve, dest(loop[2]), origin(loop[2])),
        sideAsRationalCubic(loop[3].curve, dest(loop[3]), origin(loop[3])),
    ];
    for (const s of sides) if (typeof s === 'string') return s;
    const [bottom, right, top, left] = sides as Exclude<(typeof sides)[number], CoonsRefusal>[];
    return { bottom, right, top, left };
}

/**
 * The D6 table on a frame: `ruled` is the frame's ruled face when two of
 * its opposite sides are straight edges (told by the edges, so `null`
 * for a frame that has none, or is only planned).
 */
function frameFill(frame: CoonsFrame, ruled: FaceSurface | null): { fill: PatchFillClass; surface: FaceSurface } | PatchFillRefusal {
    // The Coons net first: the sides must meet at the corners whatever the
    // class. A weight that is not positive refuses only the Coons fill.
    const coons = coonsNet(frame);
    if (coons.kind === 'refused' && coons.reason !== 'weight-not-positive') return coons.reason;
    const geometric = frameClass(frame);
    if (geometric === 'planar') return { fill: 'planar', surface: { kind: 'planar' } };
    if (ruled) return { fill: 'ruled', surface: ruled };
    const fill = geometric === 'translation' ? 'translation' : 'doubly-curved';
    if (fill === 'doubly-curved' && coons.kind === 'refused') return coons.reason;
    const net: CoonsNet = coons.kind === 'net' && fill === 'doubly-curved' ? coons.net : translationNet(frame.bottom, frame.left);
    return { fill, surface: { kind: 'rational-bezier-bicubic-patch', controls: net.controls, weights: net.weights } };
}

// ─── The guided split (ADR-117 D2, option A; decision 2026-10-24) ──

/**
 * One piece of a divided frame, as planned: its class and surface.
 * @internal
 */
export interface PatchDivisionPiece {
    fill: PatchFillClass;
    surface: FaceSurface;
}

/**
 * ADR-117 D2 (option A) — a frame too deep for one patch, divided: the
 * pieces it fills as, and the dividers drawn across it (each an exact
 * edge from `from` to `to`, `CoonsPatch.splitCoonsFrame`; one today). Shown before
 * commit, with the mesh untouched.
 * @internal
 */
export interface PatchDivision {
    pieces: PatchDivisionPiece[];
    dividers: Array<{ curve: EdgeCurve; from: Vector3; to: Vector3 }>;
}

/**
 * The division of the frame through `start` (ADR-117 D2, option A), when
 * its Coons net has a weight that is not positive: the two widest
 * opposite sides split at their midpoints and joined by the arc through
 * those midpoints and the frame's Coons center, filling as two pieces. A
 * frame that fills as one piece gives `not-divisible`; one whose halves
 * still refuse gives that refusal. (A second division, across the arc,
 * was planned for a half that still refuses; no frame of arc sides needs
 * it: 4,000 random frames of arcs from 100° to 179°, corners off one
 * plane, all filled after one.)
 * @internal
 */
export function planFrameDivision(start: HalfEdge): PatchDivision | PatchFillRefusal {
    const loop = frameLoopFrom(start);
    if (!loop) return 'not-a-frame';
    const one = frameSurface(loop);
    if (one !== 'weight-not-positive') return typeof one === 'string' ? one : 'not-divisible';
    const frame = loopFrame(loop);
    if (typeof frame === 'string') return frame;
    const split = splitCoonsFrame(frame, widerPair(frame));
    if (typeof split === 'string') return split;
    const pieces: PatchDivisionPiece[] = [];
    for (const half of split.halves) {
        const r = frameFill(half, null);
        if (typeof r === 'string') return r;
        pieces.push(r);
    }
    return { pieces, dividers: [{ curve: split.divider, from: split.from, to: split.to }] };
}

/**
 * A divided fill (ADR-117 D2, option A): the faces, each with its class.
 * @internal
 */
export interface PatchDivisionResult {
    pieces: PatchFillResult[];
}

/**
 * Fill the frame through `start` divided as {@link planFrameDivision}
 * plans: the face over the opening is made, its sides split at their
 * midpoints (exact pieces, `splitEdge`), and the dividers drawn as edges
 * of the face (`splitFaceAlongCurve`); each piece then takes the surface
 * its four sides admit, and is a recorded fill (D4) of its own. A refusal
 * leaves the mesh as it was; the face beside a split side keeps its
 * surface, with one more vertex on its loop.
 * @internal
 */
export function fillFrameDivided(mesh: HalfEdgeMesh, start: HalfEdge): PatchDivisionResult | PatchFillRefusal {
    const plan = planFrameDivision(start);
    if (typeof plan === 'string') return plan;
    const loop = frameLoopFrom(start)!;
    const frame = loopFrame(loop) as CoonsFrame;
    const split = splitCoonsFrame(frame, widerPair(frame)) as CoonsSplit;
    const face = faceOverLoop(mesh, loop, { kind: 'planar' });
    const [iFrom, iTo] = split.pair === 'u' ? [0, 2] : [3, 1];
    const vFrom = mesh.splitEdge(loop[iFrom], split.from);
    const vTo = mesh.splitEdge(loop[iTo], split.to);
    const chord = mesh.splitFaceAlongCurve(face, vFrom, vTo, split.divider);
    const pieces: PatchFillResult[] = [];
    for (const h of [chord, chord.twin!]) {
        const sides: HalfEdge[] = [];
        let e: HalfEdge = h;
        do {
            sides.push(e);
            e = e.next!;
        } while (e !== h && sides.length <= 4);
        const r = h.face && sides.length === 4 ? frameSurface(sides) : 'not-a-frame';
        // The plan filled this piece from the same curves: a refusal here
        // is a fault, and the caller's command puts the mesh back.
        if (typeof r === 'string') throw new Error(`fillFrameDivided: a planned piece refuses (${r}).`);
        h.face!.surface = r.surface;
        mesh.reindexFace(h.face!);
        mesh.records.patchFills.set(h.face!.id, { start: sides[0].id });
        pieces.push({ face: h.face!, fill: r.fill });
    }
    return { pieces };
}

/**
 * ADR-117 D4 — regenerate each recorded fill whose frame the command
 * changed (`PatchFillRecord.ts`), with the class the frame now admits.
 */
function reconcilePatchFills(mesh: HalfEdgeMesh, baseline: PatchFillBaseline): PatchFillReconciliation[] {
    const out: PatchFillReconciliation[] = [];
    const demote = (id: string, reason: string) => {
        mesh.records.patchFills.delete(id);
        out.push({ id, outcome: 'demoted', reason });
    };
    for (const [id, rec] of [...mesh.records.patchFills]) {
        const before = baseline.get(id);
        if (!before) continue;
        const face = mesh.faces.get(id);
        const start = mesh.halfEdges.get(rec.start);
        if (!face || !start || start.face !== face) {
            demote(id, 'stale');
            continue;
        }
        const loop: HalfEdge[] = [];
        let h: HalfEdge | null = start;
        do {
            loop.push(h);
            h = h.next;
        } while (h && h !== start && loop.length <= 4);
        if (h !== start || loop.length !== 4 || face.innerLoops.length > 0) {
            demote(id, 'not-a-frame');
            continue;
        }
        const same = loop.every((e, k) => e.curve === before[2 * k] && e.vertex.position.equals(before[2 * k + 1] as Vector3));
        if (same) continue;
        const filled = frameSurface(loop);
        if (typeof filled === 'string') {
            demote(id, filled);
            continue;
        }
        face.surface = filled.surface;
        mesh.reindexFace(face);
        out.push({ id, outcome: 'refit' });
    }
    return out;
}
registerPatchFillReconcile(reconcilePatchFills);
