/**
 * Loft as a core verb (ADR-027): a closed solid from a
 * source profile face to one target profile (`loftFaceToProfile`, with
 * the Phase L2 resampling for unequal corner counts), through a chain of
 * profiles (`loftFaceThroughProfiles`), or along guide rails
 * (`loftAlongRails`). The target profiles are consumed; the source is the
 * solid's bottom cap.
 *
 * {@link loftStep} is the one undo step; the Loft tool's commits run it
 * too, so the gesture and a headless call build the same model. The
 * targets are built in `LoftTargets.ts` and the rails read in
 * `LoftRailChain.ts`. The verb imprints as the tool does.
 * @internal
 */
import type { Vector3 } from '../math/linear';
import { z } from 'zod';
import { SnapshotCommand } from '../commands/MeshCommands';
import type { CommandExecutor } from '../commands/Command';
import type { EdgeCurve } from '../half-edge/EdgeCurve';
import type { Face, HalfEdgeMesh, Vertex } from '../half-edge/HalfEdgeMesh';
import { loftFaceThroughProfiles, loftFaceToProfile } from '../half-edge/Loft';
import { LOFT_RAIL_REFUSAL, LoftRailRefusal, loftAlongRails } from '../half-edge/LoftRails';
import { loftRailInputs, loftRailsInSelection } from '../half-edge/LoftRailChain';
import {
    LOFT_CURVED_UNPAIRED,
    LoftCorrespondenceError,
    buildLoftTargetPositions,
    buildLoftTargetPositionsBySampling,
    loftFaceHasCurvedEdge,
    nearestLoftCornerIndex,
    pairedLoftTargetCurves,
    resolveLoftOperands,
    upsampleLoftSourceFace,
    type LoftResolution,
    type LoftTargets,
} from '../half-edge/LoftTargets';
import { recordLoftResamples } from '../half-edge/RecordLoftResample';
import { loadDevelopedArcEvaluator } from '../half-edge/DevelopedArcCore';
import { loadPaperCheck, newFacesNotPaper, notPaperNotice } from './paperNotice';
import { VerbOperandError, activeMesh, runVerb, type MeshVerbContext, type VerbOutcome, type VerbRunOptions } from './VerbCore';
import { LOFT_CODES } from './verbCodes';

/**
 * The undo entry's name, in the app and headlessly.
 * @internal
 */
export const LOFT_NAME = 'Loft';

/**
 * ADR-108 Layer 4 — what to change when a loft crosses itself (its corners
 * pair up so that the strips between them run through each other).
 * @internal
 */
export const LOFT_SELF_CROSSING_HINT =
    'Loft between profiles whose corners run the same way round, or add a profile between them.';

/**
 * ADR-027 L4 — what a loft along rails says when it has walls it could
 * not carry exactly (`LoftRailPlan.faceted`).
 * @internal
 */
export const LOFT_RAIL_FACETED_NOTICE =
    'Loft: the rail is exact, but the walls beside it are faceted at 15° — an arc or ellipse rail is followed exactly only when the profiles are the same shape along it.';

/**
 * What {@link loftStep} lofts: the source profile, the target profile(s)
 * in order, the anchors that fix the corner correspondence, and the
 * guide rails.
 * @internal
 */
export interface LoftStepOperands {
    /** The source profile: kept as the solid's bottom cap. */
    sourceFaceId: string;
    /** One target: the pairwise loft. Two or more: the chain, in this order. */
    targetFaceIds: readonly string[];
    /** The source corner nearest this point anchors the correspondence. */
    sourceAnchor: Vector3;
    /**
     * Pairwise only: the target corner nearest this point pairs with the
     * source anchor. Default: the source anchor carried with the profiles'
     * centers ({@link alongsideAnchor}, the least-twist pairing). A chain
     * anchors each profile so, from the one before.
     */
    targetAnchor?: Vector3;
    /**
     * Guide rails as half-edge ids, each chain oriented from the source
     * ({@link loftRailsInSelection}). The first rail fixes the
     * correspondence: its ends pair.
     */
    rails?: readonly (readonly string[])[];
}

