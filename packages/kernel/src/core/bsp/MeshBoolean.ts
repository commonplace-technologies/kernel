/**
 * ADR-036 Phase 7 — public Boolean entry points (`meshUnion` /
 * `meshIntersection` / `meshDifference`).
 *
 * The ADR committed the `BooleanResult` API surface up front (see
 * §"API surface"), but Phases 1–6 only shipped the *internal* pipeline
 * stages — `tessellateMeshForBsp` → `buildBspTree` → `recombine` →
 * `assembleBrep`. This module is the thin composition that wires those
 * stages into the three public functions Phase 7's UI calls. It writes
 * no geometry of its own; it orchestrates the existing kernel primitives
 * and wraps the outcome in the structured {@link BooleanResult} the ADR
 * promised.
 *
 * **Pipeline (per call):**
 *
 *   1. {@link tessellateMeshForBsp} each operand into a flat
 *      `BspPolygon[]` (mesh ids `'A'` / `'B'`), preserving a
 *      `sourceFace` back-pointer on every triangle.
 *   2. A BSP tree of each polygon list ({@link lazyBspTree}: the
 *      `buildBspTree` tree, each node built when step 3 first reaches it,
 *      and only the part the other operand can reach kept).
 *   3. {@link recombine} the two classification passes for the requested
 *      operation (the Thibault-Naylor selection table + the ADR-036
 *      coplanar-overlap resolver).
 *   4. {@link assembleBrep} the recombined triangle list back into a
 *      wired `HalfEdgeMesh`, with `retagSurfaces: true` so the result's
 *      faces recover their parametric face-kind descriptors (Phase 6
 *      re-tagging) rather than collapsing to raw planar triangles.
 *   5. Validate the assembled mesh and map any failure onto a structured
 *      `{ ok: false, reason, detail }` result.
 *
 * **Why this lives in the kernel, not the UI hook.** The UI (Phase 7's
 * the Boolean operation hook) should call one function and get back a
 * mesh-or-structured-failure — it must not have to know about BSP trees,
 * tessellation gateways, or the recombination table. Keeping the
 * composition here also lets the kernel test suite exercise the public
 * contract directly (`MeshBoolean.test.ts`) independent of React.
 *
 * **Topology-divergence guard (a kept runtime safety net).** The
 * recombined *triangle soup* assembles into a watertight shell, and the
 * Phase-6 coplanar-merge pass that `retagSurfaces` runs to recover
 * parametric face kinds must preserve that shell's topology exactly.
 * Crucially, `validateMesh` cannot prove it did: a merge that mis-wired
 * the shell into extra components or a spurious genus can still leave
 * every edge twinned and the genus integral, so it passes every
 * structural rule. (This is not hypothetical — earlier in ADR-036 the
 * merge corrupted general-position overlap exactly this way, before a
 * chain of kernel fixes closed the gap.)
 *
 * So rather than trust the validator, this module assembles the result
 * BOTH ways — once plain (no merge, topologically faithful to the
 * recombined triangles) and once with `retagSurfaces` (merge + face-kind
 * recovery) — and compares their Euler–Poincaré invariants
 * (connected-component count + per-component genus + Euler
 * characteristic). On the current kernel the two agree for the supported
 * configurations, so the guard is transparent and the result returns
 * *with* its face-kind tags intact. It stays in place as defense in
 * depth: should any future merge change ever silently diverge the
 * topology, the guard turns it into a clean structured `{ ok: false,
 * reason: 'numerical-failure' }` (detail prefixed `open-result`) — a
 * non-destructive message that leaves the scene untouched — rather than
 * handing the user a corrupt mesh.
 *
 * The guard is two-sided since an earlier change: the cross-engine corpus'
 * through-tunnel member showed the converse blind spot — a merge
 * corruption (a face's inner-loop root left dangling by `killVertex`)
 * that PRESERVED every Euler count while failing `validateMesh`'s
 * loop-closure rule. Neither check subsumes the other, so the merged
 * mesh must pass both the Euler-invariant comparison and a full
 * `validateMesh(…, { expectClosed: true })` before it is returned.
 *
 * @see ./Recombine.ts
 * @see ./AssembleBrep.ts
 * @see ./TessellationGateway.ts
 * @see ADR-036
 */

// The edit lane (its first-paint rule, Tier 1): registered before any edit here.
import { say, sentences } from '../messages/say';
import { sentencesAtLoad } from '../messages/sayAtLoad';
import { Box3, Vector3 } from '../math/linear';
import { TOLERANCES } from '../math/KernelTolerances';
import { ruledChainStrips } from '../half-edge/RuledChainStrips';
import '../half-edge/registerEditLane';
import { loadRadialRing, meshStoresRadialRing, requireRadialEdgeOps } from '../half-edge/RadialRingCore';
import { loadDevelopedArcEvaluator } from '../half-edge/DevelopedArcCore';
import { loadFaceArea } from '../half-edge/FaceAreaCore';
import { loadPinchedLoops } from '../half-edge/PinchedLoopsCore';
import { loadCurveIntersectionSolver } from '../math/CurveIntersection';
import { loadFaceIntersectionSolver } from '../math/FaceIntersection';
import { findSolidShells, solidShellsKeepingIds } from '../half-edge/DisjointShells';
import { computeFaceBoundingSphere, type FaceBoundingSphere } from '../half-edge/FaceBounds';
import type { HalfEdge, HalfEdgeMesh } from '../half-edge/HalfEdgeMesh';
import { forgetRefusedPair } from '../half-edge/ImprintPairOrder';
import { joinCoincidentShells } from '../half-edge/JoinCoincidentShells';
import { validateMesh, computeEulerPoincareCounts, computeSignedVolume, type EulerPoincareCounts } from '../half-edge/MeshValidator';
import { resultThinnerThanWeld } from './WeldThinShells';
import { foldedBackLoop } from '../half-edge/FoldedBackLoop';
import {
    tessellateMeshForBsp,
    BooleanTessellationRejection,
} from './TessellationGateway';
import { lazyBspTree, reachBoxOf } from './LazyBspTree';
import { recombine, type BooleanOp } from './Recombine';
import { bspWithOperandRepair } from './OperandRepair';
import { emptyResultDetail } from './ExactBooleanPolicy';
import { assembleBrep, weldBooleanSoup } from './AssembleBrep';
import { type TrimmedRailRefitReport } from './TrimmedRailRefit';
import { emptyRefitReport } from './RefitReportStart';
import { carrySheetsOntoResult, type CarriedSheets } from './SheetImprint';
import { kernelPart } from '../kernelPart';
import type * as ExactBooleanModule from './ExactBoolean';
import { containedOperandAnswer } from './ContainedOperand';
import { booleanBandFor, booleanChord, bspWeld, withBooleanBand, operandWelds, retryAtJointWeld, retryAtTrimWeld, withOperandWeld, type BooleanBand } from './BooleanScale';
import { exactRefusalAnswer } from './ExactRefusalAnswer';
import { polygonsVolume, volumeOutOfBounds } from './VolumeBounds';
import { BOOLEAN_VOLUME_BOUND_REL } from '../math/tolerances/halfEdge';
import { clearRingEntries } from '../half-edge/LinkSplice';
import { faceLineageListening, holdFaceLineage } from '../half-edge/FaceLineage';
import { exactShellByShell } from './ShellwiseBoolean';
import { splitWarpedFlatFaces } from './WarpedFaceSplit';
import { flipNeedleTriangles } from './NeedleFaceFlip';
import { thinOverlapAnswer } from './ThinOverlapTouch';
import { toleranceContext } from '../ToleranceContext';

