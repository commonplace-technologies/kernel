/**
 * The kernel's seam to the live composer.
 *
 * A few push paths compose a solid from closed shells: the carve of a
 * flat face, a through-cut of a sub-region of a face, the moat round an
 * island, the fuse of a grown prism. They compose through this seam, with
 * the kernel's own Boolean (`bsp/BooleanComposer.ts`, TypeScript, exact
 * plane predicates), registered as the Boolean sweep and drill load; every
 * push loads them first (`offsetStep.ts`).
 *
 * The host also has a composer on `manifold-3d`, a C++ library compiled
 * to WebAssembly, for the live display of voids.
 * It is not in the kernel package, which ships no WASM. Here it answers a
 * committed push in two cases only: where the Boolean refuses its input
 * (it composes closed solids that do not intersect themselves; an imported
 * triangle soup often does), and in a host build that holds the BSP out
 * (the host's demo build). Without it the first is refused with the
 * Boolean's reason; with neither composer those paths decline. A host
 * registers it ({@link registerLiveComposer}) and how to load it
 * ({@link registerLiveComposerLoader}); the host does both, from its
 * own files outside the kernel's folders.
 *
 * The types are the composer's results, kept here so kernel modules can
 * name them without importing it.
 * @internal
 */
import type { Matrix4 } from '../math/linear';
import type { Face, HalfEdgeMesh } from './HalfEdgeMesh';

/**
 * Face attributes inherited from a `-1` void onto every interior face
 * it produces. Fields mirror `Face`'s authored-attribute fields so the
 * two can't drift.
 *
 * Follows Kurmann 1997: "the fact that the void defines the
 * corresponding faces makes it possible that the attribute of a void
 * defines color and texture of the faces it cuts out."
 * @internal
 */
export type VoidAttributes = {
    /** CSS color string — copied onto `Face.color`. */
    color?: string;
    /** Semantic role — copied onto `Face.semanticType`. Type pulled from `Face` itself to avoid redeclaring the union. */
    semanticType?: NonNullable<Face['semanticType']>;
};

// ---------------------------------------------------------------------------
// Types
// ---------------------------------------------------------------------------

