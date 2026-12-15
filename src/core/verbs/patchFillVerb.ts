/**
 * ADR-117 Phase 1 — the Patch fill as a headless verb, the `edgeIds` form
 * of the patch (the control-net form is `action.bicubicPatch`). Four edges of the mesh that bound an opening (a
 * loop of four half-edges with no face, threaded by `.next`) get the most
 * buildable surface their frame admits as one face on those edges (ADR-117
 * D6, `fillFrameWithPatch`), as one undo step. The Patch tool
 * (host code, ADR-117 Phase 4) commits through {@link patchStep},
 * the same fill in the same undo step. With `divide`, a frame too deep for
 * one patch is divided in two along an exact arc and filled as two
 * (ADR-117 D2, option A, `fillFrameDivided`).
 * @internal
 */
import { z } from 'zod';
import type { Vector3 } from '../math/linear';
import type { Face, HalfEdge, HalfEdgeMesh } from '../half-edge/HalfEdgeMesh';
import { sampleHalfEdgeUniform } from '../half-edge/EdgeTessellation';
import { SnapshotCommand } from '../commands/MeshCommands';
import type { CommandExecutor } from '../commands/Command';
import {
    fillFrameDivided,
    fillFrameWithPatch,
    frameLoopFrom,
    frameSurface,
    planFrameDivision,
    type PatchFillClass,
    type PatchFillRefusal,
    type PatchFillResult,
} from '../half-edge/PatchFill';
import type { EdgeCurve } from '../half-edge/EdgeCurve';
import { nudgeFrameAndFill, planFrameNudge, type PatchNudgeRow } from '../half-edge/PatchNudge';
import { pointOnArc } from '../math/ArcMath';
import { DEFAULT_FLAT_TOLERANCE, goreSplit } from '../analysis/StripSplit';
import { buildClassOf, buildClassOfFill, type BuildClass } from '../analysis/Buildability';
import { VerbOperandError, activeMesh, runMeshVerb, runVerb, type MeshVerbContext, type VerbOutcome, type VerbRunOptions } from './VerbCore';
import { PATCH_CODES } from './verbCodes';

/**
 * The operands of {@link patchFill}.
 * @internal
 */
export const patchFillParams = z.object({
    kind: z.literal('frame').optional().describe('Which form of `patch`: `frame`, fill the opening edges frame. Inferred from the fields when left out; required from 0.2.0.'),
    edgeIds: z
        .array(z.string().min(1))
        .length(4)
        .describe(
            "Four half-edge ids of the mesh (either half of each edge), the frame of an "
            + 'opening: the four edges must be the whole boundary of one hole or free sheet border, with no '
            + 'face on that side. Their curves (lines, Béziers, arcs below a half-turn) are kept exactly.',
        ),
    divide: z
        .boolean()
        .optional()
        .describe(
            'When the frame is too deep for one patch (`weight-not-positive`), divide it: split its two widest '
            + 'opposite edges at their midpoints, join the midpoints by an exact arc through the fill\'s center, and '
            + 'fill each half. Default false: such a frame is refused.',
        ),
    nudge: z
        .boolean()
        .optional()
        .describe(
            'Make the frame exactly the more buildable row it is close to before filling it: '
            + 'two nearly straight opposite edges straightened (a ruled face), or the far edge of each pair made the '
            + 'exact translate of the near one (a translation surface). No vertex moves. Refused (`no-nudge`) when '
            + 'the frame is near no better row.',
        ),
});

/**
 * The validated operands of {@link patchFill}.
 * @internal
 */
export type PatchFillParams = z.infer<typeof patchFillParams>;

/** The faceless loop of four half-edges that runs along exactly these edges. */
function frameLoop(mesh: HalfEdgeMesh, edgeIds: readonly string[]): HalfEdge | null {
    const halves = edgeIds.map((id) => mesh.halfEdges.get(id)!);
    const edgeKey = (h: HalfEdge): HalfEdge => (h.twin && h.twin.id < h.id ? h.twin : h);
    const wanted = new Set(halves.map(edgeKey));
    if (wanted.size !== 4) return null;
    const first = halves[0];
    for (const start of [first, first.twin]) {
        if (!start || start.face !== null) continue;
        const seen = new Set<HalfEdge>();
        let h: HalfEdge | null = start;
        for (let k = 0; k < 4 && h; k++) {
            if (h.face !== null) break;
            seen.add(edgeKey(h));
            h = h.next;
        }
        if (h === start && seen.size === 4 && [...wanted].every((e) => seen.has(e))) return start;
    }
    return null;
}