// What a caller of the curved re-fit needs beside the three entry points
// (the hooks reach this module through one lazy import).
export { carriesCurvature, facetedReason } from './CurvedOperand';
export { emptyRefitReport } from './RefitReportStart';

/**
 * Result of a Boolean operation, or a structured failure. Matches the
 * surface committed in ADR-036 §"API surface".
 *
 * On `ok: false`, `reason` is a coarse machine-readable class and
 * `detail` is a human-readable explanation suitable for surfacing in a
 * toast / status message.
 * @internal
 */
export type BooleanResult =
    | {
          /** The Boolean was made. */
          readonly ok: true;
          /** The result. */
          readonly mesh: HalfEdgeMesh;
          /**
           * ADR-110 Q6 — the operands' attached sheets (a fin on a solid's
           * edge) carried onto the result: how many of their edges were
           * joined to a result edge again, and how many were left free (the
           * Boolean cut their edge away). Absent when no operand had one.
           */
          readonly sheets?: {
              /** Edges of the operands' attached sheets joined to a result edge again. */
              readonly attached: number;
              /** Edges of the operands' attached sheets left free, because the Boolean cut away the edge they were on. */
              readonly loose: number;
          };
          /**
           * ADR-118 slice 4 — which engine made the result, present when
           * the caller asked for the exact one first
           * (`BooleanOptions.exactFirst`): `'exact'` (classify and select
           * on the exact pieces), `'refitted'` (the soup with curved faces
           * re-fitted, checked against the operands) or `'bsp'` (the soup,
           * nothing re-fitted), and for the last two, why the exact engine
           * did not return the result:
           * an upfront skip (`skip:<reason>`, nothing was tried) or its
           * refusal (`<stage>:<reason>`).
           */
          readonly engine?: BooleanEngineReport;
      }
    | {
          ok: false;
          /** Why the Boolean was not made: a class a program can branch on. */
          readonly reason:
              | 'empty-result'
              | 'disjoint'
              | 'numerical-failure'
              | 'unsupported-input'
              // The result would touch itself at a point (ADR-034 property 4): the exact engine's verdict.
              | 'non-manifold-result'
              // The cut would need a tolerance over ADR-126 D2's cap: the exact engine's verdict.
              | 'tolerance-over-cap'
              // The Boolean judged two vertices one point and also apart, an answer that would turn with the frame (ADR-309).
              | 'coincidence-contradicts'
              // An operand's surface passes through or folds onto itself: it bounds no one volume (`OperandRepair.ts`).
              | 'invalid-solid'
              // An operand is a solid turned inside out: its faces face in, so it bounds a negative volume.
              | 'inverted-operand'
              // The exact engine refused (with `exactOnly`, or where the BSP fallback's answer was faceted). The engine's own code is on `engine`.
              | 'exact-refused';
          /** A sentence saying why, for a person. */
          readonly detail: string;
          /** With `reason: 'exact-refused'`: the exact engine's report, its refusal code (`stage:reason`) included. */
          readonly engine?: BooleanEngineReport;
      };

/**
 * Which engine made a Boolean's result (ADR-118 slice 4).
 * @internal
 */
export interface BooleanEngineReport {
    /**
     * Which engine made the result: the exact one, or the BSP tree's;
     * `refitted` where the BSP tree's triangles had curved faces put back
     * on their surfaces and the answer passed the fidelity checks
     * (`FallbackFidelity.ts`): built from an approximation, then checked.
     */
    readonly used: 'exact' | 'bsp' | 'refitted';
    /** Why the exact engine did not return the result (`used: 'bsp'` or `'refitted'`). */
    readonly exactRefusal?: string;
    /** On a refusal: the fidelity check a facet-free BSP answer failed (`fidelity:<reason>`). */
    readonly fallbackRefusal?: string;
    /** Milliseconds the exact engine spent, skip or refusal included. */
    readonly exactMs: number;
}

/**
 * Options for the three Boolean entry points.
 * @internal
 */
export interface BooleanOptions {
    /**
     * ADR-026 §G — put each curved wall a cutter trimmed back on its
     * source surface (the source kind again when only holes were cut,
     * `trimmed-rail` otherwise), instead of the faceted band. Default
     * `false` (ADR-026 §G.5's gate): a caller asks for it. Solidify, Bake
     * Union / Bake Subtract / Intersect, the Offset rail sweep and drill,
     * and the package's `meshUnion` / `meshDifference` / `meshIntersection`
     * do; a call of this module alone does not. The `trimmed-rail`
     * implementation is lazy; `await loadDevelopedArcEvaluator()` first,
     * or the re-fit cannot be validated and the faceted result is kept.
     */
    readonly refitCurvedFaces?: boolean;
    /**
     * Filled with what the re-fit did. `leftFaceted` is the number of
     * faces of the RETURNED mesh that are still flat facets of a curved
     * source, whichever assembly was returned: zero is the only value
     * that means "nothing curved was faceted".
     */
    readonly refitReport?: TrimmedRailRefitReport;
    /**
     * ADR-118 D1 — run the exact classify-and-select engine
     * (`ExactBoolean.exactBoolean`) on the closed shells first, with its
     * retries (`tryExact`), and where it refuses, the BSP engine with the
     * curved re-fit, its answer kept only where nothing is left faceted
     * (`exactRefusal`; decided 2026-12-18: no faceted answer, each refusal
     * left a case to solve exactly). The package's `meshUnion` /
     * `meshDifference` / `meshIntersection` default it to `true`, as the
     * `unite` / `subtract` / `intersect` verbs pass it; here the default is
     * `false`, the BSP engine alone.
     * A host's Solidify planner passes it while the `exactBooleanFirst` gate is on
     * (`ExactBooleanFlag.ts`, on by default); Solidify and the Bake tools
     * run the exact engine in a worker first (`ExactRefineTrace`), and
     * this call where the worker refused. The Offset rail sweep and the
     * kernel composer a committed push carves with (`BooleanComposer.ts`)
     * pass it too; the drill does not (`carveCutterRefitted`). No live or
     * preview path calls this module. The engine is lazy: until
     * `loadExactBooleanEngine()` has resolved the call refuses
     * (`skip:not-loaded`, said as still loading). An exact result has
     * nothing faceted, so `refitReport` is filled with an empty report
     * (`leftFaceted: 0`). Operands the engine is known not to take skip it
     * without its cost (`exactBooleanSkipReason`).
     */
    readonly exactFirst?: boolean;
    /**
     * With `exactFirst`: when the exact engine refuses, refuse too instead
     * of running the BSP engine (a caller that would reject the BSP's
     * result anyway, as the Offset exact carve does on a solid whose curved
     * faces the re-fit cannot put back, need not pay for it). The refusal's
     * reason is `exact-refused`, with a plain sentence, and the exact
     * engine's code on `engine`. A verdict on the result (`empty-result`,
     * `non-manifold-result`, `tolerance-over-cap`) keeps its own reason.
     */
    readonly exactOnly?: boolean;
    /** The farthest a sheet edge moves to join a result edge (`CarryOptions.joinWithin`); the chord when unset. */
    readonly sheetJoinWithin?: number;
}

