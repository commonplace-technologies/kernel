/**
 * The kernel's Boolean composer (`BooleanComposer.ts`) under the names and
 * argument lists of the host's WASM composer, so a test that composed a
 * fixture with that composer composes it with the kernel's Boolean instead.
 * The WASM composer's float32 workarounds (a frame to compose in, the
 * shell-union flag, void attributes) are not needed with exact predicates
 * and are ignored.
 * @internal
 */
import type { HalfEdgeMesh } from '../half-edge/HalfEdgeMesh';
import type { AssemblyNegative, PolyhedralCompositionResult } from '../half-edge/LiveComposer';
import { loadKernel } from '../kernelLoad';
import { loadRailSweep } from '../scene/railSweepLoader';
import { composeAssemblyByBoolean, composeByBoolean } from './BooleanComposer';

/**
 * Load the kernel and the Boolean composer (the sweep and drill register it).
 * @internal
 */
export async function loadBooleanComposer(): Promise<void> {
    await loadKernel();
    await loadRailSweep();
}

/**
 * `positive − negative` with the kernel's Boolean.
 * @internal
 */
export function composePolyhedralSyncIfReady(positive: HalfEdgeMesh, negative: HalfEdgeMesh, ..._ignored: unknown[]): PolyhedralCompositionResult {
    return composeByBoolean(positive, negative);
}

/**
 * {@link composePolyhedralSyncIfReady}, after loading.
 * @internal
 */
export async function composePolyhedral(positive: HalfEdgeMesh, negative: HalfEdgeMesh, ..._ignored: unknown[]): Promise<PolyhedralCompositionResult> {
    await loadBooleanComposer();
    return composeByBoolean(positive, negative);
}

/**
 * The union of `positives` less each of `negatives`, with the kernel's Boolean.
 * @internal
 */
export function composeAssemblySyncIfReady(positives: HalfEdgeMesh[], negatives: AssemblyNegative[], ..._ignored: unknown[]): PolyhedralCompositionResult | null {
    return composeAssemblyByBoolean(positives, negatives);
}

/**
 * {@link composeAssemblySyncIfReady}, after loading; throws with no positive.
 * @internal
 */
export async function composeAssembly(positives: HalfEdgeMesh[], negatives: AssemblyNegative[], ..._ignored: unknown[]): Promise<PolyhedralCompositionResult> {
    await loadBooleanComposer();
    const r = composeAssemblyByBoolean(positives, negatives);
    if (!r) throw new Error('composeAssembly: no positive to compose');
    return r;
}
