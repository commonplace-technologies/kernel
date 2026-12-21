/**
 * Fold Layers as a core verb: fold chosen layers of a sheet already
 * folded flat along a line (`LayerFold.ts`), as one undo step named
 * `Fold Layers`. A refusal leaves the model unchanged.
 * @internal
 */
import { say, sentences } from '../messages/say';
import type { Point3 } from '../half-edge/KernelQuery';
import { z } from 'zod';
import { HalfEdgeMesh } from '../half-edge/HalfEdgeMesh';
import { cloneMeshInto } from '../half-edge/MeshClone';
import { applyLayerFold, checkLayerFold, type LayerFoldResult } from '../folding/LayerFold';
import { stateChangeStep } from './stateChangeStep';
import { VerbOperandError, activeMesh, runVerb, type MeshVerbContext, type VerbOutcome, type VerbRunOptions } from './VerbCore';
import { FOLD_LAYERS_CODES } from './verbCodes';

const point = z.tuple([z.number(), z.number(), z.number()]);

/**
 * The operands of {@link foldLayers}.
 * @internal
 */
export const foldLayersParams = z.object({
    faceIds: z.array(z.string().min(1)).min(1).describe('The sheet: face ids of the mesh, folded flat (every crease flat or shut, every panel in one plane).'),
    layerFaceIds: z.array(z.string().min(1)).min(1).describe('Faces of the layers to fold. Every face joined to their moving part past the line moves with them.'),
    from: point.describe("A point of the fold line, in the mesh's frame, on the stack's plane (it is projected onto it)."),
    to: point.describe('A second point of the fold line.'),
    moving: point.describe('A point on the side of the line that moves.'),
    kind: z.enum(['to-front', 'to-back', 'inside-reverse', 'outside-reverse']).describe(
        "Where the moving part goes: over onto the stack's front ('to-front') or back ('to-back'), seen from the ground face's front; or turned over inside the layers it hangs from ('inside-reverse') or outside them ('outside-reverse').",
    ),
    groundFaceId: z.string().min(1).optional().describe("The face whose front is the stack's front. Default: the largest."),
});

/**
 * {@link foldLayersParams} as a plain type.
 * @internal
 */
export interface FoldLayersParams {
    /** The sheet: face ids of the mesh, folded flat (every crease flat or shut, every panel in one plane). */
    readonly faceIds: readonly string[];
    /** Faces of the layers to fold. Every face joined to their moving part past the line moves with them. */
    readonly layerFaceIds: readonly string[];
    /** A point of the fold line, in the mesh's frame, on the stack's plane (it is projected onto it). */
    readonly from: Point3;
    /** A second point of the fold line. */
    readonly to: Point3;
    /** A point on the side of the line that moves. */
    readonly moving: Point3;
    /**
     * Where the moving part goes: over onto the stack's front (`'to-front'`)
     * or back (`'to-back'`), seen from the ground face's front; or turned
     * over inside the layers it hangs from (`'inside-reverse'`) or outside
     * them (`'outside-reverse'`).
     */
    readonly kind: 'to-front' | 'to-back' | 'inside-reverse' | 'outside-reverse';
    /** The face whose front is the stack's front. Default: the largest. */
    readonly groundFaceId?: string | undefined;
}

/**
 * What {@link foldLayers} did.
 * @internal
 */
export type FoldLayersValue = LayerFoldResult;

function copyOf(mesh: HalfEdgeMesh): HalfEdgeMesh {
    const copy = new HalfEdgeMesh();
    if (!cloneMeshInto(mesh, copy)) copy.fromJSON(mesh.toJSON());
    return copy;
}

/**
 * Fold layers of a flat-folded sheet along a line, as one undo step
 * named `Fold Layers`. Refuses with `LayerFoldRefusal`'s codes.
 * @internal
 */
export function foldLayers(ctx: MeshVerbContext, params: FoldLayersParams, run?: VerbRunOptions): VerbOutcome<FoldLayersValue, typeof FOLD_LAYERS_CODES> {
    let mesh: HalfEdgeMesh | undefined;
    try { mesh = activeMesh(ctx); } catch { mesh = undefined; }
    return runVerb(ctx, {
        name: sentences(say('step.fold-layers')), codes: FOLD_LAYERS_CODES, mesh,
        // Run on a copy, so `canRun` refuses what the commit would, the model unchanged.
        check: () => {
            const m = activeMesh(ctx);
            const seen = checkLayerFold(m, () => copyOf(m), params);
            if (!seen.ok) throw new VerbOperandError(seen.message, seen.code);
            return m;
        },
        // Checked on a copy above: a throw here is a fault, and puts the mesh back.
        body: (_notify, m) => stateChangeStep(ctx.commandManager, m, sentences(say('step.fold-layers')), () => applyLayerFold(m, params)),
    }, run);
}
