/**
 * The public layer fold, beside `kernelApi.ts` (which is at its line
 * cap); the package barrels export it from here.
 * @internal
 */
import { invalidOperands, type RefusalCode } from './kernelCanRun';
import { publicVerb } from './kernelDryRun';
import {
    foldLayers as foldLayersImpl,
    foldLayersParams,
    type FoldLayersParams as FoldLayersParamsImpl,
    type FoldLayersValue as FoldLayersValueImpl,
} from './verbs/layerFoldVerb';
import type { MeshVerbContext as MeshVerbContextImpl, VerbResult as VerbResultImpl, VerbRunOptions } from './verbs/VerbCore';

/**
 * Fold chosen layers of a sheet already folded flat along a line: a flap
 * folded over onto the front or back of the stack, or reversed inside or
 * outside the layers it hangs from. The line becomes a crease in each
 * layer it folds through; paper joined to the moving part past the line
 * moves with it. The step places the folded state, flat, checked by the
 * sheet's layer order; it does not animate a motion. One undo step;
 * refuses with a code, the mesh untouched.
 *
 * @since 2026-Q4
 * @stability experimental
 * @experimental — stable-by target: 2027-Q2
 */
export const foldLayers = publicVerb('foldLayers', (ctx: MeshVerbContextImpl, params: FoldLayersParamsImpl, run?: VerbRunOptions): Promise<VerbResultImpl<FoldLayersValueImpl, RefusalCode<'foldLayers'>>> => {
    const parsed = foldLayersParams.safeParse(params);
    return parsed.success ? foldLayersImpl(ctx, parsed.data, run) : invalidOperands(parsed.error.issues);
});

/**
 * The operands of {@link foldLayers}.
 *
 * @since 2026-Q4
 * @stability experimental
 * @experimental — stable-by target: 2027-Q2
 */
export type FoldLayersParams = FoldLayersParamsImpl;

/**
 * What {@link foldLayers} did: each crease's fold after the step, the
 * creases drawn along the line, the sheet's faces, and what moved.
 *
 * @since 2026-Q4
 * @stability experimental
 * @experimental — stable-by target: 2027-Q2
 */
export type FoldLayersValue = FoldLayersValueImpl;
