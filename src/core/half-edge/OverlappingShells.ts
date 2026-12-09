/**
 * Closed shells of one positive operand that run through each other
 * (a mesh soup's parts), found and united for the single-pair composer
 * (the polyhedral composer's
 * `uniteOverlappingShells`).
 */
import { relativeCoincidenceTolerance } from '../math/ScaleRelativeTolerance';
import { APPROXIMATION_REL } from '../math/tolerances/basis';
import { hypot3 } from '../math/hypot';

/**
 * A manifold `boundingBox()`.
 * @internal
 */
export type Box3Like = { min: [number, number, number]; max: [number, number, number] };
/** Whether boxes `a` and `b` overlap by more than `margin` on every axis. */
function overlaps(a: Box3Like, b: Box3Like, margin: number): boolean {
    return [0, 1, 2].every((k) => Math.min(a.max[k], b.max[k]) - Math.max(a.min[k], b.min[k]) > margin);
}

/**
 * The parts of `manifold` (`decompose`) and the groups of those whose
 * boxes overlap, by more than the weld on every axis, each other and
 * `near` (the negative's box); `null`, with the parts freed, when no two
 * do. A positive operand is every closed shell of the host, and shells of
 * a mesh soup can run through each other (Thingi10K 1017019: bars through
 * a frame; 61201): manifold reads its input as one surface that does not
 * cross itself, so where the cut reaches such shells it may return faces
 * lying on each other whose merged boundary crosses itself. Parts that
 * only touch or stand apart are not grouped, so two shells placed against
 * each other stay two (ADR-034 row 4); nor are parts the cut does not
 * reach.
 * @internal
 */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
export function overlappingParts(manifold: any, near: Box3Like): { parts: any[]; group: number[] } | null {
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const parts: any[] = manifold.decompose();
    const free = (): null => { for (const p of parts) p.delete(); return null; };
    if (parts.length < 2) return free();
    const boxes = parts.map((p) => p.boundingBox() as Box3Like);
    const whole = manifold.boundingBox() as Box3Like;
    const margin = relativeCoincidenceTolerance(hypot3(whole.max[0] - whole.min[0], whole.max[1] - whole.min[1], whole.max[2] - whole.min[2]));
    const group = parts.map((_, i) => i);
    const find = (i: number): number => { while (group[i] !== i) i = group[i] = group[group[i]]; return i; };
    let joined = false;
    for (let i = 0; i < parts.length; i++) {
        if (!overlaps(boxes[i], near, margin)) continue;
        for (let j = i + 1; j < parts.length; j++) {
            if (overlaps(boxes[i], boxes[j], margin) && overlaps(boxes[j], near, margin) && find(i) !== find(j)) {
                group[find(i)] = find(j);
                joined = true;
            }
        }
    }
    if (!joined) return free();
    return { parts, group: parts.map((_, i) => find(i)) };
}

/**
 * `manifold` with each group of {@link overlappingParts} united
 * (`Manifold.union`) and the other parts as they were. Frees `manifold`
 * and the parts. A united group is simplified within the fit tolerance
 * (`APPROXIMATION_REL` of the operand's diagonal): a soup's parts that
 * meet along a face are often a few float32 steps apart there (Thingi10K
 * 61201: 6e-5 on a 100-unit part), and their union keeps that crack as a
 * needle in the merged face's outline that crosses the outline beside it.
 * @internal
 */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
export function unitedParts(wasm: any, manifold: any, { parts, group }: { parts: any[]; group: number[] }): any {
    const whole = manifold.boundingBox() as Box3Like;
    const simplifyBy = APPROXIMATION_REL * hypot3(whole.max[0] - whole.min[0], whole.max[1] - whole.min[1], whole.max[2] - whole.min[2]);
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const groups = new Map<number, any[]>();
    parts.forEach((p, i) => { const g = groups.get(group[i]); if (g) g.push(p); else groups.set(group[i], [p]); });
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const owned: any[] = [];
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const kept: any[] = [];
    try {
        for (const g of groups.values()) {
            if (g.length === 1) { kept.push(g[0]); continue; }
            const union = wasm.Manifold.union(g);
            owned.push(union);
            const simple = union.simplify(simplifyBy);
            owned.push(simple);
            kept.push(simple);
        }
        return wasm.Manifold.compose(kept);
    } finally {
        for (const p of [...parts, ...owned]) p.delete();
        manifold.delete();
    }
}

/**
 * The positive operand of a cut by a negative whose box is `near`, and
 * whether it holds shells that run through each other there
 * ({@link overlappingParts}); those are united ({@link unitedParts}) when
 * `unite`. Manifold reads its input as one surface that does not cross
 * itself, so a cut through such shells may come back invalid: the caller
 * checks the result and composes again with `unite` when it is.
 * @internal
 */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
export function positiveForCut(wasm: any, manifold: any, near: Box3Like, unite: boolean): { manifold: any; overlapping: boolean } {
    const parts = overlappingParts(manifold, near);
    if (!parts) return { manifold, overlapping: false };
    if (unite) return { manifold: unitedParts(wasm, manifold, parts), overlapping: true };
    for (const p of parts.parts) p.delete();
    return { manifold, overlapping: true };
}
