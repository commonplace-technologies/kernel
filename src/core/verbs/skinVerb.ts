/**
 * Skin as a core verb (ADR-027): one ruled face
 * spanning two edges, `railA → ruling1 → railB → ruling0`, through
 * `HalfEdgeMesh.loftBetweenEdges`. The operands are two edge ids instead
 * of the store's selection or two clicks.
 *
 * {@link skinStep} is the one undo step; the Skin tool's commit runs it
 * too, so the gesture and a headless call build the same model. The verb
 * then imprints as the tool does (ADR-108 D8, a self-crossing named with
 * {@link SKIN_SELF_CROSSING_HINT}).
 *
 * The rail predicates ({@link boundarySideOf}, {@link orientRailB}) live
 * here so core needs nothing from the tool; host code
 * re-exports them.
 * @internal
 */
import { z } from 'zod';
import { SnapshotCommand } from '../commands/MeshCommands';
import type { CommandExecutor } from '../commands/Command';
import type { Face, HalfEdge, HalfEdgeMesh } from '../half-edge/HalfEdgeMesh';
import { edgeOf, loadRadialRing, radialEdgeOpsOrNull } from '../half-edge/RadialRingCore';
import { VerbOperandError, activeMesh, runVerb, type MeshVerbContext, type VerbOutcome, type VerbRunOptions } from './VerbCore';
import { SKIN_CODES } from './verbCodes';
import { loadPaperCheck, notPaper, notPaperNotice } from './paperNotice';
import { operand } from '../deprecatedNames';
// Registers the face builders `HalfEdgeMesh`'s facade calls (`CurvedSurfaceBuildersCore.ts`).
import '../half-edge/CurvedSurfaceBuilders';

/**
 * The undo entry's name, in the app and headlessly.
 * @internal
 */
export const SKIN_NAME = 'Skin';

/**
 * ADR-108 Layer 4 — what to change when a skin crosses itself (two of its
 * straight lines meet: the two edges run in ways that make them cross).
 * @internal
 */
export const SKIN_SELF_CROSSING_HINT =
    'Skin edges that do not wind round each other, or split one edge and skin the parts.';

/**
 * What the kernel's refusal of a rail pair reads as (the Skin tool's
 * footer error, and the verb's `skin-rejected` message).
 * @internal
 */
export const SKIN_REJECTED_MESSAGE =
    'Skin: these two edges can\'t be spanned. Pick two open edges that do not ' +
    'already share a face or a corner, with no face where the skin would lie.';

/**
 * The side of a half-edge pair Skin builds on, as `loftBetweenEdges` takes
 * it: the boundary side (`face === null`) when there is one. A click on
 * the filled-in side of an edge with one face, or a selection id naming
 * that side, resolves to the twin. An edge with a face on BOTH sides (an
 * edge of a closed shell) has no free side; since ADR-110 phase 4 (decision
 *  2026-10-15) the skin takes a new use of it instead
 * (`loftBetweenEdges`), so the half as given is returned. `null` only
 * for a half-edge with no twin.
 *
 * The one rail predicate for Skin: the click picks, the selection
 * resolver (`resolveSkinOperands`) and the verb all go through it.
 * @internal
 */
export function boundarySideOf(edge: HalfEdge): HalfEdge | null {
    if (!edge.twin) return null;
    if (edge.face === null) return edge;
    if (edge.twin.face === null) return edge.twin;
    return edge;
}

/**
 * Choose which side of rail B to skin from so the rulings do not cross.
 *
 * `loftBetweenEdges` walks `railA → ruling1 → railB → ruling0`: rail A
 * runs u = 0 → 1 and rail B u = 1 → 0, so the two rails must be
 * ANTI-parallel for an untwisted quad; hand it two rails pointing the
 * same way and the rulings form a bow-tie. When rail B is a free wire
 * (boundary on BOTH sides) either half-edge is a legal rail and the
 * choice is the tool's: this takes the side whose two rulings —
 * `A.dest → B.origin` and `B.dest → A.origin` — are shortest in total,
 * which is the uncrossed pairing. When only one side of B is boundary
 * there is no choice and it is returned as given. Rail A is never
 * reoriented (its direction is the person's, from the click or the
 * selection); only B is aligned to it. Both the click path and the
 * selection path go through this, so which twin the host's snapping or
 * the ambient selection happened to store no longer decides the shape.
 * @internal
 */