/**
 * Why {@link loftStep} did not commit, when the loft itself refused (not
 * the gate). `message` is the line the tool shows after `Loft failed: `.
 * @internal
 */
export interface LoftStepError {
    /**
     * `unknown-face`, `curved-unpaired`, `degenerate-profile`,
     * `uncorrespondable-profiles`, a rail refusal (`rail-misses-profile`,
     * `rail-curve-kind`, `rails-share-corner`), or `kernel-rejected`.
     */
    code: string;
    message: string;
}

/**
 * What {@link loftStep} did.
 * @internal
 */
export interface LoftStepResult {
    committed: boolean;
    /** The undo step, when it committed (the imprint's subject). */
    command?: SnapshotCommand;
    /** Rail intervals whose walls are faceted ({@link LOFT_RAIL_FACETED_NOTICE}). */
    faceted: number;
    /** Why the loft refused; absent when it committed or the gate refused it. */
    error?: LoftStepError;
}

function codeOf(err: unknown): string {
    if (err instanceof LoftRailRefusal) return err.code;
    if (err instanceof LoftCorrespondenceError) return 'uncorrespondable-profiles';
    return 'kernel-rejected';
}

/**
 * Loft as ONE {@link SnapshotCommand} named `Loft`, through the W13 gate:
 * the Phase L2 source densify (when the source has fewer corners), the
 * loft (pairwise, chain or along rails), the ADR-091 band-4 resample
 * records, and the consumption of every target profile (its face and its
 * boundary vertices). A throw anywhere rolls the whole step back.
 *
 * Operand checks (a profile that fails the predicate, the same face
 * twice, rails that are not rails) are the caller's; this step refuses a
 * curved profile that does not pair edge for edge before anything runs.
 * @internal
 */
export function loftStep(
    commandManager: CommandExecutor,
    mesh: HalfEdgeMesh,
    operands: LoftStepOperands,
): LoftStepResult {
    const { sourceFaceId, targetFaceIds } = operands;
    const rails = operands.rails ?? [];
    const sourceStart = mesh.faces.get(sourceFaceId);
    const targets = targetFaceIds.map((id) => mesh.faces.get(id));
    if (!sourceStart || targets.length === 0 || targets.some((t) => !t)) {
        return { committed: false, faceted: 0, error: { code: 'unknown-face', message: 'source profile no longer exists' } };
    }
    return targets.length === 1
        ? pairwiseStep(commandManager, mesh, sourceStart, targets[0]!, operands, rails)
        : chainStep(commandManager, mesh, sourceStart, targets as Face[], operands, rails);
}

/**
 * `anchor` (a corner of the profile `from`) carried to the profile `to`
 * by the move between their centers (corner averages): the target corner
 * nearest it is the one in the same place on its own profile. Nearest in
 * world space instead pairs a corner with the far side of a profile set
 * off to one side (verb fuzz, 2026-11-19: a narrow bottom and a wide top
 * beside it paired half a turn round, every side a bow tie).
 */
function alongsideAnchor(anchor: Vector3, from: readonly Vertex[], to: readonly Vertex[]): Vector3 {
    const center = (vs: readonly Vertex[]): Vector3 =>
        vs.reduce((c, v) => c.add(v.position), anchor.clone().set(0, 0, 0)).divideScalar(Math.max(vs.length, 1));
    return anchor.clone().sub(center(from)).add(center(to));
}