/**
 * ADR-118 slice 4 — the exact engine, loaded on demand. It is a separate
 * chunk: `ExactBoolean` reaches the face-face and curve solvers and the
 * developed-arc implementation statically, which the BSP engine must not
 * load. Until it has loaded, `exactFirst` skips it (`skip:not-loaded`) and
 * the Boolean refuses; Solidify and the Bake tools await
 * {@link loadExactBooleanEngine} before they run.
 */
let exactEngine: Pick<typeof ExactBooleanModule, 'exactBoolean' | 'exactBooleanSkipReason'> | null = null;

/**
 * Load (once) the exact Boolean engine for `exactFirst`.
 * @internal
 */
export const loadExactBooleanEngine = kernelPart('exact-boolean', async () => {
    // The engine and everything it reads lazily: with a solver missing it
    // skips itself (`skip:not-loaded`) and the Boolean refuses.
    const [mod] = await Promise.all([
        import('./ExactBoolean'),
        loadDevelopedArcEvaluator(), loadFaceIntersectionSolver(), loadCurveIntersectionSolver(),
        loadRadialRing(), loadPinchedLoops(), loadFaceArea(),
    ]);
    exactEngine = mod;
    return mod;
});

const nowMs = (): number => (typeof performance !== 'undefined' ? performance.now() : Date.now());

/**
 * ADR-110 — closed shells drawn onto one edge hold it as one edge with a
 * use per shell: each shell's own twin pair, the pairs linked in a stored
 * ring. The exact engine skips an operand with a stored ring
 * (`radial-edges`), and the BSP engine's soup can pair such an edge's
 * faces across the shells where it cuts one shell's faces along the edge
 * and not the other's (DeepCAD 0098-00981087: a join onto one of two
 * solids on an edge came back one body). Every use being a face pair of a
 * closed shell, the exact engine takes a copy with the ring left out: two
 * twin pairs between the same two vertices, as its own sew makes them,
 * and the join is stored again after the Boolean
 * ({@link rejoinOperandEdges}). `null` when `mesh`
 * stores no ring, or a ring has a member without a face on each side (a
 * sheet, which `booleanOnShells` splits off first).
 */
function closedShellsWithoutRings(mesh: HalfEdgeMesh): HalfEdgeMesh | null {
    if (!meshStoresRadialRing(mesh)) return null;
    for (const h of mesh.halfEdges.values()) if (h.radialNext && !(h.face && h.twin?.face)) return null;
    const copy = mesh.clone();
    for (const h of copy.halfEdges.values()) clearRingEntries(h, true);
    return copy;
}

/**
 * The edges of `meshes` that closed shells share (a stored ring whose
 * every member has a face on each side), as segments between their ends.
 */
function operandSharedEdges(meshes: readonly HalfEdgeMesh[]): Array<[Vector3, Vector3]> {
    const out: Array<[Vector3, Vector3]> = [];
    for (const m of meshes) {
        if (!meshStoresRadialRing(m)) continue;
        const seen = new Set<HalfEdge>();
        for (const h of m.halfEdges.values()) {
            if (!h.radialNext || seen.has(h) || !h.twin) continue;
            for (let r: HalfEdge | null = h; r && !seen.has(r); r = r.radialNext) { seen.add(r); if (r.twin) seen.add(r.twin); }
            out.push([h.twin.vertex.position.clone(), h.vertex.position.clone()]);
        }
    }
    return out;
}

/**
 * A Boolean keeps solids that only touch along an edge apart, each with
 * its own copy of the edge (decided 2026-12-19, amending ADR-110 for
 * Boolean results). An edge the operands already shared (shells drawn
 * onto one edge) is joined again where the result still holds it twice:
 * the Boolean does not undo a join it did not make. Where that join is
 * refused, the result is kept as it is, the solids apart.
 */
function rejoinOperandEdges(r: BooleanResult, along: ReadonlyArray<[Vector3, Vector3]>): BooleanResult {
    if (!r.ok || along.length === 0) return r;
    const copy = r.mesh.clone();
    if (!joinCoincidentShells(copy, along) || validateMesh(copy, '+1', { expectClosed: true }).length > 0) return r;
    return { ...r, mesh: copy };
}

/**
 * ADR-118 slice 4 — the exact engine on two closed shells, or why not.
 * Never throws (`exactBoolean` does not, and the skip test only scans).
 */
