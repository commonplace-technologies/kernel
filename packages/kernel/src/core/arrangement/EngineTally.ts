/**
 * Plan 080 P0: a count of which engine decides each flat face, read by
 * `scripts/arrangement/engine-tally.mjs` so the plan's numbers can be
 * taken again. Off unless a sink is set; a tally costs one null check.
 *
 * Events (each counted once per call):
 * - `arrangement`: a plane's arrangement wrote faces (`ArrangementSync.runSync`).
 * - `face-region`: a face re-derived by face tracing on the vertex rotation
 *   system (`FaceRegion.rebuildFaceRegion`).
 * - `imprint-stretch:flat` / `imprint-stretch:curved`: the imprint split one
 *   face along one stretch of a curve (`ImprintStretch.splitStretch`).
 * - `draw:routed` / `draw:plain`: a straight draw, and whether any piece
 *   of it was a plain line (`drawPlainLine`).
 * - `divide:plain`: a plain line divided a flat face (`PlainDivide.ts`;
 *   counted under the test runner only).
 * - `erase:routed` / `erase:wire` / `erase:kill` / `erase:edges`: an
 *   erase, and whether the arrangement took it, it merged nothing
 *   (`BoundaryErase`: free wires only, or faces killed), or it went
 *   edge by edge (`eraseEdgeByEdge`). With `erase:edges`, `erase:edges:<kinds>`
 *   names the kinds of edge asked for (`wire`, `open`, `angled`,
 *   `coplanar`, `same-face`, `curved`, `radial`, `nonflat-face`), joined
 *   by `+`.
 * - `plane:<merge>-<cluster>`: two flat faces the coplanar merge judged,
 *   with its verdict and the cluster plane test's (`yes` or `no`), so the
 *   two can be compared; `plane-facets:…` for a merge of facets, which
 *   joins faces within the render deviation of one plane by design.
 *
 * Counts include calls made while a route is tried on the mesh and rolled
 * back (`LiveSpeculation.probeOnMesh`).
 * @internal
 */

let sink: ((event: string) => void) | null = null;

/**
 * Sets the function each tally goes to, or `null` to stop counting.
 * @internal
 */
export function setEngineTally(fn: ((event: string) => void) | null): void {
    sink = fn;
}

/**
 * Whether tallies are being counted: a caller whose event costs work to
 * name asks first.
 * @internal
 */
export function engineTallyOn(): boolean {
    return sink !== null;
}

/**
 * Counts one `event`.
 * @internal
 */
export function tallyEngine(event: string): void {
    sink?.(event);
}