/** The pairwise loft: `loftFaceToProfile` (or `loftAlongRails`) with the Phase L2 resampling. */
function pairwiseStep(
    commandManager: CommandExecutor,
    mesh: HalfEdgeMesh,
    sourceStart: Face,
    targetFace: Face,
    operands: LoftStepOperands,
    rails: readonly (readonly string[])[],
): LoftStepResult {
    let sourceAnchor = operands.sourceAnchor.clone();
    let targetAnchor = operands.targetAnchor?.clone()
        ?? alongsideAnchor(operands.sourceAnchor, mesh.getFaceVertices(sourceStart), mesh.getFaceVertices(targetFace));
    if (rails.length > 0) {
        // The first rail fixes the correspondence: its ends pair.
        const chain = rails[0].map((id) => mesh.halfEdges.get(id)!);
        sourceAnchor = chain[0].twin!.vertex.position.clone();
        targetAnchor = chain[chain.length - 1].vertex.position.clone();
    }
    const S = mesh.getFaceVertices(sourceStart).length;
    const T = mesh.getFaceVertices(targetFace).length;

    // A curved profile edge is lofted exact, edge
    // to its paired edge, so the profiles must pair edge for edge.
    const curved = loftFaceHasCurvedEdge(mesh, sourceStart) || loftFaceHasCurvedEdge(mesh, targetFace);
    if (curved && (S !== T || rails.length > 0)) {
        return { committed: false, faceted: 0, error: { code: 'curved-unpaired', message: LOFT_CURVED_UNPAIRED } };
    }

    // Phase L2 auto-correspondence. The anchors are world positions,
    // re-resolved to indices on the live loop inside the body, so they
    // stay stable across the `S < T` source re-walk (no inserted vertex is
    // ever nearer an anchor than the anchored corner itself).
    const buildPositions = (m: HalfEdgeMesh, srcFace: Face): Vector3[] | LoftTargets | null => {
        if (S < T && !upsampleLoftSourceFace(m, srcFace, T)) return null;
        const sv = m.getFaceVertices(srcFace);
        const tv = m.getFaceVertices(targetFace);
        const sa = nearestLoftCornerIndex(sv, sourceAnchor);
        const ta = nearestLoftCornerIndex(tv, targetAnchor);
        if (S > T) {
            // The target has too few corners: sample S positions along it
            // (it is consumed anyway, so it is never split).
            return buildLoftTargetPositionsBySampling(sv, sa, tv, ta);
        }
        const positions = buildLoftTargetPositions(sv, sa, tv, ta);
        if (!positions || !curved) return positions;
        return { positions, curves: pairedLoftTargetCurves(m, sv, sa, targetFace, tv, ta) };
    };

    // The target profile to consume: {face} ∪ {boundary vertices} (deleting
    // a vertex cascades to its edges). Captured by id before the loft.
    const consumeIds = new Set<string>([targetFace.id]);
    for (const v of mesh.getFaceVertices(targetFace)) consumeIds.add(v.id);
    // ADR-091 band 4 — each profile's own corners, so the points the L2
    // resample adds between them can be recorded to follow them.
    const targetCorners = mesh.getFaceVertices(targetFace).map((v) => v.position.clone());
    const sourceCorners = mesh.getFaceVertices(sourceStart).map((v) => v.position.clone());
    const sourceFaceId = sourceStart.id;

    let error: LoftStepError | undefined;
    let faceted = 0;
    const command = new SnapshotCommand(
        mesh,
        () => {
            const sourceFace = mesh.faces.get(sourceFaceId);
            if (!sourceFace) {
                error = { code: 'unknown-face', message: 'source profile no longer exists' };
                throw new Error(error.message);
            }
            let targetPositions: Vector3[] | null;
            let targetCurves: (EdgeCurve | null)[] | undefined;
            try {
                const built = buildPositions(mesh, sourceFace);
                if (built && !Array.isArray(built)) {
                    targetPositions = built.positions;
                    targetCurves = built.curves;
                } else {
                    targetPositions = built;
                }
            } catch (err) {
                error = { code: codeOf(err), message: err instanceof Error ? err.message : String(err) };
                throw err; // SnapshotCommand rolls the mesh back atomically.
            }
            if (!targetPositions) {
                error = {
                    code: 'degenerate-profile',
                    message: 'could not pair / sample profile corners (degenerate or zero-perimeter loop)',
                };
                throw new Error(error.message);
            }
            let loft: { sideFaces: Face[] };
            try {
                if (rails.length > 0) {
                    // ADR-027 L4 — read the rails, take them out of the mesh
                    // (each becomes the wall edge at its corner), and loft
                    // along them.
                    const profileIds = new Set([...mesh.getFaceVertices(sourceFace).map((v) => v.id), ...consumeIds]);
                    const { inputs, consume } = loftRailInputs(mesh, sourceFace, rails, profileIds);
                    mesh.deleteEntities(consume);
                    const out = loftAlongRails(mesh, sourceFace, [targetPositions], inputs);
                    faceted = out.faceted;
                    loft = out;
                } else {
                    loft = loftFaceToProfile(mesh, sourceFace, targetPositions, { targetCurves });
                }
            } catch (err) {
                error = { code: codeOf(err), message: err instanceof Error ? err.message : String(err) };
                throw err;
            }
            recordLoftResamples(mesh, loft.sideFaces, sourceCorners);
            recordLoftResamples(mesh, loft.sideFaces, targetCorners);
            // Reconciliation: the generated top cap is the only top face.
            mesh.deleteEntities(consumeIds);
        },
        LOFT_NAME,
    );
    const committed = commandManager.execute(command);
    return committed ? { committed, command, faceted } : { committed, faceted: 0, error };
}

