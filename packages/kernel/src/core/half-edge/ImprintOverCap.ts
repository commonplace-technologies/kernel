import type { HalfEdgeMesh } from './HalfEdgeMesh';

/**
 * Rule 35's "tolerance over the cap" error, as the rule writes it
 * (`ToleranceRule.checkTolerances`), recorded per mesh so a caller tells
 * it from every other error by what the rule found, not by parsing the
 * text. The last run of the rule on a mesh replaces its set.
 */
const overCapByMesh = new WeakMap<HalfEdgeMesh, Set<string>>();

/**
 * Start a run of rule 35 on `mesh`: forget what an earlier run found.
 * @internal
 */
export function beginOverCapRun(mesh: HalfEdgeMesh): void {
    overCapByMesh.delete(mesh);
}

/**
 * The error rule 35 reports for an entity whose tolerance `tol` is over
 * the cap `cap`, recorded as an over-cap error of `mesh`.
 * @internal
 */
export function overCapError(mesh: HalfEdgeMesh, what: string, tol: number, cap: number): string {
    const message = `${what}: [rule35] tolerance ${tol} is over the cap ${cap}`;
    let set = overCapByMesh.get(mesh);
    if (!set) overCapByMesh.set(mesh, (set = new Set()));
    set.add(message);
    return message;
}

/**
 * Whether an operand fails its check after the imprint only because the
 * imported part is less accurate than ADR-126 D2's cap allows (1e-4 of
 * the body's bounding-box diagonal), so the exact Boolean refuses
 * `tolerance-over-cap` rather than `invalid`: every error in `errs`
 * (`validateMesh` on `mesh` after the imprint) is one rule 35 reported as
 * a tolerance over the cap. A vertex the cut puts on an imported edge
 * stands off its face as far as the file's edge does
 * (`SplitVertexOffPatch`), and a file's edge may stand off its surface by
 * more than the cap where rule 27(c) let its curve sag by a fraction of
 * the surface's own (larger) size (ABC 00068663: 6.1e-7 on a body 3.2e-3
 * across, its patch 6.5e-2 across).
 * @internal
 */
export function failsOnlyOverCap(mesh: HalfEdgeMesh, errs: readonly unknown[]): boolean {
    const overCap = overCapByMesh.get(mesh);
    return errs.length > 0 && overCap !== undefined && errs.every((e) => overCap.has(String(e)));
}