/** @internal */
export interface PolyhedralCompositionResult {
    /**
     * The composed mesh — fresh `HalfEdgeMesh` with ADR-006-compliant
     * face topology (outer loop + optional inner loops, n-gon faces
     * after coplanar merge). Interior faces carry `kind: 'interior'`;
     * exterior faces leave `kind` unset.
     */
    mesh: HalfEdgeMesh;
    /**
     * IDs of the interior faces — those whose origin triangles came
     * from the void input. Used by the scene graph to wire interior-face
     * shading and snapping.
     */
    interiorFaceIds: string[];
    /**
     * ADR-007 Phase 2 — when `composeAssembly` is called with multiple
     * negatives, each interior face is mapped to the index of the
     * negative that produced it (`negativeIndex` matches the position
     * in the `negatives[]` array passed to {@link composeAssembly}).
     * Single-pair compose populates a single-entry map (every interior
     * face → 0).
     *
     * The renderer / snapping uses this to pick the right
     * `-1` instance when the user clicks an interior face that came
     * from one of several voids on the same host.
     */
    interiorFaceToNegativeIndex?: Map<string, number>;
    /** Single-pair: shells of the positive run through each other where the negative reaches them (`OverlappingShells.ts`). */
    overlappingShells?: boolean;
    /**
     * Per-face origin tag — `runOriginalID` of the input shell that
     * produced each output face after the manifold round-trip + coplanar
     * merge. Positives carry `POSITIVE_ID_BASE + i` (i = shell index in
     * the `positives[]` array passed to {@link composeAssembly}); negatives
     * carry `NEGATIVE_ID_BASE + i`. Exterior faces from positive shell
     * `i` and `j` (i ≠ j) end up with different origins; the edge between
     * them is an intersection edge introduced by `Manifold.union`.
     *
     * Used by the renderer's intersection-edge overlay (in
     * host code) to draw the "this is where two shells
     * meet" lines without forcing the renderer to swap from the primary
     * mesh to the composed mesh — keeping selection IDs aligned.
     *
     * Single-pair {@link composePolyhedral} doesn't populate this (callers
     * that need it use the assembly path).
     */
    faceOrigins?: Map<string, number>;
    /**
     * ADR-059 — cut-edge attribution. Composed half-edge ID → index of
     * the originating negative in the `negatives[]` array passed to
     * {@link composeAssembly}. Only populated for **cut edges**:
     * half-edges whose two adjacent faces have origins of opposite
     * signs (one positive-shell origin, one negative-shell origin).
     * These are exactly the edges that visually trace the void's
     * "mouth" where it meets the host's exterior — the boundary loop
     * of the carve.
     *
     * Both halves of a twin pair are present in the map with the same
     * value, so the ambient selection handler's edge picker can look up
     * either side without canonicalizing first.
     *
     * Edges interior to the host (between two positive-origin faces),
     * edges deep inside the void cavity (between two negative-origin
     * faces), and intersection edges between two distinct positive
     * shells (`+1 ∩ +1`) are NOT present.
     *
     * Single-pair `composePolyhedral` doesn't populate this — single-
     * pair callers use interior-face attribution alone.
     */
    cutEdgeOrigins?: Map<string, number>;
    /**
     * Forward translation map from input primary IDs (face / vertex /
     * half-edge) to the composed mesh's IDs.
     *
     * **Why this exists.** When `composeAssembly` returns a fresh
     * `HalfEdgeMesh` from the manifold round-trip (the void-bearing
     * case — voids carve out interior faces that only exist in the
     * composed mesh, so the renderer can't fall back to the primary),
     * its face / vertex / half-edge IDs don't match the input positives'
     * IDs. The host's snapping raycasts the *primary* mesh and emits
     * primary IDs into the selection set; without translation, the
     * renderer's `selection.has(face.id)` check on composed-mesh IDs
     * always misses → selection feedback is silent on void-bearing
     * assemblies. The renderer translates `selection` through this map
     * before drawing. Complementary to `faceOrigins`, which serves the
     * non-void multi-shell intersection-edge overlay path.
     *
     * **Coverage.** Faces use Manifold's per-triangle `MeshGL.faceID`
     * (preserved through Boolean ops) — robust even when Manifold
     * subdivides a primary face around a void boundary. Vertices use
     * position-quantization matching against the composed mesh.
     * Half-edges use vertex-correspondence + direct connectivity in
     * the composed mesh; chains of subdivided edges aren't yet
     * resolved (a known Level-1 limitation — selecting a host edge
     * that the void completely subdivided silently no-ops, same
     * graceful-degradation as a primary face that no longer exists).
     *
     * Populated only by `composeAssembly` and only when the assembly
     * actually ran the manifold round-trip (positives non-empty,
     * non-trivial path). The single-pair `composePolyhedral` doesn't
     * populate this — its callers don't render the composed mesh
     * directly.
     */
    primaryToComposed?: PrimaryToComposedMaps;
    /**
     * ADR-106 Q5 (option B) — which input faces each composed face came
     * from, for the live re-fit that runs when a drag settles
     * (`scene/LiveCurvedRefit.ts`). Populated by `composeAssembly` only,
     * and only when the output is the faceted substrate (not when the
     * Phase 6.1 analytic re-tag replaced it).
     */
    faceSources?: ComposedFaceSources;
}

/**
 * Face lineage of an assembly compose: the input face each numeric
 * `MeshGL.faceID` names, and the numeric ids whose triangles landed in
 * each composed face (after the coplanar merge).
 * @internal
 */
export interface ComposedFaceSources {
    /** Composed face id → numeric input face ids of its triangles. */
    composedFaceToInputFaceIds: ReadonlyMap<string, ReadonlySet<number>>;
    /** Numeric input face id → the operand (index into `positives` / `negatives`) and its face id. */
    inputFaces: ReadonlyMap<number, { sign: '+1' | '-1'; index: number; faceId: string }>;
}

/**
 * Forward map from input primary IDs to composed-mesh IDs. The values
 * are sets because Manifold can subdivide a primary entity into
 * multiple composed entities (e.g. a face cut by a void's perimeter
 * survives as one face with an inner loop, but if the void crosses the
 * boundary the face can split into multiple disjoint composed faces).
 *
 * IDs not present as keys are entities that didn't survive the
 * composition (rare for faces, common for vertices fully inside a
 * void's interior).
 * @internal
 */
