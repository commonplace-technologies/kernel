/**
 * Flip, Propagate and Rationalize Grain as core verbs (ADR-004 Phases 1–3): a ruled quad's grain is which pair of its edges are
 * the rails. The operands are face ids instead of the store's selection.
 * Each is one `StateChangeCommand`, as the app has always committed them,
 * and each refuses, with no undo step, when it would flip nothing.
 *
 * The kernels load on first use, off a host's first paint.
 * @internal
 */
import { toDegrees, withEarlierValues } from '../deprecatedNames';
import { z } from 'zod';
import { kernelPart } from '../kernelPart';
import {
    FLIP_GRAIN_REASON,
    PROPAGATE_GRAIN_NOTHING,
    RATIONALIZE_GRAIN_NOTHING,
    RATIONALIZE_GRAIN_REASON,
} from './oneShotReasons';
import { stateChangeStep } from './stateChangeStep';
import { VerbOperandError, activeMesh, runVerb, type MeshVerbContext, type VerbOutcome, type VerbRunOptions } from './VerbCore';
import { GRAIN_CODES } from './verbCodes';
import { say, sentences } from '../messages/say';

type FlipModule = typeof import('../half-edge/FlipFaceGrain');
type PropagateModule = typeof import('../half-edge/PropagateGrain');
type RationalizeModule = typeof import('../half-edge/RationalizeGrain');

let flipModule: FlipModule | null = null;
let propagateModule: PropagateModule | null = null;
let rationalizeModule: RationalizeModule | null = null;

const loadFlip = kernelPart('grain-flip', () => import('../half-edge/FlipFaceGrain').then((m) => { flipModule = m; return m; }));
const loadPropagate = kernelPart('grain-propagate', () => import('../half-edge/PropagateGrain').then((m) => { propagateModule = m; return m; }));
const loadRationalize = kernelPart('grain-rationalize', () => import('../half-edge/RationalizeGrain').then((m) => { rationalizeModule = m; return m; }));

/** A module `load` has resolved. */
function loaded<M>(m: M | null): M {
    if (m === null) throw new Error('The grain kernel did not load.');
    return m;
}

function editedMesh(ctx: MeshVerbContext): ReturnType<typeof activeMesh> | undefined {
    try { return activeMesh(ctx); } catch { return undefined; }
}

// ── Flip Grain ──────────────────────────────────────────────────────────

/**
 * The operands of {@link flipGrain}.
 * @internal
 */
export const flipGrainParams = z.object({
    kind: z.literal('flip').optional().describe('Which form of `regrain`: `flip` the faces given. Inferred from the fields when left out; required from 0.2.0.'),
    faceIds: z
        .array(z.string().min(1))
        .min(1)
        .describe("Face ids of the mesh. Each four-sided ruled face among them swaps its rails; others are skipped."),
});

/** @internal */
export type FlipGrainParams = z.infer<typeof flipGrainParams>;

/**
 * Swap the rails of every ruled quad among `faceIds`, as one undo step
 * named `Flip Grain`. Refuses with `nothing-to-flip` when none is one.
 * @internal
 */
export function flipGrain(
    ctx: MeshVerbContext,
    params: FlipGrainParams,
    run?: VerbRunOptions,
): VerbOutcome<{ readonly kind: 'flip'; flippedFaceCount: number }, typeof GRAIN_CODES> {
    return runVerb(ctx, {
        name: sentences(say('step.flip-grain')),
        codes: GRAIN_CODES,
        load: [loadFlip],
        mesh: editedMesh(ctx),
        check: () => {
            const mesh = activeMesh(ctx);
            if (!loaded(flipModule).hasGrainFlippableFace(mesh, new Set(params.faceIds))) {
                throw new VerbOperandError(FLIP_GRAIN_REASON, 'nothing-to-flip');
            }
            return mesh;
        },
        body: (_notify, mesh) => {
            const { flipFaceGrain } = loaded(flipModule);
            return stateChangeStep(ctx.commandManager, mesh, sentences(say('step.flip-grain')), () => {
                const result = flipFaceGrain(mesh, new Set(params.faceIds));
                if (result.flippedFaceCount === 0) throw new VerbOperandError(FLIP_GRAIN_REASON, 'nothing-to-flip');
                return { kind: 'flip' as const, flippedFaceCount: result.flippedFaceCount };
            });
        },
    }, run);
}