export function orientRailB(railA: HalfEdge, railB: HalfEdge): HalfEdge {
    const alt = railB.twin;
    // A choice exists when both halves are free (a wire) or both carry a
    // face (an edge with no free side, which the skin takes a new use of,
    // ADR-110 phase 4); with one free half, that half is the rail.
    if (!alt || (alt.face === null) !== (railB.face === null)) return railB;
    const aOrigin = railA.twin?.vertex.position;
    const aDest = railA.vertex.position;
    if (!aOrigin) return railB;
    const rulings = (b: HalfEdge): number => {
        const bOrigin = b.twin!.vertex.position;
        const bDest = b.vertex.position;
        return aDest.distanceTo(bOrigin) + bDest.distanceTo(aOrigin);
    };
    return rulings(alt) < rulings(railB) ? alt : railB;
}

/**
 * What {@link skinStep} did.
 * @internal
 */
export interface SkinStepResult {
    committed: boolean;
    /** The ruled face, when it committed. */
    face?: Face;
    /** The undo step, when it committed (the imprint's subject). */
    command?: SnapshotCommand;
    /**
     * The kernel built no face (it returned `null` or threw); the command
     * was rolled back and nothing is on the undo stack.
     */
    rejected: boolean;
}

/**
 * Skin between rails `railA` and `railBAsPicked` as ONE
 * {@link SnapshotCommand} named `Skin`, through the W13 gate. Rail B is
 * first aligned anti-parallel to rail A where it is free to be
 * ({@link orientRailB}), so the quad is never a bow-tie. A pair the
 * kernel refuses (`loftBetweenEdges` returns `null`) throws inside the
 * command — a `skin-rejected` {@link VerbOperandError} — so the snapshot
 * rolls back and no empty step is pushed.
 * @internal
 */
export function skinStep(
    commandManager: CommandExecutor,
    mesh: HalfEdgeMesh,
    railA: HalfEdge,
    railBAsPicked: HalfEdge,
): SkinStepResult {
    const railB = orientRailB(railA, railBAsPicked);
    const made = { face: null as Face | null };
    const command = new SnapshotCommand(mesh, () => {
        try {
            made.face = mesh.loftBetweenEdges(railA, railB);
        } catch (error) {
            // A new use of an edge that would overlap a face already on it
            // (or whose curve is not the edge's) is the kernel refusing
            // the pair, as a `null` is: `skin-rejected`, not a throw.
            const ops = radialEdgeOpsOrNull();
            if (ops && error instanceof ops.EdgeUseRejection) throw new VerbOperandError(SKIN_REJECTED_MESSAGE, 'skin-rejected');
            throw error;
        }
        if (!made.face) throw new VerbOperandError(SKIN_REJECTED_MESSAGE, 'skin-rejected');
    }, SKIN_NAME);
    const committed = commandManager.execute(command);
    // The face only counts if the command that made it stayed (a refused
    // command is rolled back, and the face with it).
    const face = committed && made.face && mesh.faces.has(made.face.id) ? made.face : null;
    if (!face) {
        const refusal = commandManager.lastRefusal();
        return { committed: false, rejected: refusal?.kind === 'threw' };
    }
    return { committed: true, face, command, rejected: false };
}

/**
 * The operands of {@link skin}.
 * @internal
 */
export const skinParams = (() => {
    const first = z
        .string()
        .min(1)
        .describe(
            "A half-edge id (either half) of the mesh: the first rail. Its free side is "
            + "used; an edge with a face on both sides takes a new use. The first rail's direction is the skin's.",
        );
    const second = z
        .string()
        .min(1)
        .describe(
            'A half-edge id (either half) of a different edge: the second rail, turned to run against '
            + 'the first so the rulings do not cross.',
        );
    return z.union([
        z.object({ firstRailEdgeId: first, secondRailEdgeId: second }),
        z.object({
            railAId: first.describe('The earlier name of firstRailEdgeId, read until 0.2.0.'),
            railBId: second.describe('The earlier name of secondRailEdgeId, read until 0.2.0.'),
        }),
    ]);
})();

/**
 * The validated operands of {@link skin}.
 * @internal
 */
export type SkinParams = z.infer<typeof skinParams>;

/**
 * Skin one ruled face between two edges of the mesh, as one undo
 * step, and imprint it as the tool does. The value is the face's id.
 * Refusals: `unknown-edge`, `same-edge` (both ids name one edge), and
 * `skin-rejected` (the kernel refused the pair: they already share a
 * face or a corner, a ruling meets an edge already there, the skin would
 * lie over a face or pass through the solid's surface, the two edges lie
 * on one line, or a rail has no side to build on).
 * @internal
 */