export interface PrimaryToComposedMaps {
    /** Primary face ID → set of composed face IDs. */
    faces: Map<string, Set<string>>;
    /** Primary vertex ID → set of composed vertex IDs. */
    vertices: Map<string, Set<string>>;
    /** Primary half-edge ID → set of composed half-edge IDs. */
    halfEdges: Map<string, Set<string>>;
}

/**
 * ADR-007 Phase 2 — assembly-level composer.
 *
 * Generalizes the host's single-pair WebAssembly compose from a single
 * `(positive, negative)` pair to a full Kurmann signed-assembly:
 * union all positives, then difference each negative in turn.
 *
 *   result = (p1 ∪ p2 ∪ ... ∪ pP) − n1 − n2 − ... − nN
 *
 * Run-tagging: every negative is assigned a unique `runOriginalID`
 * (`NEGATIVE_ID_BASE + i`) so the output's per-triangle `runOriginalID`
 * tells {@link meshGLToHalfEdge} which void each interior face came
 * from — the corresponding `attributes` (color, semanticType) flow
 * through to the output face just like the single-pair case.
 *
 * Empty arrays:
 * - `positives.length === 0` returns the union of negatives' AABBs
 *   carved out of nothing — i.e., an empty mesh. Callers should avoid
 *   this case, but we defend by returning an empty result.
 * - `negatives.length === 0` returns the union of positives with no
 *   carving applied; interior face IDs is empty.
 *
 * Errors propagate from manifold-3d the same way as the single-pair
 * composer — non-manifold input on either side throws with a message
 * identifying which input failed.
 * @internal
 */
export interface AssemblyNegative {
    mesh: HalfEdgeMesh;
    attributes?: VoidAttributes;
    /**
     * ADR-007 Phase 4b — the caller never changes `mesh` after passing it
     * (a placed copy it keeps per placement). Its conversion is kept, and
     * a drag that moves another void cuts this one only once.
     */
    frozen?: boolean;
}

/**
 * Options for the assembly composer.
 * @internal
 */
export interface ComposeAssemblyOptions {
    /**
     * ADR-026 Phase 6.1 — run the analytic ruled-band re-tag post-pass
     * on the composed output. Default `true`; the
     * pass is gate-guarded and bails to the faceted output for any
     * geometry outside the certified flagship family, so disabling it
     * is only needed by tests that pin the faceted substrate itself.
     */
    analyticRetag?: boolean;
    /**
     * ADR-036 hygiene — weld the collinear subdivision chains
     * manifold leaves on composed face boundaries (the composer's
     * collinear-chain weld). Default `true`; disabling it
     * is only needed by tests that pin the fragmented substrate.
     */
    weldCollinearChains?: boolean;
    /**
     * §6.1 display hygiene — auto-smooth tessellation seams on the
     * composed output (the composer's tangent-continuous smoothing). Default
     * `true`; disabling it is only needed by tests that pin the
     * hard-edged substrate.
     */
    autoSmooth?: boolean;
    /**
     * ADR-007 Phase 4b — per positive, a key that changes whenever that
     * mesh's geometry does (the caller's revision of it). A positive with
     * a key keeps its conversion while the key holds, so a drag converts
     * an unchanged host once.
     */
    positiveKeys?: readonly (string | undefined)[];
    /**
     * Where this compose keeps what a drag reuses between
     * frames (the composer's session). A caller composing its
     * own scene passes its own and disposes it with the scene; without
     * one the composer's default session is used.
     */
    session?: ComposerCacheScope;
}

/**
 * What a composer keeps between a drag's frames, freed by `dispose`.
 * @internal
 */
export interface ComposerCacheScope {
    dispose(): void;
}

/**
 * What the kernel calls on a registered composer.
 * @internal
 */
export interface LiveComposer {
    /** Compose `negative` out of `positive`, or `null` while the composer's WASM is loading. */
    composePolyhedralSyncIfReady(
        positive: HalfEdgeMesh,
        negative: HalfEdgeMesh,
        attributes?: VoidAttributes,
        frame?: Matrix4,
        uniteOverlappingShells?: boolean,
    ): PolyhedralCompositionResult | null;
    /** Compose an assembly, or `null` while the composer's WASM is loading. */
    composeAssemblySyncIfReady(
        positives: HalfEdgeMesh[],
        negatives: AssemblyNegative[],
        options?: ComposeAssemblyOptions,
    ): PolyhedralCompositionResult | null;
    /** Whether the WASM has loaded. */
    isReady(): boolean;
    /** Load the WASM (once). */
    init(): Promise<unknown>;
}