/**
 * ADR-027 L5 — the chain: `loftFaceThroughProfiles` (or `loftAlongRails`)
 * through every target in order. Each ring is anchored at the target
 * corner nearest the previous ring's anchor (or the corner the first rail
 * passes), so the walk-order pairing follows the chain without
 * accumulating twist. Equal corner counts are the caller's precondition.
 */
function chainStep(
    commandManager: CommandExecutor,
    mesh: HalfEdgeMesh,
    sourceStart: Face,
    targets: readonly Face[],
    operands: LoftStepOperands,
    rails: readonly (readonly string[])[],
): LoftStepResult {
    if ([sourceStart, ...targets].some((f) => loftFaceHasCurvedEdge(mesh, f))) {
        return { committed: false, faceted: 0, error: { code: 'curved-unpaired', message: LOFT_CURVED_UNPAIRED } };
    }
    const consumeIds = new Set<string>();
    for (const target of targets) {
        consumeIds.add(target.id);
        for (const v of mesh.getFaceVertices(target)) consumeIds.add(v.id);
    }
    const sourceFaceId = sourceStart.id;
    // ADR-027 L4 — the first rail fixes the correspondence: each profile
    // is anchored at the corner it passes.
    const railVerts = rails.length > 0 ? rails[0].map((id) => mesh.halfEdges.get(id)!.vertex) : [];
    const sourceAnchor = rails.length > 0
        ? mesh.halfEdges.get(rails[0][0])!.twin!.vertex.position.clone()
        : operands.sourceAnchor.clone();

    let error: LoftStepError | undefined;
    let faceted = 0;
    const command = new SnapshotCommand(
        mesh,
        () => {
            try {
                const src = mesh.faces.get(sourceFaceId);
                if (!src) {
                    error = { code: 'unknown-face', message: 'source profile no longer exists' };
                    throw new Error(error.message);
                }
                const sv = mesh.getFaceVertices(src);
                const sAnchor = nearestLoftCornerIndex(sv, sourceAnchor);
                let prevAnchor = sourceAnchor;
                let prevVerts = sv;
                const rings: Vector3[][] = [];
                for (const target of targets) {
                    const tv = mesh.getFaceVertices(target);
                    const onRail = tv.findIndex((v) => railVerts.includes(v));
                    const tAnchor = onRail >= 0 ? onRail : nearestLoftCornerIndex(tv, alongsideAnchor(prevAnchor, prevVerts, tv));
                    const ring = buildLoftTargetPositions(sv, sAnchor, tv, tAnchor);
                    if (!ring) {
                        error = {
                            code: 'degenerate-profile',
                            message: 'could not pair profile corners (degenerate or zero-perimeter loop)',
                        };
                        throw new Error(error.message);
                    }
                    rings.push(ring);
                    prevAnchor = tv[tAnchor].position.clone();
                    prevVerts = tv;
                }
                if (rails.length > 0) {
                    const profileIds = new Set([...sv.map((v) => v.id), ...consumeIds]);
                    const { inputs, consume } = loftRailInputs(mesh, src, rails, profileIds);
                    mesh.deleteEntities(consume);
                    faceted = loftAlongRails(mesh, src, rings, inputs).faceted;
                } else {
                    loftFaceThroughProfiles(mesh, src, rings);
                }
                mesh.deleteEntities(consumeIds);
            } catch (err) {
                error ??= { code: codeOf(err), message: err instanceof Error ? err.message : String(err) };
                throw err; // SnapshotCommand rolls the mesh back atomically.
            }
        },
        LOFT_NAME,
    );
    const committed = commandManager.execute(command);
    return committed ? { committed, command, faceted } : { committed, faceted: 0, error };
}