export function skin(ctx: MeshVerbContext, params: SkinParams, run?: VerbRunOptions): VerbOutcome<{ faceId: string }, typeof SKIN_CODES> {
    let mesh: HalfEdgeMesh | undefined;
    try { mesh = activeMesh(ctx); } catch { mesh = undefined; }
    return runVerb(ctx, {
        name: SKIN_NAME,
        codes: SKIN_CODES,
        mesh,
        // An edge with a face on both sides takes a new use (ADR-110 phase
        // 4), which needs the radial-edge operations (the tool warms them).
        load: [loadRadialRing, loadPaperCheck],
        imprint: { kind: 'drawn', selfCrossing: { hint: SKIN_SELF_CROSSING_HINT } },
        check: () => {
            const m = mesh ?? activeMesh(ctx);
            const rail = (id: string): HalfEdge => {
                const he = m.halfEdges.get(id);
                const side = he ? boundarySideOf(he) : null;
                if (!side) throw new VerbOperandError(`There is no edge ${id} in the mesh.`, 'unknown-edge');
                return side;
            };
            const railA = rail(operand(params, 'firstRailEdgeId', 'railAId'));
            const railB = rail(operand(params, 'secondRailEdgeId', 'railBId'));
            if (edgeOf(railA) === edgeOf(railB)) {
                throw new VerbOperandError('Skin: the two rails are the same edge; pick two different edges.', 'same-edge');
            }
            return { m, railA, railB };
        },
        body: (notify, { m, railA, railB }) => {
            const step = skinStep(ctx.commandManager, m, railA, railB);
            if (!step.committed || !step.face) return { committed: false };
            // Two skew rails make a twisted face on purpose (§6 rule 1: say so).
            if (notPaper(m, [step.face]).length > 0) notify(notPaperNotice('skin.not-developable', 'Skin', 1));
            return { committed: true, value: { faceId: step.face.id } };
        },
    }, run);
}

/**
 * What the ambient selection resolves to for Skin (ADR-095 D3):
 * exactly two boundary edges → `complete`; one → `partial` (pick the
 * second); anything else → `none`, with the reason the hint names.
 * @internal
 */
export type SkinResolution =
    | { kind: 'complete'; railA: HalfEdge; railB: HalfEdge }
    | { kind: 'partial'; railA: HalfEdge }
    | { kind: 'none'; reason: 'empty' | 'too-many' };

/**
 * ADR-095 D2 — the pure Skin resolver: `(mesh, selection) → operands |
 * partial | none`. Reads only the half-edge ids in the selection (faces,
 * vertices and `inst:` ids are other verbs' operands and are ignored —
 * types disambiguate), takes each one's boundary side via
 * {@link boundarySideOf}, and counts DISTINCT edges: an edge selected by
 * both of its half-edge ids is one rail. Rails are returned in selection
 * insertion order, so rail A is the edge the user selected first.
 *
 * `reason` on `none`: `'empty'` — no edge at all in the selection;
 * `'too-many'` — more than two edges. An edge shared by two faces is a
 * rail like any other since ADR-110 phase 4 (the skin takes a new use of
 * it); it used to decline the selection (`'no-boundary-edge'`).
 *
 * Framework-free so a later single Surface verb (ADR-089) can dispatch
 * over it without a tool instance.
 * @internal
 */
export function resolveSkinOperands(
    mesh: HalfEdgeMesh,
    selection: ReadonlySet<string>,
): SkinResolution {
    const rails: HalfEdge[] = [];
    const seen = new Set<string>();
    for (const id of selection) {
        const he = mesh.halfEdges.get(id);
        if (!he) continue;
        const boundary = boundarySideOf(he);
        if (!boundary) continue;
        // One undirected edge, whichever of its ids was selected (`edgeOf`,
        // ADR-110 phase 2).
        const key = edgeOf(boundary).id;
        if (seen.has(key)) continue;
        seen.add(key);
        rails.push(boundary);
    }
    if (rails.length === 2) return { kind: 'complete', railA: rails[0], railB: rails[1] };
    if (rails.length === 1) return { kind: 'partial', railA: rails[0] };
    if (rails.length > 2) return { kind: 'none', reason: 'too-many' };
    return { kind: 'none', reason: 'empty' };
}