function tryExact(
    a: HalfEdgeMesh,
    b: HalfEdgeMesh,
    op: BooleanOp,
    options: BooleanOptions,
): { mesh: HalfEdgeMesh; engine: BooleanEngineReport } | { mesh: null; engine: BooleanEngineReport } {
    const t0 = nowMs();
    const engine = exactEngine;
    a = closedShellsWithoutRings(a) ?? a;
    b = closedShellsWithoutRings(b) ?? b;
    const skip = engine ? engine.exactBooleanSkipReason(a, b, op) : 'not-loaded';
    if (!engine || skip) return { mesh: null, engine: { used: 'bsp', exactRefusal: `skip:${skip}`, exactMs: nowMs() - t0 } };
    // A refusal's notes (its imprint, its heal) are dropped: the fallback names the faces.
    const run = () => engine.exactBoolean(a, b, op);
    const r = faceLineageListening() ? holdFaceLineage(run, (x) => x.kind !== 'refused').value : run();
    if (r.kind === 'refused') {
        // A of several solids touching face to face: a shell at a time (`ShellwiseBoolean.ts`).
        const each = exactShellByShell(a, b, op, engine.exactBoolean);
        if (each) return { mesh: each, engine: { used: 'exact', exactMs: nowMs() - t0 } };
        // A flat face off flat past the containment band: its triangles (`WarpedFaceSplit.ts`);
        // a needle triangle narrower than the tolerance: flipped out (`NeedleFaceFlip.ts`).
        const box = (m: HalfEdgeMesh) => new Box3().setFromPoints([...m.vertices.values()].map((v) => v.position));
        const mended = (m: HalfEdgeMesh, near: Box3): HalfEdgeMesh | null => {
            const split = splitWarpedFlatFaces(m, near);
            const flipped = flipNeedleTriangles(split ?? m, near, toleranceContext.linear);
            return flipped ?? split;
        };
        const again = () => { const sa = mended(a, box(b)), sb = mended(b, box(a)); return sa || sb ? engine.exactBoolean(sa ?? a, sb ?? b, op) : null; };
        const r2 = faceLineageListening() ? holdFaceLineage(again, (x) => x !== null && x.kind !== 'refused').value : again();
        if (r2 && r2.kind !== 'refused') return { mesh: r2.mesh, engine: { used: 'exact', exactMs: nowMs() - t0 } };
    }
    const exactMs = nowMs() - t0;
    if (r.kind === 'refused') return { mesh: null, engine: { used: 'bsp', exactRefusal: `${r.stage}:${r.reason}`, exactMs } };
    if (options.refitReport) Object.assign(options.refitReport, emptyRefitReport());
    return { mesh: r.mesh, engine: { used: 'exact', exactMs } };
}

/**
 * Shared core: tessellate → build trees → recombine → assemble → gate.
 *
 * @param a Operand A (the minuend for difference). Must be a closed
 *          manifold half-edge mesh in world coordinates.
 * @param b Operand B (the subtrahend for difference).
 * @param op Which set operation to compute.
 * @param band The BSP band (`BooleanScale.ts`): the operands' own unless
 *        a caller retries at another.
 * @param reversed Build each tree from its polygons in reverse order (a
 *        retry, `OperandRepair.ts`): another choice of splitters.
 * @returns A {@link BooleanResult}.
 */
function meshBoolean(
    a: HalfEdgeMesh,
    b: HalfEdgeMesh,
    op: BooleanOp,
    options: BooleanOptions = {},
    band: BooleanBand = booleanBandFor([a, b]),
    reversed = false,
): BooleanResult {
    // The band scales to the operands (`BooleanScale.ts`): a centimeter
    // part keeps the resolution a meter part has. A retry at another band
    // (`OperandRepair.ts`) passes it in.
    return withBooleanBand(band, () => {
        const run = (opts: BooleanOptions, density: number): BooleanResult => {
            // Shells the assembly separated where they only touch along an
            // edge (`SharedEdgeSoup`) stay apart (ADR-110 as amended 2026-12-19).
            return assembleBoolean(a, b, op, opts, { separated: 0 }, reversed, density);
        };
        if (!options.refitCurvedFaces) return run(options, 1);
        let report = emptyRefitReport();
        let best = run({ ...options, refitReport: report }, 1);
        // Where two walls nearly touch, the soup at the density cap can be
        // too coarse to tell their crossing curves apart (a narrow neck
        // between two branches, radii 5 and 4.99): the re-fit leaves the
        // walls faceted. The soup is cut again finer, and the finer result
        // kept when it re-fits more.
        for (const density of REFIT_RETRY_DENSITIES) {
            if (!best.ok || report.stillFacetedCount === 0 || !report.bailed.some((x) => NECK_BAILS.has(x.reason))) break;
            const finer = emptyRefitReport();
            const r = run({ ...options, refitReport: finer }, density);
            if (r.ok && finer.stillFacetedCount < report.stillFacetedCount) { best = r; report = finer; }
        }
        if (options.refitReport) Object.assign(options.refitReport, report);
        return best;
    });
}

/** The soup densities (× the cap) a re-fit that left walls faceted is retried at: one, since the BSP pays for the triangles quadratically. */
const REFIT_RETRY_DENSITIES = [2];
/** Re-fit bails a finer soup can resolve: a cut vertex the soup put off the curve the two walls share. */
const NECK_BAILS = new Set(['cut-vertex-not-on-shared-curve', 'curved-neighbor-near-tangent']);