/**
 * What {@link patchFill} made: the new face, the class it was filled
 * as (`planar`, `ruled`, `translation` or `doubly-curved`, ADR-117 D6),
 * and how it is built (ADR-113 D3).
 * @internal
 */
export interface PatchFillValue {
    faceId: string;
    fill: PatchFillClass;
    /**
     * How the face is built (ADR-113 D3, shown before commit by ADR-117
     * D6): a `ruled` fill is `developable` (one bent sheet) or
     * `twisted-ruled` (strips); a `translation` fill is `doubly-curved`,
     * built from planar quads (ADR-016) rather than one sheet.
     */
    build: BuildClass | null;
    /**
     * For a `doubly-curved` fill, what it costs to build from rigid sheet
     * (D6): the fewest gores, each within the default 0.1 % strain
     * (ADR-098 `goreSplit`), and whether that count reaches it. Absent
     * for the other classes, and when the patch cannot be laid flat.
     */
    gores?: { count: number; withinTolerance: boolean };
    /**
     * A divided fill (`divide`, ADR-117 D2): every piece, the first of
     * which is also `faceId`, `fill` and `gores`.
     */
    pieces?: Array<Omit<PatchFillValue, 'pieces'>>;
    /** With `nudge`: the row it made exact, and the edges whose curves changed. */
    nudged?: { row: PatchNudgeRow; edgeIds: string[] };
}

/**
 * The faceless four-sided loop an edge bounds, from either of its
 * halves: where the Patch tool's one click lands. `null` when neither
 * side of the edge is the side of an open four-sided frame.
 * @internal
 */
export function patchFrameStart(h: HalfEdge): HalfEdge | null {
    for (const e of [h, h.twin]) if (e && frameLoopFrom(e)) return e;
    return null;
}

/**
 * The gores a doubly curved surface needs from rigid sheet at the default
 * 0.1 % strain (ADR-098), or `undefined` when it cannot be laid flat.
 */
function goresOf(face: Pick<Face, 'surface'>): PatchFillValue['gores'] {
    const split = goreSplit(face as Face, DEFAULT_FLAT_TOLERANCE);
    return split ? { count: split.gores.length, withinTolerance: split.withinTolerance } : undefined;
}

/**
 * ADR-117 D6 — what a fill of the frame through `start` would be, shown
 * before commit: its class and, when doubly curved, its gore count. The
 * mesh is not touched.
 * @internal
 */
export function previewPatchFill(start: HalfEdge): Omit<PatchFillValue, 'faceId'> | PatchFillRefusal | 'not-a-frame' {
    const loop = frameLoopFrom(start);
    if (!loop) return 'not-a-frame';
    const r = frameSurface(loop);
    if (typeof r === 'string') return r;
    const build = buildClassOfFill(r.surface);
    if (r.fill !== 'doubly-curved') return { fill: r.fill, build };
    const gores = goresOf(r);
    return { fill: r.fill, build, ...(gores ? { gores } : {}) };
}

/** A piece's value: its face, class and (doubly curved) gores. */
function pieceValue(mesh: HalfEdgeMesh, r: PatchFillResult): Omit<PatchFillValue, 'pieces'> {
    const gores = r.fill === 'doubly-curved' ? goresOf(r.face) : undefined;
    return { faceId: r.face.id, fill: r.fill, build: buildClassOf(mesh, r.face), ...(gores ? { gores } : {}) };
}

/**
 * Fill the frame through `start`; with `divide`, a frame too deep for one
 * patch in two pieces; with `nudge`, the frame first made exactly the
 * buildable row it is close to.
 */
