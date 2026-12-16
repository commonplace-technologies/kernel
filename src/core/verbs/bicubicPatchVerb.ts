/**
 * The rational bicubic Bézier patch as a headless primitive (decision
 * 2026-10-18: "a headless primitive", a user tool
 * being a separate case). One free-standing face carrying the
 * `rational-bezier-bicubic-patch` surface, its four boundary edges the
 * rational cubics of the net's outer rows and columns
 * (`makeRationalBezierBicubicPatchFace`, ADR-009 F5a Phase 3d), added to
 * the mesh as one undo step. No tool draws it, so the
 * verb has no app path and runs no imprint.
 * @internal
 */
import { Vector3 } from '../math/linear';
import { z } from 'zod';
import { makeRationalBezierBicubicPatchFace } from '../half-edge/CurvedSurfaceBuilders';
import type { HalfEdgeMesh } from '../half-edge/HalfEdgeMesh';
import { VerbOperandError, activeMesh, runMeshVerb, runVerb, type MeshVerbContext, type VerbOutcome, type VerbRunOptions } from './VerbCore';
import { PATCH_CODES } from './verbCodes';
import { UNIT_ZERO_SQ } from '../math/tolerances/basis';

const point = z.tuple([z.number(), z.number(), z.number()]);

/**
 * The operands of {@link bicubicPatch}.
 * @internal
 */
export const bicubicPatchParams = z.object({
    kind: z.literal('bicubic').optional().describe('Which form of `patch`: `bicubic`, one patch from its control net. Inferred from the fields when left out; required from 0.2.0.'),
    controls: z
        .array(point)
        .length(16)
        .describe(
            "The 4×4 control net as 16 [x, y, z] points in the mesh's local frame, row-major: "
            + 'entry i*4 + j is P(i, j), i the u index and j the v index (0..3). The corners P(0,0), P(3,0), '
            + 'P(0,3), P(3,3) (entries 0, 12, 3, 15) are on the surface and must not all coincide.',
        ),
    weights: z
        .array(z.number().positive())
        .length(16)
        .describe('The 16 rational weights, positive and finite, in the same order as `controls`. All 1 is a polynomial patch.'),
});

/**
 * The validated operands of {@link bicubicPatch}.
 * @internal
 */
export type BicubicPatchParams = z.infer<typeof bicubicPatchParams>;

/**
 * Add one rational bicubic patch face to the mesh, as
 * one undo step (`Bicubic patch`). The value is the new face's id.
 * Refusals: `degenerate-patch` (the four corners coincide) and
 * `patch-rejected` (anything else the constructor declines, which Zod
 * has not already caught: a wrong count, a weight ≤ 0 or a non-finite
 * number).
 * @internal
 */
export function bicubicPatch(ctx: MeshVerbContext, params: BicubicPatchParams, run?: VerbRunOptions): VerbOutcome<string, typeof PATCH_CODES> {
    let mesh: HalfEdgeMesh;
    try {
        mesh = activeMesh(ctx);
    } catch (error) {
        return runVerb(ctx, { name: 'Bicubic patch', codes: PATCH_CODES, body: (): { committed: boolean; value?: string } => { throw error; } }, run);
    }
    const controls = params.controls.map((p) => new Vector3(p[0], p[1], p[2]));
    return runMeshVerb(ctx, {
        name: 'Bicubic patch',
        codes: PATCH_CODES,
        mesh,
        check: () => {
            const [c00, c30, c03, c33] = [controls[0], controls[12], controls[3], controls[15]];
            if (c00.distanceToSquared(c30) < UNIT_ZERO_SQ && c00.distanceToSquared(c03) < UNIT_ZERO_SQ && c00.distanceToSquared(c33) < UNIT_ZERO_SQ) {
                throw new VerbOperandError('The four corner controls coincide: the patch has no area.', 'degenerate-patch');
            }
        },
        mutate: (m): string => {
            const face = makeRationalBezierBicubicPatchFace(m, controls, params.weights);
            if (!face) throw new VerbOperandError('The patch constructor declined these controls and weights.', 'patch-rejected');
            return face.id;
        },
    }, run);
}