/**
 * The operands of {@link loft}.
 * @internal
 */
export const loftParams = z.object({
    sourceFaceId: z
        .string()
        .min(1)
        .describe(
            "The source profile: a face id of the mesh, with no holes, its edges lines, arcs, "
            + 'ellipses or Béziers, at least 3 corners (1 with a curved edge). It stays as the solid\'s bottom cap.',
        ),
    targetFaceIds: z
        .array(z.string().min(1))
        .min(1)
        .describe(
            'The target profile face ids, in order; each is consumed. One target: the loft between two profiles '
            + '(unequal corner counts are resampled). Two or more: one solid through them all, which needs the '
            + "source's corner count on every profile and straight edges only.",
        ),
    railEdgeIds: z
        .array(z.string().min(1))
        .optional()
        .describe(
            'Guide rails: half-edge ids (either half) of loose edges, no face on either side. Each names the chain '
            + 'of loose edges it is on, which must run from a corner of the source to the matching corner of the '
            + 'last target, through a corner of every target between. The rails are consumed. Omitted: no rails.',
        ),
    sourceCornerId: z
        .string()
        .min(1)
        .optional()
        .describe(
            "A vertex id on the source's outline: the corner that anchors the correspondence. "
            + "Omitted: the source's first corner. Ignored with rails (the first rail's ends pair).",
        ),
    targetCornerId: z
        .string()
        .min(1)
        .optional()
        .describe(
            "One target only: a vertex id on the target's outline, the corner that pairs with the source anchor. "
            + "Omitted: the target corner in the source anchor's place relative to each profile's center (the least "
            + 'twist). A chain anchors each profile so, from the previous anchor.',
        ),
});

/**
 * The validated operands of {@link loft}.
 * @internal
 */
export type LoftParams = z.infer<typeof loftParams>;

/**
 * Loft from `sourceFaceId` to the target profile(s) in the mesh,
 * along the given rails, as one undo step, and imprint what it made as the
 * tool does. `created.faces` is every face of the lofted solid. A faceted
 * wall beside a rail comes back as a `loft.rail-faceted` notice; walls
 * that are not paper (profiles turned against each other twist them) as
 * a `loft.not-developable` warning.
 *
 * Refusals: `unknown-face`, `unknown-edge`, `unknown-corner`,
 * `same-face` (a profile named twice), the profile predicate's
 * `inner-loops` / `non-line-edge` / `too-few-corners`,
 * `chain-unequal-counts`, `chain-curved`, `curved-unpaired`, the rail
 * refusals (`rail-not-a-wire`, `rail-misses-profile`, `rail-curve-kind`,
 * `rails-share-corner`), `degenerate-profile`,
 * `uncorrespondable-profiles`, `kernel-rejected`.
 * @internal
 */