function fillValue(mesh: HalfEdgeMesh, start: HalfEdge, divide: boolean, nudge = false): PatchFillValue | PatchFillRefusal {
    if (nudge) {
        const n = nudgeFrameAndFill(mesh, start);
        if (!n) return 'no-nudge';
        if (typeof n === 'string') return n;
        return { ...pieceValue(mesh, n), nudged: { row: n.nudge.row, edgeIds: n.nudge.edits.map((e) => e.edge.id) } };
    }
    const r = fillFrameWithPatch(mesh, start);
    if (r !== 'weight-not-positive' || !divide) return typeof r === 'string' ? r : pieceValue(mesh, r);
    const d = fillFrameDivided(mesh, start);
    if (typeof d === 'string') return d;
    const pieces = d.pieces.map((p) => pieceValue(mesh, p));
    return { ...pieces[0], pieces };
}

/**
 * ADR-117 D2 (option A) — what dividing a frame too deep for one patch
 * would make, shown before commit: each piece's class and gores, and the
 * divider along its curve (`samples` points, as segment pairs). The
 * mesh is not touched.
 * @internal
 */
export interface PatchDivisionPreview {
    pieces: Array<Omit<PatchFillValue, 'faceId' | 'pieces'>>;
    divider: Vector3[];
}

/** `samples` points along an edge curve from `from` to `to`, as segment pairs. */
function curveSegments(curve: EdgeCurve, from: Vector3, to: Vector3, samples: number): Vector3[] {
    const at = (t: number) => (curve.type === 'arc' ? pointOnArc(curve, t) : from.clone().lerp(to, t));
    const points: Vector3[] = [];
    for (let i = 0; i < samples; i++) points.push(at(i / samples), at((i + 1) / samples));
    return points;
}

/**
 * {@link PatchDivisionPreview} of the frame through `start`, or why it
 * has none (`not-divisible`: it fills as one piece).
 * @internal
 */
export function previewPatchDivision(start: HalfEdge, samples: number): PatchDivisionPreview | PatchFillRefusal {
    const plan = planFrameDivision(start);
    if (typeof plan === 'string') return plan;
    return {
        pieces: plan.pieces.map((p) => {
            const gores = p.fill === 'doubly-curved' ? goresOf(p) : undefined;
            return { fill: p.fill, build: buildClassOfFill(p.surface), ...(gores ? { gores } : {}) };
        }),
        divider: plan.dividers.flatMap((d) => curveSegments(d.curve, d.from, d.to, samples)),
    };
}

/**
 * ADR-117 D6 "Nudge" — the nudge offered for a frame, shown before
 * commit: the row it makes exact, the fill the frame then takes (class,
 * build, gores), how far the farthest changed point moves, and the
 * changed sides along their new curves (`samples` points each, as
 * segment pairs). The mesh is not changed.
 * @internal
 */
export interface PatchNudgePreview {
    row: PatchNudgeRow;
    value: Omit<PatchFillValue, 'faceId' | 'pieces' | 'nudged'>;
    moves: number;
    sides: Vector3[];
}

/**
 * {@link PatchNudgePreview} of the frame through `start`, or `null` when
 * no nudge is offered.
 * @internal
 */
export function previewPatchNudge(mesh: HalfEdgeMesh, start: HalfEdge, samples: number): PatchNudgePreview | null {
    const plan = planFrameNudge(mesh, start);
    if (!plan) return null;
    const gores = plan.fill === 'doubly-curved' ? goresOf(plan) : undefined;
    return {
        row: plan.row,
        value: { fill: plan.fill, build: buildClassOfFill(plan.surface), ...(gores ? { gores } : {}) },
        moves: plan.moves,
        sides: plan.edits.flatMap((e) => curveSegments(e.curve, e.edge.twin!.vertex.position, e.edge.vertex.position, samples)),
    };
}

/**
 * The one sentence each refusal shows the user.
 * @internal
 */
export const PATCH_REFUSAL_MESSAGE: Readonly<Record<PatchFillRefusal | 'not-a-frame', string>> = {
    'not-a-frame': 'Patch: give an edge of an opening with four sides.',
    'unsupported-side': 'Patch: a side of this frame is a curve the fill does not take.',
    'arc-too-wide': 'Patch: an arc side turns a half-turn or more.',
    'corners-do-not-meet': 'Patch: the four sides do not meet at their corners.',
    'weight-not-positive': 'Patch: this frame is too deep for one patch, even divided in two. Draw edges across it and fill each part.',
    'not-divisible': 'Patch: this frame fills as one patch; there is nothing to divide.',
    'no-nudge': 'Patch: this frame is not close to a more buildable frame.',
};

