// The public `annotate` verb, in its own file to keep kernelApi.ts under
// its size cap.
import { invalidOperands, type RefusalCode } from './kernelCanRun';
import { publicVerb } from './kernelDryRun';
import type { MeshVerbContext as MeshVerbContextImpl, VerbResult as VerbResultImpl, VerbRunOptions } from './verbs/VerbCore';
import { annotateFaces, annotateParams, type AnnotateParams } from './verbs/annotateVerb';

/**
 * Annotate faces with a color and tags: one undo step. Both are saved with
 * the faces and carried to the pieces when a face is split; the kernel
 * never reads them to decide geometry. Leave either out to keep it as it is.
 *
 * @since 2026-Q4
 * @stability experimental
 * @experimental — stable-by target: 2027-Q2
 */
export const annotate = publicVerb('annotate', (ctx: MeshVerbContextImpl, params: AnnotateParams, run?: VerbRunOptions): Promise<VerbResultImpl<undefined, RefusalCode<'annotate'>>> => {
    const parsed = annotateParams.safeParse(params);
    return parsed.success ? annotateFaces(ctx, parsed.data, run) : invalidOperands(parsed.error.issues);
});