/** Tessellate, build the trees, recombine, assemble and gate. */
function assembleBoolean(
    a: HalfEdgeMesh,
    b: HalfEdgeMesh,
    op: BooleanOp,
    options: BooleanOptions,
    shared: { separated: number },
    reversed = false,
    density = 1,
): BooleanResult {
    // Empty operands can't participate in a meaningful Boolean.
    if (a.faces.size === 0 || b.faces.size === 0) {
        return {
            ok: false,
            reason: 'unsupported-input',
            detail: sentences(say('boolean.no-faces')),
        };
    }

    let mesh: HalfEdgeMesh;
    try {
        const polysA = tessellateMeshForBsp(a, 'A', undefined, density);
        const polysB = tessellateMeshForBsp(b, 'B', undefined, density);
        // Each tree is read with the other operand's polygons only. Each
        // node splits on the first polygon it is given; a retry
        // (`OperandRepair.ts`) gives them in reverse, for another tree.
        const treeA = lazyBspTree(reversed ? [...polysA].reverse() : polysA, reachBoxOf(polysB));
        const treeB = lazyBspTree(reversed ? [...polysB].reverse() : polysB, reachBoxOf(polysA));
        // A null tree means the operand tessellated to zero polygons —
        // already guarded by the face-count check above, but the BSP
        // builder's contract allows null, so treat it defensively.
        if (!treeA || !treeB) {
            return {
                ok: false,
                reason: 'unsupported-input',
                detail: sentences(say('boolean.untessellated')),
            };
        }

        const tris = recombine(polysA, polysB, treeA, treeB, op);

        // An empty boundary is a *valid* outcome for some operations
        // (intersection / difference of solids that don't share volume)
        // — report it as a clean, non-destructive empty result rather
        // than assembling a zero-face mesh.
        if (tris.length === 0) {
            return { ok: false, reason: 'empty-result', detail: emptyResultDetail(op) };
        }

        // A boundary outside the volume bounds its operands set is a wrong
        // answer, whatever its validity (on an operand that
        // folds onto itself the classification closed the other operand
        // whole). It is a numerical failure, which `OperandRepair` retries
        // or explains.
        const [volA, volB, volSoup] = [polygonsVolume(polysA), polygonsVolume(polysB), polygonsVolume(tris)];
        const bounds = volumeOutOfBounds(op, volA, volB, volSoup);
        if (bounds) return { ok: false, reason: 'numerical-failure', detail: bounds };

        // Assemble the recombined triangles WITHOUT the coplanar merge
        // first — this is the topologically-faithful reference (one face
        // per triangle, but the shell's V−E+F−H is exact). The closed +
        // valid check and the topology-divergence gate below both key off
        // it.
        // One weld of the boundary serves every assembly below: the band,
        // and only where that leaves the reference open, the largest
        // operand tolerance (ADR-126 D7: two faces at a tolerant edge are
        // tessellated each on its own surface). Not the tolerance first:
        // one loose edge sets it for the whole soup, and short edges and
        // thin triangles anywhere collapse under it (NIST CTC 02 AP203,
        // 1.9e-5 against a band of 1e-6: 236 edges left open, where the
        // band closes the box subtract).
        //
        // The reference assembly itself must be a closed, valid manifold.
        // A non-watertight reference means the recombined boundary has
        // holes (e.g. the partial-interior coplanar case leaves boundary
        // half-edges with a null twin) — fail cleanly.
        //
        // componentSign '+1' (validator-enforcement lane, 2026-07-25):
        // every Boolean result this module returns is an outward-oriented
        // solid — union/difference/intersection of two solids is a solid;
        // voids are represented upstream as separate '-1' Contexts, never
        // as an inverted Boolean output. Passing the sign activates rules
        // 9 (interior-face policy) and 10 (signed-volume-vs-sign, the
        // full-shell-inversion catch that the topological rules and the
        // Euler counts cannot see).
        // The reference's counts, for each assembly held to them below:
        // rule 14 reads them, and nothing changes `plain` after.
        const reference = (eps: number) => {
            const soup = weldBooleanSoup(tris, eps);
            const ref = assembleBrep(tris, { welded: soup, weldEpsilon: eps });
            let euler: EulerPoincareCounts | null = null;
            const errors = validateMesh(ref, '+1', {
                expectClosed: true,
                checkZeroArea: false,
                eulerCounts: (counts) => { euler = counts; },
            });
            return { eps, soup, ref, errors, euler: euler as EulerPoincareCounts | null };
        };
        const band = booleanChord();
        const wide = bspWeld(a, b);
        let first = reference(band);
        if (first.errors.length > 0 && wide > band) first = reference(wide);
        const { eps: weldEpsilon, soup: welded, ref: plain } = first;
        let plainEuler: EulerPoincareCounts | null = first.euler;
        if (first.errors.length > 0) {
            return openResultFailure();
        }
        const plainCounts = (): EulerPoincareCounts => (plainEuler ??= computeEulerPoincareCounts(plain));

        // Now assemble WITH `retagSurfaces` — Phase 6 coalesces coplanar
        // triangles into n-gon faces and recovers each face's parametric
        // kind (a ruled face stays ruled, a planar face stays planar).
        // This is the mesh we WANT to return.
        const facets = { count: 0 };
        // ADR-128 D2 — a result face keeps its source faces' tags.
        const sourceTags = (meshId: string, faceId: string) => (meshId === 'A' ? a : b).faces.get(faceId)?.tags;
        // A result face keeps its source face's color; a void's carries to the faces it carves (ruled 2026-12-17).
        const sourceColor = (meshId: string, faceId: string) => (meshId === 'A' ? a : b).faces.get(faceId)?.color;
        // A result face keeps its source face's id: the first operand's
        // where faces of both merged; never the cutter's in a difference,
        // whose faces are new in the result (as Parasolid deletes a tool
        // body's attributes in a subtraction).
        const keepIds = { rank: (meshId: string) => (meshId === 'A' ? 0 : op === 'difference' ? null : 1) };
        mesh = assembleBrep(tris, options.refitCurvedFaces
            ? { retagSurfaces: true, curvedFacets: facets, sharedEdges: shared, welded, weldEpsilon, sourceTags, sourceColor, keepIds }
            : { retagSurfaces: true, sharedEdges: shared, welded, weldEpsilon, sourceTags, sourceColor, keepIds });

        // ADR-026 §G — the curved re-fit, when asked for. It is a second
        // assembly held to the same two checks as the merged one below
        // (topology faithful to the reference; a clean closed solid), and
        // it only replaces the merged mesh when it passes both: a re-fit
        // that cannot be certified leaves today's faceted result.
        if (options.refitCurvedFaces) {
            const report: TrimmedRailRefitReport = emptyRefitReport();
            let refit: HalfEdgeMesh | null = null;
            let threw = false;
            try {
                refit = assembleBrep(tris, { refitCurvedFaces: true, refitReport: report, welded, weldEpsilon, sourceTags, sourceColor, keepIds });
            } catch {
                refit = null;
                threw = true;
            }
            // A third check: the re-fit bounds the soup's volume, less its
            // chords. A valid re-fit with the soup's topology can still put
            // a region on the wrong side of a wall where two walls touch
            // along a ruling (a cylinder inside another, touching it), or a
            // face on another part of its surface. The bound is a fraction
            // of the RESULT's volume, or the operands' own chord loss where
            // that is more (a result that is all sliver): a fraction of the
            // operands' volume let a re-fit 4% off pass on a result small
            // beside them (fuzz hunt, a cone frustum less a box).
            // A fourth, on a result with volume: no flat face's loop runs
            // back along itself, as one does where the re-fit closes a strip
            // a chord's sag wide (`FoldedBackLoop.ts`). A shell thinner than
            // the weld is empty whatever its loops.
            const chordLoss = (): number => Math.abs(computeSignedVolume(a) - volA) + Math.abs(computeSignedVolume(b) - volB);
            if (refit && report.refitted.length > 0 && sameTopology(plainCounts(), refit)
                && validateMesh(refit, '+1', { expectClosed: true }).length === 0
                && Math.abs(computeSignedVolume(refit) - volSoup) <= Math.max(BOOLEAN_VOLUME_BOUND_REL * Math.abs(volSoup), chordLoss())) {
                const empty = refit.faces.size === 0 || resultThinnerThanWeld(refit, computeSignedVolume(refit));
                if (empty || foldedBackLoop(refit, weldEpsilon) === null) {
                    if (options.refitReport) Object.assign(options.refitReport, report);
                    return empty ? { ok: false, reason: 'empty-result', detail: emptyResultDetail(op) } : { ok: true, mesh: refit };
                }
            }
            // Not certified: the merged (faceted) assembly is what goes
            // back, so every facet of a curved source in IT is left
            // faceted, whatever the re-fit managed on its own copy.
            if (options.refitReport) {
                Object.assign(options.refitReport, {
                    refitted: [],
                    bailed: [
                        ...report.bailed,
                        ...(threw ? [{ source: '*', reason: 'refit-threw' }] : []),
                        ...(report.refitted.length > 0
                            ? [{ source: '*', reason: 'refit-result-failed-validation' }] : []),
                    ],
                    maxSnap: 0,
                    curvedFacetCount: facets.count,
                    stillFacetedCount: facets.count,
                });
            }
        }

        // Topology-divergence guard (defense in depth). The coplanar merge
        // must not have changed the topology. If the connected-component
        // count, the per-shell genus, or the Euler characteristic differs
        // from the faithful reference, the merge mis-wired the shell —
        // refuse to hand back a corrupt mesh `validateMesh` would have
        // waved through. See the module docstring.
        if (!sameTopology(plainCounts(), mesh)) {
            return openResultFailure();
        }

        // And the merged mesh must independently validate as a closed
        // solid. Euler counts alone cannot see a mis-wired loop root:
        // an earlier through-tunnel corruption preserved C / G / χ
        // exactly while `innerLoops[0]` was left dangling on a deleted
        // half-edge (its stale `.next` walked the live ring without ever
        // closing, so the signed volume fanned garbage). Validate the
        // mesh we actually return, not just its counts.
        // componentSign '+1' — same rationale as the reference-assembly
        // check above: the returned mesh is an outward-oriented solid.
        const mergedErrors = validateMesh(mesh, '+1', { expectClosed: true });
        if (mergedErrors.length > 0) {
            return openResultFailure();
        }
    } catch (err) {
        // The tessellation gateway policy-rejects curved faces carrying
        // inner loops (the strip tessellator would silently fill the
        // hole before the Boolean starts). This is a
        // structured, user-actionable refusal, not a numerical failure:
        // surface the toast-ready message as 'unsupported-input' and
        // leave the scene untouched.
        if (err instanceof BooleanTessellationRejection) {
            return {
                ok: false,
                reason: 'unsupported-input',
                detail: err.message,
            };
        }
        // The raw exception goes to the console, not the toast.
        console.warn('[MeshBoolean] numerical failure', err);
        return {
            ok: false,
            reason: 'numerical-failure',
            detail: sentences(say('boolean.failed')),
        };
    }

    // A successfully-assembled mesh with no faces is, again, an empty
    // result — surface it as such rather than handing back a degenerate
    // mesh.
    // So is one thinner than the weld everywhere (flat shells of coincident
    // faces where the solids only share a stretch of wall), as on the exact
    // engine: the same answer in every frame (fuzz hunt fb9ff3ce53).
    if (mesh.faces.size === 0 || resultThinnerThanWeld(mesh, computeSignedVolume(mesh))) {
        return { ok: false, reason: 'empty-result', detail: emptyResultDetail(op) };
    }

    return { ok: true, mesh };
}