let composer: LiveComposer | null = null;
let kernelComposer: LiveComposer | null = null;
let hostCommits = false;
let loader: (() => Promise<unknown>) | null = null;

/**
 * Called by the composer as it loads (`null` unregisters, for a test).
 * @internal
 */
export function registerLiveComposer(next: LiveComposer | null): void {
    composer = next;
}

/**
 * A host that has a composer registers how to load it (`null` forgets it).
 * @internal
 */
export function registerLiveComposerLoader(next: (() => Promise<unknown>) | null): void {
    loader = next;
}

/**
 * The registered composer, or `null`: none in the kernel package on its own.
 * @internal
 */
export function liveComposerOrNull(): LiveComposer | null {
    return composer;
}

/**
 * The kernel's own Boolean, offered as a composer (`bsp/BooleanComposer.ts`,
 * registered as the Boolean sweep and drill load; `null` forgets it). Every
 * committed push composes with it where it is loaded; the host's composer
 * answers only where it is not (a host build that holds the BSP out).
 * @internal
 */
export function registerKernelComposer(next: LiveComposer | null): void {
    kernelComposer = next;
}

/**
 * The kernel's Boolean composer, or `null` before the drill has loaded.
 * @internal
 */
export function kernelComposerOrNull(): LiveComposer | null {
    return kernelComposer;
}

/**
 * Whether the host's composer may answer a committed push: only in a build
 * that holds the kernel's Boolean out (`railSweepLoader.ts` says so as it
 * evaluates). Where the Boolean ships, a push before it has loaded
 * declines as still loading, so a result never depends on which engine
 * happened to be loaded.
 * @internal
 */
export function letHostComposerCommit(held: boolean): void {
    hostCommits = held;
}

/** The composer a committed result is composed with: the kernel's Boolean, else (Boolean held out) the host's. */
function committing(): LiveComposer | null {
    if (kernelComposer) return kernelComposer;
    return hostCommits && composer?.isReady() ? composer : null;
}

/**
 * Load the host's composer and its WASM, where the host has one; nothing
 * otherwise. A failed load leaves the composer unready, as a WASM still
 * loading does.
 * @internal
 */
export async function initLiveComposer(): Promise<void> {
    try {
        if (!composer && loader) await loader();
        await composer?.init();
    } catch {
        /* unready: the paths that need it decline */
    }
}

/**
 * The composer's WASM is loaded and ready.
 * @internal
 */
export function liveComposerReady(): boolean {
    return committing() !== null;
}

/**
 * {@link LiveComposer.composePolyhedralSyncIfReady}, `null` without a ready composer.
 * @internal
 */
export function composePolyhedralSyncIfReady(
    ...args: Parameters<LiveComposer['composePolyhedralSyncIfReady']>
): PolyhedralCompositionResult | null {
    return withRepair((c) => c.composePolyhedralSyncIfReady(...args));
}

/**
 * {@link LiveComposer.composeAssemblySyncIfReady}, `null` without a ready composer.
 * @internal
 */
export function composeAssemblySyncIfReady(
    ...args: Parameters<LiveComposer['composeAssemblySyncIfReady']>
): PolyhedralCompositionResult | null {
    return withRepair((c) => c.composeAssemblySyncIfReady(...args));
}

/**
 * Compose with {@link committing}; where the kernel's Boolean refuses its
 * input (it composes closed, non-self-intersecting solids, and an imported
 * triangle soup is often neither), the host's composer, where the host
 * has one, composes it instead. That is the one job left to the WASM: a
 * host without it (the kernel package on its own) refuses those, with the
 * Boolean's reason.
 */
function withRepair(run: (c: LiveComposer) => PolyhedralCompositionResult | null): PolyhedralCompositionResult | null {
    const c = committing();
    if (!c) return null;
    try {
        return run(c);
    } catch (refused) {
        if (c !== kernelComposer || !composer?.isReady()) throw refused;
        return run(composer);
    }
}
