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
import { renderSaid, say } from '../messages/say';

/**
 * The refusal for a result pinched at a point the kernel cannot build
 * (ADR-034 property 4, ADR-110 ruling 5): the exact engine left one solid
 * touching itself at a point the validator does not take, or a seam where
 * the solids only touch. Pieces that touch one another at a point are not
 * refused: they are kept as separate solids, each with its own vertex
 * there (`splitPinchBetweenShells`, decided 2026-12-09), and one solid
 * touching itself at a point the validator takes is kept pinched.
 *
 * @internal
 */
export const PINCHED_RESULT_DETAIL =
    'The result would touch itself at a single point here in a way the kernel cannot build, so the model ' +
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
    // ADR-309 D3, decided 2026-12-17: one answer in every frame, so the BSP engine, whose answer here turns with the frame, is not asked.
    if (code === 'sew:coincidence-contradicts') {
        const said = renderSaid(say('coincidence-contradicts'));
        return { ok: false, reason: 'coincidence-contradicts', detail: said.detail ? `${said.message} ${said.detail}` : said.message };
    }
    return null;
}

/** The exact engine's refusals whose BSP numerical failure is reported as a result touching itself. */
const PINCHED_IF_BSP_FAILS: ReadonlySet<string> = new Set(['sew:seams-cross', 'sew:line-contact', 'imprint:point-touch']);

/**
 * The refusal for a cut with a piece narrower than the kernel can tell
 * apart at the solids' size: where one solid only grazes another (a curved
 * face pushed a few millionths past the other's flat face), the piece
 * between the seams is a sliver with no point clear of its edges.
 *
 * @internal
 */
export const SLIVER_RESULT_DETAIL =
    'One of these solids only grazes the other here, by less than the kernel can tell apart at this size, ' +
    'so the solids could not be combined and the model was left unchanged. ' +
    'Move one of them so they overlap by more, or not at all, and try again.';

/** The exact engine's refusals whose BSP numerical failure is reported as a sliver it cannot resolve. */
const SLIVER_IF_BSP_FAILS: ReadonlySet<string> = new Set(['classify:no-interior']);

/**
 * The refusal for a cut across a step or sliver face of one solid that is
 * narrower than the kernel can tell apart at the solids' size (a face
 * pushed in a few millionths, which the other solid crosses): the cut
 * cannot say which side of the other solid each part of it is on.
 *
 * @internal
 */
export const NARROW_FACE_DETAIL =
    'One of these solids has a step or sliver narrower than the kernel can tell apart at this size, ' +
    'and the other solid crosses it, so the solids could not be combined and the model was left unchanged. ' +
    'Push the narrow face flush or further, or move one solid so the other does not cross it, and try again.';

/** The exact engine's refusals whose BSP numerical failure is reported as a narrow face it cannot cut. */
const NARROW_FACE_IF_BSP_FAILS: ReadonlySet<string> = new Set(['classify:seams-do-not-divide']);

/**
 * The Boolean's refusal when the BSP engine refused `failure` after the
 * exact engine refused with `code`. Seams that cross where the solids'
 * surfaces touch (`sew:seams-cross`) are not a verdict on their own (the
 * imprint may have split one vertex in two, and the BSP engine may close
 * the solid), but where the BSP engine's soup does not close either
 * (`numerical-failure`), the result would touch itself there, and saying
 * so beats a numerical failure; so does a line the solids touch along
 * inside a face of one with surface kept on both sides
 * (`sew:line-contact`). A piece the exact engine found no point
 * inside of (`classify:no-interior`, narrower than its classification
 * tolerance) is a sliver where one solid grazes the other: where the BSP
 * engine's soup does not close either, that is said instead: a cut the
 * kernel's tolerance cannot decide is refused cleanly. So is a face of
 * one solid narrower than that tolerance which the other crosses
 * (`classify:seams-do-not-divide`). Any other refusal of the BSP engine (an
 * operand it does not take, an empty result) is its own answer and is
 * returned as it is.
 * @internal
 */
export function exactFallbackRefusal(
    code: string | undefined,
    failure: Extract<BooleanResult, { ok: false }>,
): Extract<BooleanResult, { ok: false }> {
    if (code === undefined || failure.reason !== 'numerical-failure') return failure;
    if (PINCHED_IF_BSP_FAILS.has(code)) return { ok: false, reason: 'non-manifold-result', detail: PINCHED_RESULT_DETAIL };
    if (SLIVER_IF_BSP_FAILS.has(code)) return { ok: false, reason: 'unsupported-input', detail: SLIVER_RESULT_DETAIL };
    if (NARROW_FACE_IF_BSP_FAILS.has(code)) return { ok: false, reason: 'unsupported-input', detail: NARROW_FACE_DETAIL };
    return failure;
}

/**
 * The refusal for a line the solids touch along inside a face of one,
 * with surface kept on both sides of it (`sew:line-contact`), where the
 * BSP fallback left a curved face as facets: the line lies on the true
 * surface, so the facets' chords let the other solid poke through by
 * their sag, and the re-fit cannot put the face back round the slit
 * (fuzz hunt ed0be730ed: a half cylinder inside a larger one, its corner
 * edge on the larger wall; the faceted wall lost 0.16% of the volume).
 * The exact engine's verdict is the result's: it would touch itself
 * along the line, as when the fallback's soup does not close.
 * @internal
 */
export function lineContactFaceted(code: string | undefined): Extract<BooleanResult, { ok: false }> {
    return exactFallbackRefusal(code, { ok: false, reason: 'numerical-failure', detail: '' });
}