/**
 * The structured failure for the topology-divergence guard: the Boolean
 * produced a non-watertight reference, or the coplanar merge diverged the
 * topology, for this particular input configuration. Non-destructive —
 * the caller leaves the scene untouched. On the current kernel the
 * supported configurations don't hit this; it's the defensive fallback.
 *
 * @internal
 */
export const OPEN_RESULT_DETAIL = sentencesAtLoad(say('boolean.open-result'));

export { PINCHED_RESULT_DETAIL, TOLERANCE_OVER_CAP_DETAIL } from './ExactBooleanPolicy';

function openResultFailure(): Extract<BooleanResult, { ok: false }> {
    // Was prefixed `open-result:` and said "non-watertight":
    // the detail is shown to the user as it is.
    return { ok: false, reason: 'numerical-failure', detail: OPEN_RESULT_DETAIL };
}

/**
 * `true` iff two meshes have the same coarse topology: equal
 * connected-component count, equal total genus, and equal Euler
 * characteristic (V−E+F−H). The coplanar-merge pass must preserve all
 * three; any divergence means the merge corrupted the shell.
 *
 * Euler counts are cheap (one pass over the half-edge maps) and the two
 * meshes here are the same recombined result assembled two ways, so this
 * is a precise structural-equivalence check, not a heuristic.
 *
 * @param ea The reference assembly's counts, read once however many
 *        assemblies are held to it.
 */
function sameTopology(ea: EulerPoincareCounts, b: HalfEdgeMesh): boolean {
    const eb = computeEulerPoincareCounts(b);
    const chiA = ea.V - ea.E + ea.F - ea.H;
    const chiB = eb.V - eb.E + eb.F - eb.H;
    return ea.C === eb.C && ea.G === eb.G && chiA === chiB;
}

/**
 * Boolean union — the set-theoretic union of `a` and `b`. For closed
 * manifold shells the result is a single closed manifold shell
 * containing every point inside either input.
 * @internal
 */
export function meshUnion(a: HalfEdgeMesh, b: HalfEdgeMesh, options?: BooleanOptions): BooleanResult {
    return booleanOnShells(a, b, 'union', options);
}

/**
 * ADR-110 D7, Q6 — a Boolean on solids that carry attached sheets (a fin,
 * a flange, an inner wall: open geometry joined to a shell through an
 * edge with more than one use) runs on the closed shells; the sheets are
 * carried onto the result as open geometry and imprinted on it
 * (`SheetImprint.carrySheetsOntoResult`, ADR-108 D8): cut where the other
 * operand's surface crosses them, the pieces inside the other operand
 * removed (a union fills that volume, a difference cuts it away; an
 * intersection removes the pieces outside it instead), cut again where the
 * result's faces cross them, and joined as a new use wherever an edge of
 * theirs lies along an edge of the result.
 * Never refused for the sheets. For a difference, only the minuend's
 * sheets are carried (the subtrahend is consumed). A sheet that shares no
 * edge with a shell (a loose face beside the solid, as a STEP part's
 * surface model lands, NIST STC 07) is carried the same way: the engines
 * take closed shells only, and refused the whole operand for it. An
 * operand that is all closed shells goes straight to the Boolean, as before.
 */