export function loft(ctx: MeshVerbContext, params: LoftParams, run?: VerbRunOptions): VerbOutcome<undefined, typeof LOFT_CODES> {
    let target: HalfEdgeMesh | undefined;
    try { target = activeMesh(ctx); } catch { target = undefined; }
    return runVerb(ctx, {
        name: LOFT_NAME,
        codes: LOFT_CODES,
        // A loft along rails re-fits through the developed-arc chunk.
        load: [loadDevelopedArcEvaluator, loadPaperCheck],
        mesh: target,
        imprint: { kind: 'drawn', selfCrossing: { hint: LOFT_SELF_CROSSING_HINT } },
        check: () => {
            const m = target ?? activeMesh(ctx);
            const ids = [params.sourceFaceId, ...params.targetFaceIds];
            for (const id of ids) {
                if (!m.faces.has(id)) throw new VerbOperandError(`There is no face ${id} in the mesh.`, 'unknown-face');
            }
            if (new Set(ids).size !== ids.length) {
                throw new VerbOperandError('Loft: each profile can be named once; pick a different face for each.', 'same-face');
            }
            const resolved = resolveLoftOperands(m, new Set(ids));
            if (resolved.kind !== 'complete') {
                // Two or more distinct faces never resolve as `partial`.
                const reason = resolved.kind === 'none' ? resolved.reason : 'empty';
                throw new VerbOperandError(LOFT_OPERAND_REFUSAL[reason], reason);
            }
            const source = resolved.source;
            const last = resolved.targets[resolved.targets.length - 1];

            const railEdgeIds = params.railEdgeIds ?? [];
            for (const id of railEdgeIds) {
                const h = m.halfEdges.get(id);
                if (!h) throw new VerbOperandError(`There is no edge ${id} in the mesh.`, 'unknown-edge');
                if (h.face !== null || (h.twin && h.twin.face !== null)) {
                    throw new VerbOperandError(LOFT_RAIL_REFUSAL['rail-not-a-wire'], 'rail-not-a-wire');
                }
            }
            const chains = loftRailsInSelection(m, new Set(railEdgeIds), source, last);
            if (typeof chains === 'string') throw new VerbOperandError(LOFT_RAIL_REFUSAL[chains], chains);

            const corner = (face: Face, id: string | undefined, fallback: Vector3): Vector3 => {
                if (id === undefined) return fallback;
                const v = m.getFaceVertices(face).find((x) => x.id === id);
                if (!v) throw new VerbOperandError(`Vertex ${id} is not a corner of face ${face.id}.`, 'unknown-corner');
                return v.position.clone();
            };
            const sourceAnchor = corner(source, params.sourceCornerId, m.getFaceVertices(source)[0].position.clone());
            if (params.targetCornerId !== undefined && resolved.targets.length > 1) {
                throw new VerbOperandError('Loft: a target corner can be given only with one target.', 'invalid-operands');
            }
            const targetAnchor = params.targetCornerId === undefined
                ? undefined
                : corner(resolved.targets[0], params.targetCornerId, sourceAnchor.clone());
            return { m, source, targets: resolved.targets, chains, sourceAnchor, targetAnchor };
        },
        body: (notify, { m, source, targets, chains, sourceAnchor, targetAnchor }) => {
            const facesBefore = new Set(m.faces.keys());
            const step = loftStep(ctx.commandManager, m, {
                sourceFaceId: source.id,
                targetFaceIds: targets.map((t) => t.id),
                sourceAnchor,
                ...(targetAnchor ? { targetAnchor } : {}),
                rails: chains.map((c) => c.map((h) => h.id)),
            });
            if (step.error) throw new VerbOperandError(`Loft failed: ${step.error.message}`, step.error.code);
            if (step.committed && step.faceted > 0) {
                notify({ level: 'status', code: 'loft.rail-faceted', message: LOFT_RAIL_FACETED_NOTICE });
            }
            // Profiles turned against each other twist the walls (§6 rule 1: say so).
            const twisted = step.committed ? newFacesNotPaper(m, facesBefore).length : 0;
            if (twisted > 0) notify(notPaperNotice('loft.not-developable', LOFT_NAME, twisted));
            return { committed: step.committed };
        },
    }, run);
}

/** The verb's sentence for each operand the resolver turns down. */
const LOFT_OPERAND_REFUSAL: Readonly<Record<Extract<LoftResolution, { kind: 'none' }>['reason'], string>> = {
    'chain-unequal-counts': 'Loft: lofting through three or more profiles needs the same corner count on every profile.',
    'chain-curved': 'Loft: profiles with curved edges loft two at a time.',
    'inner-loops': 'Loft: a profile has an inner loop.',
    'non-line-edge': 'Loft: a profile has an edge where two surfaces meet, which a loft cannot follow.',
    'too-few-corners': 'Loft: a profile has fewer than 3 corners.',
    empty: 'Loft: name a source and at least one target profile.',
};