/** @internal */
export interface PatchStepResult {
    readonly committed: boolean;
    readonly value?: PatchFillValue;
    readonly refusal?: PatchFillRefusal | 'not-a-frame';
}

/**
 * Fill the frame through `start` as one undo step (`Patch`); with
 * `divide`, a frame too deep for one patch is divided and filled in two
 * in that step. A refused frame throws inside the command, so nothing is
 * pushed.
 */
function patchStep(commandManager: CommandExecutor, mesh: HalfEdgeMesh, start: HalfEdge, divide: boolean, nudge: boolean): PatchStepResult {
    const made: { value?: PatchFillValue; refusal?: PatchFillRefusal } = {};
    const command = new SnapshotCommand(mesh, () => {
        const r = fillValue(mesh, start, divide, nudge);
        if (typeof r === 'string') {
            made.refusal = r;
            throw new VerbOperandError(PATCH_REFUSAL_MESSAGE[r], r);
        }
        made.value = r;
    }, 'Patch');
    const committed = commandManager.execute(command) && !!made.value && mesh.faces.has(made.value.faceId);
    return committed ? { committed, value: made.value } : { committed: false, refusal: made.refusal ?? 'not-a-frame' };
}

// ── The Patch tool's side of the seam (ADR-117 Phase 4): ids and plain
// values only, so host code names no half-edge type. A frame is
// named by the id of the faceless half-edge its net starts on.

function halfEdgeMeshOf(geometry: { type: string }): HalfEdgeMesh | null {
    return geometry.type === 'half-edge' ? (geometry as HalfEdgeMesh) : null;
}

/**
 * The frame a pick lands on: the first of `ids` that names a half-edge,
 * else the edge at `position`. `frame` is the frame's id when that edge
 * bounds an open frame of four sides, else `null` (`edge` says whether an
 * edge was hit at all).
 * @internal
 */
export function patchFrameAtPick(
    geometry: { type: string },
    ids: readonly (string | undefined)[],
    position: Vector3,
): { frame: string | null; edge: boolean } {
    const mesh = halfEdgeMeshOf(geometry);
    if (!mesh) return { frame: null, edge: false };
    let edge: HalfEdge | null = null;
    for (const id of ids) if (!edge && id) edge = mesh.halfEdges.get(id) ?? null;
    edge ??= mesh.findEdgeAtPoint(position);
    if (!edge) return { frame: null, edge: false };
    return { frame: patchFrameStart(edge)?.id ?? null, edge: true };
}

/**
 * The frame whose four edges are exactly these (either half of each), or `null`.
 * @internal
 */
export function patchFrameOfEdges(geometry: { type: string }, edgeIds: readonly string[]): string | null {
    const mesh = halfEdgeMeshOf(geometry);
    if (!mesh || edgeIds.length !== 4) return null;
    const halves = edgeIds.map((id) => mesh.halfEdges.get(id));
    if (halves.some((h) => !h)) return null;
    return frameLoop(mesh, edgeIds)?.id ?? null;
}

/**
 * What changes the hovered frame's preview: its sides' ends and curves.
 * `null` when `frame` is no longer an open frame.
 * @internal
 */
export function patchFrameKey(geometry: { type: string }, frame: string): string | null {
    const start = halfEdgeMeshOf(geometry)?.halfEdges.get(frame);
    const loop = start ? frameLoopFrom(start) : null;
    return loop ? loop.map((h) => `${h.id}:${h.vertex.position.toArray().join(',')}:${h.curve.type}`).join('|') : null;
}

/**
 * {@link previewPatchNudge} by frame id.
 * @internal
 */
export function previewPatchFrameNudge(geometry: { type: string }, frame: string, samples: number): PatchNudgePreview | null {
    const mesh = halfEdgeMeshOf(geometry);
    const start = mesh?.halfEdges.get(frame);
    return mesh && start ? previewPatchNudge(mesh, start, samples) : null;
}