// ── Propagate Grain ─────────────────────────────────────────────────────

/**
 * The operands of {@link propagateGrain}.
 * @internal
 */
export const propagateGrainParams = z.object({
    kind: z.literal('propagate').optional().describe("Which form of `regrain`: `propagate` one face's grain across its neighbors. Inferred from the fields when left out; required from 0.2.0."),
    faceId: z
        .string()
        .min(1)
        .describe("The seed: a ruled quad of the mesh whose grain the ruled quads around it are turned to follow."),
});

/** @internal */
export type PropagateGrainParams = z.infer<typeof propagateGrainParams>;

/**
 * What {@link propagateGrain} did.
 * @internal
 */
export interface PropagateGrainValue {
    /** Which form of `regrain` ran. */
    readonly kind: 'propagate';
    /** The aligned region around the seed, the seed included. */
    propagatedFaceIds: string[];
    /** Of those, the faces this call flipped. */
    flippedFaceIds: string[];
    /** Faces reached whose grain was too ambiguous to classify; not flipped. */
    singularityFaceIds: string[];
    /** Faces reached that are not ruled quads; not flipped. */
    skippedFaceIds: string[];
}

/**
 * Turn the ruled quads around `faceId` to follow its grain, as one undo
 * step named `Propagate Grain`. Refuses with `unknown-face` when the face
 * is not in the mesh, and `nothing-to-flip` when the region already
 * follows it.
 * @internal
 */
export function propagateGrain(
    ctx: MeshVerbContext,
    params: PropagateGrainParams,
    run?: VerbRunOptions,
): VerbOutcome<PropagateGrainValue, typeof GRAIN_CODES> {
    return runVerb(ctx, {
        name: sentences(say('step.propagate-grain')),
        codes: GRAIN_CODES,
        load: [loadPropagate],
        mesh: editedMesh(ctx),
        check: () => {
            const mesh = activeMesh(ctx);
            if (!mesh.faces.has(params.faceId)) {
                throw new VerbOperandError(say('unknown-face', { face: params.faceId }));
            }
            return mesh;
        },
        body: (_notify, mesh) => {
            const { propagateGrain: propagate } = loaded(propagateModule);
            return stateChangeStep(ctx.commandManager, mesh, sentences(say('step.propagate-grain')), () => {
                const result = propagate(mesh, params.faceId);
                if (result.flippedFaceIds.size === 0) throw new VerbOperandError(PROPAGATE_GRAIN_NOTHING, 'nothing-to-flip');
                return {
                    kind: 'propagate' as const,
                    propagatedFaceIds: [...result.propagatedFaceIds],
                    flippedFaceIds: [...result.flippedFaceIds],
                    singularityFaceIds: [...result.singularityFaceIds],
                    skippedFaceIds: [...result.skippedFaceIds],
                };
            });
        },
    }, run);
}

// ── Rationalize Grain ───────────────────────────────────────────────────

/**
 * The operands of {@link rationalizeGrain}.
 * @internal
 */
export const rationalizeGrainParams = z.object({
    kind: z.literal('all').optional().describe('Which form of `regrain`: `all`, make every ruled face agree with the held ones. Inferred from the fields when left out; required from 0.2.0.'),
    heldFaceIds: z
        .array(z.string().min(1))
        .default([])
        .describe(
            'Face ids whose grain stays as it is (the app passes the selection); every other ruled quad '
            + "of the mesh follows. Ids that are not ruled quads are ignored.",
        ),
});

/** @internal */
export type RationalizeGrainParams = z.input<typeof rationalizeGrainParams>;

/**
 * What {@link rationalizeGrain} did.
 * @internal
 */