function booleanOnShells(a: HalfEdgeMesh, b: HalfEdgeMesh, op: BooleanOp, options?: BooleanOptions): BooleanResult {
    const aSplit = meshStoresRadialRing(a) || hasSheetBesideSolid(a);
    const bSplit = meshStoresRadialRing(b) || hasSheetBesideSolid(b);
    if (!aSplit && !bSplit) return shellsBoolean(a, b, op, options);
    const ops = requireRadialEdgeOps('meshBoolean');
    const pa = aSplit ? ops.splitAttachedSheets(a) : null;
    const pb = bSplit ? ops.splitAttachedSheets(b) : null;
    const aShells = pa ? pa.shells : a;
    const bShells = pb ? pb.shells : b;
    const r = shellsBoolean(aShells, bShells, op, options);
    if (!r.ok) return r;
    // Each operand's sheets are judged against the OTHER operand's volume:
    // a union fills it and a difference cuts it away, so a sheet's piece
    // inside it goes; an intersection keeps only what is inside it.
    const cutBy = (other: HalfEdgeMesh) => (op === 'intersection' ? { keepInside: [other] } : { removeInside: [other] });
    const carried: CarriedSheets[] = [];
    if (pa) carried.push({ split: pa, cut: cutBy(bShells) });
    if (pb && op !== 'difference') carried.push({ split: pb, cut: cutBy(aShells) });
    const { mesh, attached, loose } = carrySheetsOntoResult(r.mesh, carried, { joinWithin: options?.sheetJoinWithin });
    return r.engine
        ? { ok: true, mesh, sheets: { attached, loose }, engine: r.engine }
        : { ok: true, mesh, sheets: { attached, loose } };
}

/**
 * Why the Boolean of `a` and `b` is refused for an operand turned inside
 * out, or `null`: a closed operand (closed shells only) whose faces face
 * in bounds a negative volume, which neither engine can cut (clean
 * refusals). A void shell inside a solid is not one: the
 * operand's whole volume is what counts.
 */
function insideOutOperand(a: HalfEdgeMesh, b: HalfEdgeMesh): string | null {
    const inverted = (m: HalfEdgeMesh) => {
        const { solids, hasSketch } = findSolidShells(m);
        if (hasSketch || solids.length === 0) return false;
        return computeSignedVolume(m) < 0 || (solids.length > 1 && hasLooseInvertedShell(m, solids));
    };
    const which = inverted(a) ? (inverted(b) ? 'both' : 'first') : inverted(b) ? 'second' : null;
    return which && sentences(say('boolean.inside-out', { which }));
}

/**
 * Whether one closed shell of `mesh` is inside out and lies in no other:
 * not a void (a void is wound inward inside the shell it hollows), but a
 * solid of its own turned over, which the operand's total signed volume
 * hides when its other shells outweigh it. Lenient both ways, so a void is
 * never refused: the inverted shell's box is its corners' (no larger than
 * it), and each other shell's is conservative (`computeFaceBoundingSphere`;
 * a face with no bound makes it hold everything).
 */
function hasLooseInvertedShell(mesh: HalfEdgeMesh, solids: readonly Set<string>[]): boolean {
    const shells = solidShellsKeepingIds(mesh, solids);
    const volumes = shells.map((s) => computeSignedVolume(s));
    if (!volumes.some((v) => v < -TOLERANCES.signedVolume)) return false;
    const sphere: FaceBoundingSphere = { cx: 0, cy: 0, cz: 0, maxRsq: 0 };
    const outer = (shell: HalfEdgeMesh): Box3 | null => {
        const box = new Box3();
        for (const f of shell.faces.values()) {
            if (!computeFaceBoundingSphere(f, null, sphere)) {
                if (!(sphere.maxRsq < Infinity)) return null;
                const r = Math.sqrt(sphere.maxRsq);
                box.expandByPoint(new Vector3(sphere.cx - r, sphere.cy - r, sphere.cz - r));
                box.expandByPoint(new Vector3(sphere.cx + r, sphere.cy + r, sphere.cz + r));
            }
        }
        for (const v of shell.vertices.values()) box.expandByPoint(v.position);
        return box;
    };
    return shells.some((shell, i) => {
        if (!(volumes[i] < -TOLERANCES.signedVolume)) return false;
        const own = new Box3();
        for (const v of shell.vertices.values()) own.expandByPoint(v.position);
        return !shells.some((other, j) => {
            if (j === i || !(volumes[j] > 0)) return false;
            const box = outer(other);
            return box === null || box.containsBox(own);
        });
    });
}

/** A face of `mesh` on no closed shell, beside one that is: open geometry a Boolean carries. Wires alone do not count. */
function hasSheetBesideSolid(mesh: HalfEdgeMesh): boolean {
    const { solids, hasSketch } = findSolidShells(mesh);
    if (!hasSketch || solids.length === 0) return false;
    let onShells = 0;
    for (const shell of solids) onShells += shell.size;
    return onShells < mesh.faces.size;
}

/**
 * Since the tally was last taken, by the exact engine's refusal code: the
 * calls that reached the BSP engine on their own (`exactFirst` not set),
 * the fallback runs after the exact engine refused, and the refusals the
 * Boolean returned (`exactOnly`, or the fallback's answer faceted). The corpus run takes it a case at a time
 * (`scripts/corpus/worker.ts`), so a call an Offset makes inside counts
 * as well as the Boolean verbs'.
 * @internal
 */
export interface BspEngineTally {
    alone: number;
    /** BSP fallback runs after an exact refusal, by the exact engine's code. */
    fallback: Record<string, number>;
    /** Exact refusals the Boolean returned (no fallback, or its answer faceted), by code. */
    refused: Record<string, number>;
}

let bspTally: BspEngineTally = { alone: 0, fallback: {}, refused: {} };

/**
 * The BSP engine's calls since the last time this was called, and a fresh
 * count from here.
 * @internal
 */
export function takeBspEngineTally(): BspEngineTally {
    const t = bspTally;
    bspTally = { alone: 0, fallback: {}, refused: {} };
    return t;
}

/**
 * The Boolean of two closed shells (no attached sheets): ADR-118 D1, the
 * exact engine first when the caller asks (`exactFirst`), and where it
 * refuses, `exactRefusal` (a facet-free BSP answer, or a refusal); the BSP
 * engine alone otherwise.
 */
function shellsBoolean(a0: HalfEdgeMesh, b0: HalfEdgeMesh, op: BooleanOp, options?: BooleanOptions): BooleanResult {
    return rejoinOperandEdges(shellsBooleanApart(a0, b0, op, options), operandSharedEdges([a0, b0]));
}