/**
 * {@link previewPatchDivision} by frame id.
 * @internal
 */
export function previewPatchFrameDivision(geometry: { type: string }, frame: string, samples: number): ReturnType<typeof previewPatchDivision> {
    const start = halfEdgeMeshOf(geometry)?.halfEdges.get(frame);
    return start ? previewPatchDivision(start, samples) : 'not-a-frame';
}

/**
 * {@link previewPatchFill} by frame id.
 * @internal
 */
export function previewPatchFrame(geometry: { type: string }, frame: string): ReturnType<typeof previewPatchFill> {
    const start = halfEdgeMeshOf(geometry)?.halfEdges.get(frame);
    return start ? previewPatchFill(start) : 'not-a-frame';
}

/**
 * The frame's four sides along their curves, `samples` points each, as
 * segment pairs: the highlight the tool draws.
 * @internal
 */
export function patchFrameOutline(geometry: { type: string }, frame: string, samples: number): Vector3[] | null {
    const mesh = halfEdgeMeshOf(geometry);
    const start = mesh?.halfEdges.get(frame);
    const loop = start ? frameLoopFrom(start) : null;
    if (!mesh || !loop) return null;
    const points: Vector3[] = [];
    for (const h of loop) {
        const side = sampleHalfEdgeUniform(h, samples, mesh);
        for (let i = 0; i + 1 < side.length; i++) points.push(side[i], side[i + 1]);
    }
    return points;
}

/**
 * Fill the frame `frame` as one undo step (`Patch`): the commit the Patch
 * tool runs, the same fill as {@link patchFill} (with `divide` and
 * `nudge`, its options of those names).
 * @internal
 */
export function patchFrameStep(
    commandManager: CommandExecutor,
    geometry: { type: string },
    frame: string,
    opts: { divide?: boolean; nudge?: boolean } = {},
): PatchStepResult {
    const mesh = halfEdgeMeshOf(geometry);
    const start = mesh?.halfEdges.get(frame);
    return mesh && start
        ? patchStep(commandManager, mesh, start, opts.divide ?? false, opts.nudge ?? false)
        : { committed: false, refusal: 'not-a-frame' };
}

/**
 * Fill the frame of `edgeIds`, as one undo step (`Patch`). Refusals: `unknown-edge`
 * (an id that is not a half-edge of the edited mesh), `not-a-frame` (the
 * four edges are not the whole faceless boundary of one opening), and
 * the net's own: `unsupported-side`, `arc-too-wide`,
 * `corners-do-not-meet`, `weight-not-positive` (a doubly curved frame
 * too deep for one patch, ADR-117 D2: pass `divide` to fill it in two,
 * `pieces` in the value).
 * @internal
 */
export function patchFill(ctx: MeshVerbContext, params: PatchFillParams, run?: VerbRunOptions): VerbOutcome<PatchFillValue, typeof PATCH_CODES> {
    let mesh: HalfEdgeMesh;
    try {
        mesh = activeMesh(ctx);
    } catch (error) {
        return runVerb(ctx, { name: 'Patch', codes: PATCH_CODES, body: (): { committed: boolean; value?: PatchFillValue } => { throw error; } }, run);
    }
    return runMeshVerb(ctx, {
        name: 'Patch',
        codes: PATCH_CODES,
        mesh,
        check: () => {
            for (const id of params.edgeIds) {
                if (!mesh.halfEdges.has(id)) throw new VerbOperandError(`There is no edge ${id} in the mesh.`, 'unknown-edge');
            }
            if (!frameLoop(mesh, params.edgeIds)) {
                throw new VerbOperandError('The four edges are not the whole open boundary of one opening.', 'not-a-frame');
            }
        },
        mutate: (m): PatchFillValue => {
            // Read again inside the step: the snapshot's mesh is the one checked.
            const start = frameLoop(m, params.edgeIds);
            if (!start) {
                throw new VerbOperandError('The four edges are not the whole open boundary of one opening.', 'not-a-frame');
            }
            const r = fillValue(m, start, params.divide ?? false, params.nudge ?? false);
            if (typeof r === 'string') throw new VerbOperandError(`The frame has no fill: ${r}.`, r);
            return r;
        },
    }, run);
}
