/**
 * The public curved-crease fold (ADR-123 D10), beside `kernelApi.ts`
 * (which is at its line cap); the package barrels export it from here.
 * @internal
 */
import { invalidOperands, type RefusalCode } from './kernelCanRun';
import { publicVerb } from './kernelDryRun';
import {
    foldCurvedCrease as foldCurvedCreaseImpl,
    foldCurvedCreaseParams,
    type FoldCurvedCreaseParams as FoldCurvedCreaseParamsImpl,
    type FoldCurvedCreaseValue as FoldCurvedCreaseValueImpl,
} from './verbs/curvedFoldVerb';
import type { MeshVerbContext as MeshVerbContextImpl, VerbResult as VerbResultImpl, VerbRunOptions } from './verbs/VerbCore';

/**
 * Fold a flat sheet of two panels along the one curved crease between
 * them, by reflection: an arc crease folds to two cones, a cubic crease
 * drawn across a rectangle to two mirrored cylinders. The panels become
 * ruled faces between exact rails, and the folded crease unfolds to the
 * drawn one (to within `deviation` for a cubic). `degrees` is the fold
 * from flat, positive a mountain; a crease already folded is laid flat
 * first, so 0 lays it flat. One undo step; refuses with a code, the mesh
 * untouched.
 *
 * @since 2026-Q4
 * @stability experimental
 * @experimental — stable-by target: 2027-Q2
 */
export const foldCurvedCrease = publicVerb('foldCurvedCrease', (ctx: MeshVerbContextImpl, params: FoldCurvedCreaseParamsImpl, run?: VerbRunOptions): Promise<VerbResultImpl<FoldCurvedCreaseValueImpl, RefusalCode<'foldCurvedCrease'>>> => {
    const parsed = foldCurvedCreaseParams.safeParse(params);
    return parsed.success ? foldCurvedCreaseImpl(ctx, parsed.data, run) : invalidOperands(parsed.error.issues);
});

/**
 * The operands of {@link foldCurvedCrease}.
 *
 * @since 2026-Q4
 * @stability experimental
 * @experimental — stable-by target: 2027-Q2
 */
export type FoldCurvedCreaseParams = FoldCurvedCreaseParamsImpl;

/**
 * What {@link foldCurvedCrease} did: the surface family, the fold's range
 * along the crease, how far the folded crease unfolds from the drawn one,
 * and the sheet's faces and crease edges after the fold.
 *
 * @since 2026-Q4
 * @stability experimental
 * @experimental — stable-by target: 2027-Q2
 */
export type FoldCurvedCreaseValue = FoldCurvedCreaseValueImpl;
