/**
 * Merge Triangles and Merge Triangle Pair as core verbs (ADR-003): two adjacent triangles become one ruled quad
 * by dissolving the edge between them. The operands are face and edge ids
 * instead of the store's selection. One `StateChangeCommand` each, as the
 * app has always committed them; a quad that comes out non-developable is
 * a warning notice (ADR-014 Q1: the constructibility verdict at commit).
 * @internal
 */
import { z } from 'zod';
import { isDevelopable } from '../analysis/Developability';
import { hasMergeableEdge, mergeTriangles as mergeTrianglesKernel } from '../half-edge/MergeTriangles';
import { mergeTrianglePair as mergeTrianglePairKernel } from '../half-edge/MergeTrianglePair';
import { MERGE_TRIANGLES_REASON, MERGE_PAIR_REASON } from './oneShotReasons';
import { stateChangeStep } from './stateChangeStep';
import { VerbOperandError, activeMesh, runVerb, type MeshVerbContext, type VerbResult, type VerbOutcome, type VerbRunOptions } from './VerbCore';
import { MERGE_CODES } from './verbCodes';
import { operand } from '../deprecatedNames';
import { say, sentences } from '../messages/say';

/**
 * The operands of {@link mergeTriangles}.
 * @internal
 */
export const mergeTrianglesParams = (() => {
    const entityIds = z
        .array(z.string().min(1))
        .min(1)
        .describe(
            "Face or edge (half-edge) ids of the mesh. Every edge between two "
            + 'triangles that are both among these faces (an edge id counts both its faces) is dissolved.',
        );
    return z.union([z.object({ entityIds }), z.object({ ids: entityIds.describe('The earlier name of entityIds, read until 0.2.0.') })]);
})();

/** @internal */
export type MergeTrianglesParams = z.infer<typeof mergeTrianglesParams>;

/**
 * What {@link mergeTriangles} did.
 * @internal
 */
export interface MergeTrianglesValue {
    dissolvedEdgeCount: number;
    /** The ruled quads made. */
    mergedFaceIds: string[];
    /** Of those, the ones that are not developable. */
    nonDevelopableFaceIds: string[];
}

/**
 * Merge across every edge between two selected triangles, as one undo
 * step named `Merge Triangles`. Refuses with `nothing-to-merge` when no such edge
 * is among `entityIds`.
 * @internal
 */
export function mergeTriangles(
    ctx: MeshVerbContext,
    params: MergeTrianglesParams,
    run?: VerbRunOptions,
): VerbOutcome<MergeTrianglesValue, typeof MERGE_CODES> {
    let mesh: ReturnType<typeof activeMesh> | undefined;
    try { mesh = activeMesh(ctx); } catch { mesh = undefined; }
    return runVerb(ctx, {
        name: sentences(say('step.merge-triangles')),
        codes: MERGE_CODES,
        mesh,
        check: () => {
            const m = activeMesh(ctx);
            if (!hasMergeableEdge(m, new Set(operand(params, 'entityIds', 'ids')))) throw new VerbOperandError(MERGE_TRIANGLES_REASON, 'nothing-to-merge');
            return m;
        },
        body: (notify, m) => {
            const step = stateChangeStep(ctx.commandManager, m, sentences(say('step.merge-triangles')), () => {
                const result = mergeTrianglesKernel(m, new Set(operand(params, 'entityIds', 'ids')));
                if (result.dissolvedEdgeCount === 0) throw new VerbOperandError(MERGE_TRIANGLES_REASON, 'nothing-to-merge');
                // Read while the merged faces are still the live mesh's.
                return {
                    dissolvedEdgeCount: result.dissolvedEdgeCount,
                    mergedFaceIds: result.mergedFaces.map((f) => f.id),
                    nonDevelopableFaceIds: result.mergedFaces.filter((f) => !isDevelopable(f)).map((f) => f.id),
                };
            });
            const nonDev = step.value.nonDevelopableFaceIds.length;
            if (step.committed && nonDev > 0) {
                notify({
                    level: 'warning',
                    code: 'merge.not-developable',
                    message: sentences(say('merge.not-developable', { count: nonDev })),
                });
            }
            return step;
        },
    }, run);
}

/**
 * The operands of {@link mergeTrianglePair}.
 * @internal
 */
export const mergeTrianglePairParams = z.object({
    edgeId: z
        .string()
        .min(1)
        .describe("Either half-edge id of the edge between two triangles of the mesh."),
});

/** @internal */
export type MergeTrianglePairParams = z.infer<typeof mergeTrianglePairParams>;

/**
 * What {@link mergeTrianglePair} did.
 * @internal
 */
export interface MergeTrianglePairValue {
    /** The ruled quad that replaced the two triangles. */
    mergedFaceId: string;
    /** The half-edge dissolved. */
    killedEdgeId: string;
    developable: boolean;
}

/**
 * Merge the two triangles across one edge into a ruled quad, as one
 * undo step named `Merge Triangle Pair`. Refuses with
 * `not-a-triangle-pair` when `edgeId` is not such an edge.
 * @internal
 */
export function mergeTrianglePair(
    ctx: MeshVerbContext,
    params: MergeTrianglePairParams,
): Promise<VerbResult<MergeTrianglePairValue>> {
    let mesh: ReturnType<typeof activeMesh> | undefined;
    try { mesh = activeMesh(ctx); } catch { mesh = undefined; }
    return runVerb<MergeTrianglePairValue>(ctx, {
        name: sentences(say('step.merge-triangle-pair')),
        mesh,
        body: (notify) => {
            const m = activeMesh(ctx);
            const step = stateChangeStep(ctx.commandManager, m, sentences(say('step.merge-triangle-pair')), () => {
                const result = mergeTrianglePairKernel(m, params.edgeId);
                if (result === null) throw new VerbOperandError(MERGE_PAIR_REASON, 'not-a-triangle-pair');
                return {
                    mergedFaceId: result.mergedFace.id,
                    killedEdgeId: result.killedEdgeId,
                    developable: isDevelopable(result.mergedFace),
                };
            });
            if (step.committed && !step.value.developable) {
                notify({
                    level: 'warning',
                    code: 'merge.not-developable',
                    message: sentences(say('merge.not-developable', { count: 1 })),
                });
            }
            return step;
        },
    });
}
