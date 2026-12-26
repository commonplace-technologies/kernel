/**
 * What a Boolean asked exact-first answers when the exact engine refused
 * (`MeshBoolean.shellsBoolean`): a facet-free BSP answer, or a refusal in
 * plain words (decided 2026-12-18: no faceted answer; each refusal left
 * is a case to solve exactly, kernel issue tracker "Zero Boolean
 * refusals").
 * @internal
 */
import type { HalfEdgeMesh } from '../half-edge/HalfEdgeMesh';
import { validateMesh } from '../half-edge/MeshValidator';
import { toleranceContext } from '../ToleranceContext';
import { pinchedVertices } from '../half-edge/PinchedVertices';
import { splitPinchBetweenShells } from '../half-edge/SplitPinchBetweenShells';
import { say, sentences } from '../messages/say';
import { exactPolicyRefusal, exactRefusalSaid, PINCHED_RESULT_DETAIL } from './ExactBooleanPolicy';
import type { BooleanEngineReport, BooleanOptions, BooleanResult, BspEngineTally } from './MeshBoolean';
import { SUB_TOLERANCE_DETAIL, subToleranceEdgeOn } from './OperandRepair';
import { emptyRefitReport } from './RefitReportStart';
import { fallbackFidelity } from './FallbackFidelity';
import { isWholeOperandAnswer } from './ContainedOperand';
import { beyondRefit } from './RefitReach';
import type { BooleanOp } from './Recombine';

/**
 * The Boolean's answer when the exact engine refused (`engine.exactRefusal`).
 * In order:
 *  - a verdict on the result (it would touch itself at a point the kernel
 *    cannot build, ADR-034 property 4; the cut needs a tolerance over
 *    ADR-126 D2's cap; two vertices judged one point and apart, ADR-309)
 *    keeps its own reason;
 *  - an operand with an edge shorter than the tolerance on the other's
 *    surface is said as such (`OperandRepair.ts`), the same in every frame
 *    (fuzz hunt 4293349a53: a step of 7e-7 left by a jittered cylinder);
 *  - an engine not loaded yet is said as still loading;
 *  - unless the caller asked `exactOnly` (`asked` null) or an operand has
 *    a face past the re-fit's reach (`RefitReach.ts`), the BSP engine
 *    with the curved re-fit: its answer is kept only where NOTHING is left
 *    faceted (`stillFacetedCount` zero, no rim left as chords): every
 *    curved face back on its own surface, every cut a curve on it, and
 *    the answer a valid solid at the caller's own linear tolerance
 *    (`callerLinear`), not only at the operands' coarser weld the engines
 *    ran at. A BSP soup of two overlapping shells (Thingi10K 103283, a
 *    compound of polyhedra) left two corners 6e-5 apart on a face, past
 *    the 5.5e-5 weld, and its outline crossed itself between them: valid
 *    at the weld, and refused by every check the caller runs at 1e-6. A
 *    polyhedral pair's soup is exact as it is. A refusal of its own (an
 *    operand it does not take, an operand whose surface crosses itself,
 *    `OperandRepair.ts`; nothing kept) is its answer;
 *  - otherwise, a union or intersection the exact engine answers with its
 *    operands swapped (`swapped`), and failing that (decided 2026-12-18:
 *    no faceted answer) a refusal: in
 *    plain words where the exact engine's code names what is in the way
 *    (`exactRefusalSaid`), else `exact-refused`, its code on `engine`.
 *
 * Without a fallback (`exactOnly`), `contained` is asked first: one
 * operand lying within the other is the answer, that operand or the
 * other whole (`ContainedOperand.ts`), nothing cut.
 * @internal
 */