export interface RationalizeGrainValue {
    /** Which form of `regrain` ran. */
    readonly kind: 'all';
    /** Ruled quads the labeling covered. */
    faceIds: string[];
    /** Of those, the ones held at their grain. */
    heldFaceIds: string[];
    /** Faces this call flipped. */
    flippedFaceIds: string[];
    /** Shared edges between two of the faces. */
    sharedEdgeCount: number;
    /** Σ misalignment, in degrees, over shared edges, before. */
    misalignmentBeforeDegrees: number;
    /** Σ misalignment, in degrees, over shared edges, after. */
    misalignmentAfterDegrees: number;
    /** The earlier name of `misalignmentBeforeDegrees`, in radians, kept until 0.2.0. @deprecated Use `misalignmentBeforeDegrees`. */
    readonly misalignmentBefore: number;
    /** The earlier name of `misalignmentAfterDegrees`, in radians, kept until 0.2.0. @deprecated Use `misalignmentAfterDegrees`. */
    readonly misalignmentAfter: number;
    /** Whether the solver proved the result least. */
    optimal: boolean;
}

/**
 * What Rationalize Grain says when it flipped something: the line, and
 * the longer account (the misalignment before → after) for its tooltip
 * and the history.
 * @internal
 */
export function rationalizeGrainSummary(value: RationalizeGrainValue): { message: string; detail: string } {
    const deg = (d: number): string => `${Math.round(d).toLocaleString('en-US')}°`;
    const held = value.heldFaceIds.length > 0 ? ` (${value.heldFaceIds.length} held)` : '';
    const message = `Rationalize Grain: flipped ${value.flippedFaceIds.length} of ${value.faceIds.length} faces${held}.`;
    const how = value.optimal
        ? 'the least possible'
        : 'the least found; the grain cannot close around some vertices, so it is not proven least';
    const detail = `Misalignment across ${value.sharedEdgeCount} shared edges: `
        + `${deg(value.misalignmentBeforeDegrees)} → ${deg(value.misalignmentAfterDegrees)}, ${how}.`;
    return { message, detail };
}

/**
 * Choose every ruled quad's grain at once so the rulings flow across
 * shared edges, `heldFaceIds` kept as they are, as one undo step named
 * `Rationalize Grain`. Refuses with `no-ruled-quads` when the mesh has
 * none, and `nothing-to-flip` when the grain already flows as well as it
 * can. On success its status notice is the summary line and its detail.
 * @internal
 */
export function rationalizeGrain(
    ctx: MeshVerbContext,
    params: RationalizeGrainParams,
    run?: VerbRunOptions,
): VerbOutcome<RationalizeGrainValue, typeof GRAIN_CODES> {
    return runVerb(ctx, {
        name: sentences(say('step.rationalize-grain')),
        codes: GRAIN_CODES,
        load: [loadRationalize],
        mesh: editedMesh(ctx),
        check: () => activeMesh(ctx),
        body: (notify, mesh) => {
            const { rationalizeGrain: rationalize } = loaded(rationalizeModule);
            const step = stateChangeStep(ctx.commandManager, mesh, sentences(say('step.rationalize-grain')), () => {
                const result = rationalize(mesh, { pinnedFaceIds: new Set(params.heldFaceIds ?? []) });
                if (result.faceIds.length === 0) throw new VerbOperandError(RATIONALIZE_GRAIN_REASON, 'no-ruled-quads');
                if (result.flippedFaceIds.size === 0) throw new VerbOperandError(RATIONALIZE_GRAIN_NOTHING, 'nothing-to-flip');
                return withEarlierValues({
                    kind: 'all' as const,
                    faceIds: [...result.faceIds],
                    heldFaceIds: [...result.pinnedFaceIds],
                    flippedFaceIds: [...result.flippedFaceIds],
                    sharedEdgeCount: result.sharedEdgeCount,
                    misalignmentBeforeDegrees: toDegrees(result.misalignmentBefore),
                    misalignmentAfterDegrees: toDegrees(result.misalignmentAfter),
                    optimal: result.optimal,
                }, { misalignmentBefore: result.misalignmentBefore, misalignmentAfter: result.misalignmentAfter });
            });
            if (step.committed) {
                const { message, detail } = rationalizeGrainSummary(step.value);
                notify({ level: 'status', code: 'rationalizeGrain.flipped', message: `${message} ${detail}` });
            }
            return step;
        },
    }, run);
}
