/**
 * The exact Boolean's refusals that are verdicts on the RESULT, not
 * failures of the engine. When the exact engine
 * refuses with one of these, the BSP engine is not asked: its soup can
 * close a solid the policy forbids (a result touching itself at a point,
 * ADR-034 property 4), or weld across a gap the imported part's accuracy
 * cannot carry (ADR-126 D2's cap, decision 2026-11-15), and its answer
 * would override the verdict. Every other refusal (an operand the engine
 * does not take, a seam it could not sew, a stage that failed) still hands
 * the Boolean to the BSP engine (ADR-118, decision).
 *
 * `sew:more-than-two-uses` is not one of them: it is the engine failing to
 * join two solids' edges at a seam as two uses of one edge, which ADR-110
 * allows and the BSP engine does (`joinSharedEdges`).
 * @internal
 */
import type { BooleanResult } from './MeshBoolean';

/**
 * The refusal for a result pinched at a point (ADR-034 property 4,
 * ADR-110 ruling 5): fans of faces meeting at a vertex with no edge
 * between them, as when one cylinder lies inside another touching its
 * wall at a single point. The shape is right; a solid is not allowed to
 * touch itself, or another solid, at a point only.
 *
 * @internal
 */
export const PINCHED_RESULT_DETAIL =
    'The result would touch itself at a single point, which a solid cannot do, so the model ' +
    'was left unchanged. Move one of the solids so they overlap or stay apart there. ' +
    'Tag: manifold-vertex-fan';

/**
 * The refusal for a cut the imported part's own accuracy cannot carry
 * (ADR-126 D2): the exact engine would have to let a vertex or seam stand
 * off its face by more than the cap (1e-4 of the body's size), because
 * the file's edge already lies that far off its surface. The cap is the
 * STEP reader's too (decision 2026-11-15: no absolute floor, so a
 * small body's larger gaps stay refused).
 *
 * @internal
 */
export const TOLERANCE_OVER_CAP_DETAIL =
    'This part of the imported model is not accurate enough to cut here: its edges stand off ' +
    'their surfaces by more than the kernel accepts on a body this small, so the model was left unchanged.';

/** The exact engine's refusals that mean the result touches itself (ADR-034 property 4). */
const PINCHED_REFUSALS: ReadonlySet<string> = new Set(['validate:pinched', 'sew:touches-itself']);

/** The exact engine's refusals that mean the cut needs a tolerance over the cap (ADR-126 D2, D6). */
const OVER_CAP_REFUSALS: ReadonlySet<string> = new Set(['imprint:tolerance-over-cap', 'sew:tolerance-over-cap']);

/**
 * The Boolean's refusal for an exact-engine refusal (`stage:reason`, as
 * `BooleanEngineReport.exactRefusal` writes it) that is a policy verdict,
 * or `null` when the BSP engine may answer instead.
 * @internal
 */
export function exactPolicyRefusal(code: string | undefined): Extract<BooleanResult, { ok: false }> | null {
    if (code === undefined) return null;
    if (PINCHED_REFUSALS.has(code)) return { ok: false, reason: 'non-manifold-result', detail: PINCHED_RESULT_DETAIL };
    if (OVER_CAP_REFUSALS.has(code)) return { ok: false, reason: 'tolerance-over-cap', detail: TOLERANCE_OVER_CAP_DETAIL };
    return null;
}

/** The exact engine's refusals whose BSP numerical failure is reported as a result touching itself. */
const PINCHED_IF_BSP_FAILS: ReadonlySet<string> = new Set(['sew:seams-cross']);

/**
 * The Boolean's refusal when the BSP engine refused `failure` after the
 * exact engine refused with `code`. Seams that cross where the solids'
 * surfaces touch (`sew:seams-cross`) are not a verdict on their own (the
 * imprint may have split one vertex in two, and the BSP engine may close
 * the solid), but where the BSP engine's soup does not close either
 * (`numerical-failure`), the result would touch itself there, and saying
 * so beats a numerical failure. Any other refusal of the BSP engine (an
 * operand it does not take, an empty result) is its own answer and is
 * returned as it is.
 * @internal
 */
export function exactFallbackRefusal(
    code: string | undefined,
    failure: Extract<BooleanResult, { ok: false }>,
): Extract<BooleanResult, { ok: false }> {
    return code !== undefined && PINCHED_IF_BSP_FAILS.has(code) && failure.reason === 'numerical-failure'
        ? { ok: false, reason: 'non-manifold-result', detail: PINCHED_RESULT_DETAIL }
        : failure;
}