export function exactRefusalAnswer(
    op: BooleanOp, a: HalfEdgeMesh, b: HalfEdgeMesh, engine: BooleanEngineReport,
    asked: ((options: BooleanOptions) => BooleanResult) | null, options: BooleanOptions,
    tally: Pick<BspEngineTally, 'fallback' | 'refused'>, contained: () => BooleanResult,
    swapped: { exact: () => BooleanResult | string | null; fallback: (options: BooleanOptions) => BooleanResult } | null = null,
    callerLinear: number | null = null,
): BooleanResult {
    const code = engine.exactRefusal;
    // The exact engine did not find where the solids cross, on an operand with a face the re-fit cannot take in good
    // time: the BSP engine is not asked (`RefitReach.ts`). A crossing with no curve, and seams with no partner on the
    // other operand: ABC 00068663's box cut had the first until its thread's crossings were found, then the second, and
    // ran the BSP engine for ten minutes.
    const unfound = asked !== null && (code === 'imprint:surface-kind-unsupported' || code === 'imprint:unpartnered') && (beyondRefit(a) || beyondRefit(b));
    const fallback = unfound ? null : asked;
    const policy = exactPolicyRefusal(code);
    if (policy) return policy;
    if (subToleranceEdgeOn(a, b) || subToleranceEdgeOn(b, a)) return { ok: false, reason: 'unsupported-input', detail: SUB_TOLERANCE_DETAIL };
    if (code === 'skip:not-loaded') return { ok: false, reason: 'exact-refused', detail: sentences(say('boolean.loading')), engine };
    const why = code ?? 'unknown';
    // The first fidelity check a facet-free answer failed, for the refusal's report (`FallbackFidelity.ts`).
    let unfaithful: string | undefined;
    // The BSP engine's answer, run with the curved re-fit: kept only where nothing is left faceted.
    // `order` is the operands as the BSP engine was given them: its report names them `A` and `B`.
    const run = (bsp: (options: BooleanOptions) => BooleanResult, order: { A: HalfEdgeMesh; B: HalfEdgeMesh }): { r: BooleanResult; facetFree: boolean } => {
        const report = emptyRefitReport();
        const r = bsp({ ...options, refitCurvedFaces: true, refitReport: report });
        let facetFree = r.ok && report.stillFacetedCount === 0 && (report.chords?.length ?? 0) === 0;
        // Facet-free is not enough: the answer is held to measures read off the exact operands.
        const off = r.ok && facetFree && !isWholeOperandAnswer(r.mesh) ? fallbackFidelity(op, a, b, r.mesh, report.refitted, order) : null;
        if (off) { facetFree = false; unfaithful ??= off.code; }
        // A solid at the operands' weld is not enough either: the caller checks it at its own tolerance.
        if (r.ok && facetFree && callerLinear !== null && callerLinear < toleranceContext.linear
            && toleranceContext.withLinear(callerLinear, () => validateMesh(r.mesh, '+1', { expectClosed: true }).length > 0)) {
            facetFree = false;
            unfaithful ??= 'fidelity:invalid-at-caller-tolerance';
        }
        if (options.refitReport && facetFree) Object.assign(options.refitReport, report);
        // Pieces touching at one point they share become separate solids, each
        // with its own vertex there, as on the exact engine (ADR-034 property
        // 4, decided 2026-12-09); one solid touching itself at a point is kept.
        if (r.ok && facetFree && pinchedVertices(r.mesh).length > 0) splitPinchBetweenShells(r.mesh);
        // A kept answer built from the BSP engine's triangles is marked as re-fitted where any face was.
        return { r: r.ok ? { ...r, engine: report.refitted.length > 0 ? { ...engine, used: 'refitted' } : engine } : r, facetFree };
    };
    // A union or intersection asked once more with its operands swapped: the exact engine, then the BSP engine.
    // A BSP soup that did not close in one order is not asked again in the
    // other (it costs as much again and has not closed there either).
    // The exact engine's refusal code the other way round, where it refused there too.
    let swappedCode: string | undefined;
    const swappedAnswer = (bspFailed: boolean): BooleanResult | null => {
        if (!swapped) return null;
        const asked = swapped.exact();
        const exact = typeof asked === 'string' ? null : asked;
        if (typeof asked === 'string') swappedCode = asked;
        if (exact || !fallback || bspFailed) return exact;
        const other = run(swapped.fallback, { A: b, B: a });
        return other.facetFree ? other.r : null;
    };
    const refused = (bspFailed = false): BooleanResult => {
        const other = swappedAnswer(bspFailed);
        if (other) return other;
        tally.refused[why] = (tally.refused[why] ?? 0) + 1;
        // Both orders' codes, in one order whichever came first, so a union
        // or intersection refuses in the same words both ways round (fuzz
        // hunt 4293349a53: seams crossing at a touch one way, a seam's
        // halves running the same way the other).
        const codes = [code, swappedCode].filter((c): c is string => c !== undefined).sort();
        // Seams that cross where the solids touch, which the BSP engine's
        // soup does not close either: the result would touch itself there.
        if (bspFailed && codes.includes('sew:seams-cross')) return { ok: false, reason: 'non-manifold-result', detail: PINCHED_RESULT_DETAIL };
        const said = codes.map(exactRefusalSaid).find((r) => r !== null);
        if (said) return said;
        return { ok: false, reason: 'exact-refused', detail: sentences(say('boolean.exact-refused')), engine: unfaithful ? { ...engine, fallbackRefusal: unfaithful } : engine };
    };
    // Seams were found and do not close: neither operand lies whole in the other.
    if (unfound && code === 'imprint:unpartnered') return refused();
    if (!fallback) {
        const whole = contained();
        return whole.ok || whole.reason === 'empty-result' ? whole : refused();
    }
    tally.fallback[why] = (tally.fallback[why] ?? 0) + 1;
    const { r, facetFree } = run(fallback, { A: a, B: b });
    if (!r.ok) return r.reason === 'numerical-failure' ? refused(true) : r;
    return facetFree ? r : refused();
}