/** {@link shellsBoolean}, solids that touch along an edge left apart. */
function shellsBooleanApart(a0: HalfEdgeMesh, b0: HalfEdgeMesh, op: BooleanOp, options?: BooleanOptions): BooleanResult {
    // ADR-100 A5 — a twisted `ruled-chain` face is cut into its bilinear strips first.
    const a = ruledChainStrips(a0) ?? a0;
    const b = ruledChainStrips(b0) ?? b0;
    const inverted = insideOutOperand(a, b);
    if (inverted) return { ok: false, reason: 'inverted-operand', detail: inverted };
    forgetRefusedPair();
    // Both engines weld at the operands' size when no weld is set (`withOperandWeld`).
    const welds = operandWelds([a, b]);
    const callerLinear = toleranceContext.linear;
    return withOperandWeld([a, b], () => {
        // A numerical failure on operands that are not one clean solid each is retried or explained (`OperandRepair.ts`).
        const bsp = (x: HalfEdgeMesh, y: HalfEdgeMesh, opts = options) => bspWithOperandRepair(x, y, op, (p, q, o, asked, band, reversed) => (
            asked || !opts?.refitCurvedFaces ? meshBoolean(p, q, o, asked ? opts : {}, band, reversed) : repairUnionRefitted(p, q, o, band, reversed)), opts?.refitReport);
        if (!options?.exactFirst) {
            bspTally.alone++;
            return orContained(bsp(a, b), a, b, op);
        }
        let exact = tryExact(a, b, op, options);
        // Refused on imported operands welded finer than their trims: once more at the trims' weld (`retryAtTrimWeld`).
        if (!exact.mesh && exact.engine.exactRefusal !== 'select:empty-result') exact = retryAtTrimWeld([a, b], () => tryExact(a, b, op, options), (r) => !!r.mesh) ?? exact;
        // Refused at a weld finer than the joint box's, set for a short edge: once more at the joint weld (`retryAtJointWeld`).
        if (!exact.mesh && exact.engine.exactRefusal !== 'select:empty-result') exact = retryAtJointWeld(welds, () => tryExact(a, b, op, options), (r) => !!r.mesh || r.engine.exactRefusal === 'select:empty-result') ?? exact;
        if (exact.mesh) return { ok: true, mesh: exact.mesh, engine: exact.engine };
        // Nothing kept is an answer, not a refusal (a push past a part's far side; the intersection of a cut with the solid that cut it, which only
        // touch): the BSP engine is not asked, as its soup of the faces the two share need not close (nightly verb soak, 2026-11-29).
        if (exact.engine.exactRefusal === 'select:empty-result') return { ok: false, reason: 'empty-result', detail: emptyResultDetail(op) };
        // Solids that overlap by a skin a few welds deep are read as touching (`ThinOverlapTouch.ts`).
        const touch = thinOverlapAnswer(a, b, op, exact.engine, (p, q) => meshBoolean(p, q, 'intersection', {}));
        if (touch) return touch;
        // The exact engine refused: the BSP engine answers only where its
        // re-fit leaves nothing faceted; otherwise the Boolean refuses
        // (decided 2026-12-18: no faceted answer; each refusal left is a
        // case to solve exactly).
        // A union or intersection is the same Boolean with its operands
        // swapped; the engine, imprinting one on the other, can refuse in
        // one order and answer in the other, and the BSP engine's re-fit
        // can leave facets in one order only (fuzz hunt 4293349a53). Before
        // a refusal both are asked once more the other way round, so both
        // orders get one answer.
        const swapped = op === 'difference' ? null : {
            exact: (): BooleanResult | string | null => {
                if (exact.engine.exactRefusal?.startsWith('skip:')) return null;
                const s = tryExact(b, a, op, options);
                return s.mesh ? { ok: true, mesh: s.mesh, engine: s.engine } : s.engine.exactRefusal ?? null;
            },
            fallback: (o: BooleanOptions) => orContained(bsp(b, a, o), b, a, op),
        };
        return exactRefusalAnswer(op, a, b, exact.engine, options.exactOnly ? null : (o) => orContained(bsp(a, b, o), a, b, op), options,
            bspTally, () => orContained({ ok: false, reason: 'numerical-failure', detail: '' }, a, b, op), swapped, callerLinear);
    });
}

/**
 * Both engines failed to close a result: when one operand lies within the
 * other up to the BSP engine's own sag of the other's walls, the answer is
 * one of them whole (`ContainedOperand.ts`); otherwise the failure stands.
 */
function orContained(r: BooleanResult, a: HalfEdgeMesh, b: HalfEdgeMesh, op: BooleanOp): BooleanResult {
    if (r.ok || r.reason !== 'numerical-failure') return r;
    const answer = containedOperandAnswer(a, b, op);
    if (answer === null) return r;
    return answer === 'empty' ? { ok: false, reason: 'empty-result', detail: emptyResultDetail(op) } : { ok: true, mesh: answer };
}

/**
 * A union the operand repair runs on its own (overlapping shells of one
 * operand united before the cut) when the caller asked for the curved
 * re-fit: re-fitted too, and refused when it would leave a curved face as
 * facets. Unrefitted, it handed the cut a flat-faceted operand, whose
 * facets no later report counts (the cut's own re-fit sees only flat
 * sources): R1's "carved exactly or refused" was bypassed, and the push
 * that fell back to the carve committed a cylinder as flat strips.
 */
function repairUnionRefitted(p: HalfEdgeMesh, q: HalfEdgeMesh, op: BooleanOp, band?: BooleanBand, reversed?: boolean): BooleanResult {
    const report = emptyRefitReport();
    const r = meshBoolean(p, q, op, { refitCurvedFaces: true, refitReport: report }, band, reversed);
    if (!r.ok || report.stillFacetedCount === 0) return r;
    return { ok: false, reason: 'numerical-failure', detail: sentences(say('boolean.still-faceted', { count: report.stillFacetedCount })) };
}

/**
 * Boolean intersection — the set-theoretic intersection (the volume
 * inside both inputs).
 * @internal
 */
export function meshIntersection(a: HalfEdgeMesh, b: HalfEdgeMesh, options?: BooleanOptions): BooleanResult {
    return booleanOnShells(a, b, 'intersection', options);
}

/**
 * Boolean difference — `a` minus `b` (the volume inside `a` but not
 * inside `b`).
 * @internal
 */
export function meshDifference(a: HalfEdgeMesh, b: HalfEdgeMesh, options?: BooleanOptions): BooleanResult {
    return booleanOnShells(a, b, 'difference', options);
}

// ADR-129 D12 — a reference's clip box cut, carried in this module's chunk
// (it is the Boolean's machinery without a second operand), so loading it
// adds no chunk of its own.
export { boxPlanes, clipToHalfSpaces, type ClipResult } from './ClipToHalfSpaces';
