/**
 * The kernel's own Boolean as the composer a committed push composes with
 * (`half-edge/LiveComposer.ts`): the carve of a flat face, a through-cut
 * of a sub-region, an island's moat, a grown prism's fuse. TypeScript,
 * with exact plane predicates, so it needs no frame to keep the cutter's
 * planes and no WASM (decided 2026-11-24: a
 * window pushed through is common in architecture, and no committed
 * result may need the WASM composer).
 *
 * Registers itself as it evaluates; the Boolean drill imports it, so it
 * is registered once the sweep and drill have loaded (`railSweepLoader`).
 * A Boolean that refuses throws its reason, as the WASM composer does when
 * it fails; a difference that leaves nothing returns an empty mesh, which
 * the push reads as "too far".
 * @internal
 */
import { HalfEdgeMesh } from '../half-edge/HalfEdgeMesh';
import type { AssemblyNegative, LiveComposer, PolyhedralCompositionResult } from '../half-edge/LiveComposer';
import { registerKernelComposer } from '../half-edge/LiveComposer';
import { meshDifference, meshUnion } from './MeshBoolean';

type Op = typeof meshDifference;

/**
 * `op(a, b)`: the exact engine first (ADR-118 D1, ruling R2), the BSP
 * engine re-fitted onto curved sources where it refuses; the empty mesh
 * when a difference leaves nothing.
 */
function apply(op: Op, a: HalfEdgeMesh, b: HalfEdgeMesh): HalfEdgeMesh {
    const r = op(a, b, { exactFirst: true, refitCurvedFaces: true });
    if (r.ok) return r.mesh;
    if (r.reason === 'empty-result' && op === meshDifference) return new HalfEdgeMesh();
    throw new Error(r.detail);
}

const composed = (mesh: HalfEdgeMesh): PolyhedralCompositionResult => ({ mesh, interiorFaceIds: [] });

/**
 * `positive − negative`. The frame and the shell-union flag are the WASM
 * composer's float32 workarounds; exact predicates need neither.
 * @internal
 */
export function composeByBoolean(positive: HalfEdgeMesh, negative: HalfEdgeMesh): PolyhedralCompositionResult {
    return composed(apply(meshDifference, positive, negative));
}

/**
 * The union of `positives`, less each of `negatives` in turn.
 * @internal
 */
export function composeAssemblyByBoolean(positives: HalfEdgeMesh[], negatives: AssemblyNegative[]): PolyhedralCompositionResult | null {
    const [first, ...rest] = positives;
    if (!first) return null;
    let mesh = first;
    for (const p of rest) mesh = apply(meshUnion, mesh, p);
    for (const n of negatives) mesh = apply(meshDifference, mesh, n.mesh);
    return composed(mesh);
}

const booleanComposer: LiveComposer = {
    composePolyhedralSyncIfReady: composeByBoolean,
    composeAssemblySyncIfReady: composeAssemblyByBoolean,
    isReady: () => true,
    init: () => Promise.resolve(),
};

registerKernelComposer(booleanComposer);
