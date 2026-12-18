/**
 * The exact Boolean's refusals, said for a person. Some are verdicts on
 * the RESULT, not failures of the engine (`exactPolicyRefusal`): the
 * result would touch itself at a point (ADR-034 property 4), or the cut
 * needs a tolerance the imported part's accuracy cannot carry (ADR-126
 * D2's cap, decision 2026-11-15). Others are cases the engine does not
 * solve, some said in plain words (`exactRefusalSaid`): a sliver, solids
 * touching along a line. Since 2026-12-18 the BSP engine answers none of them: its
 * answer left curved faces as flat facets (decided 2026-12-18, each
 * refusal left is a case to solve exactly).
 *
 * `sew:more-than-two-uses` is not a verdict: it is the engine failing to
 * join two solids' edges at a seam as two uses of one edge, which ADR-110
 * allows.
 * @internal
 */
import type { BooleanResult } from './MeshBoolean';
import { renderSaid, say, sentences } from '../messages/say';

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
export const PINCHED_RESULT_DETAIL = sentences(say('boolean.pinched'));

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
export const TOLERANCE_OVER_CAP_DETAIL = sentences(say('boolean.tolerance-over-cap'));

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

/**
 * The refusal for two solids that touch along a line inside a face of
 * one, with surface kept on both sides of it (`sew:line-contact`).
 * @internal
 */
export const LINE_CONTACT_DETAIL = sentences(say('boolean.line-contact'));

/**
 * The refusal for a cut with a piece narrower than the kernel can tell
 * apart at the solids' size: where one solid only grazes another (a curved
 * face pushed a few millionths past the other's flat face), the piece
 * between the seams is a sliver with no point clear of its edges.
 *
 * @internal
 */
export const SLIVER_RESULT_DETAIL = sentences(say('boolean.sliver'));

/**
 * The Boolean's refusal, in plain words, for an exact-engine refusal
 * `code` that names what is in the way, or `null` (the caller then says
 * only that the kernel could not work out where the solids meet). A point
 * the solids touch at (`imprint:point-touch`) would leave the result
 * touching itself there (ADR-110); a line the solids touch along
 * inside a face of one, with surface kept on both sides
 * (`sew:line-contact`), is said as such. A piece the exact engine found no
 * point inside of (`classify:no-interior`, narrower than its
 * classification tolerance) is a sliver where one solid grazes the other.
 * Seams that cross (`sew:seams-cross`) or that do not divide a face
 * (`classify:seams-do-not-divide`) say nothing a person can act on: the
 * imprint may have split one vertex in two, or left a wire, so they get
 * no sentence of their own.
 * @internal
 */
export function exactRefusalSaid(code: string | undefined): Extract<BooleanResult, { ok: false }> | null {
    if (code === 'imprint:point-touch') return { ok: false, reason: 'non-manifold-result', detail: PINCHED_RESULT_DETAIL };
    if (code === 'sew:line-contact') return { ok: false, reason: 'non-manifold-result', detail: LINE_CONTACT_DETAIL };
    if (code === 'classify:no-interior') return { ok: false, reason: 'unsupported-input', detail: SLIVER_RESULT_DETAIL };
    return null;
}
