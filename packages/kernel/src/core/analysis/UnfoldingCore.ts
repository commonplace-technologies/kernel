/**
 * The eager seam for the kernel's unfold read side (`Unfolding.ts`), which
 * rides off the first-paint path with the flattener. A synchronous reader
 * (`KernelQuery.develop` / `KernelQuery.unfold`) gets `null` until the
 * chunk lands (and the load is started); an async one awaits
 * {@link loadUnfolding}.
 * @internal
 */
import { kernelPart } from '../kernelPart';

type UnfoldingModule = typeof import('./Unfolding');

let loaded: UnfoldingModule | null = null;

/** The part behind {@link loadUnfolding}. */
const unfoldingPart = kernelPart('unfolding', () => import('./Unfolding').then((m) => (loaded = m)));

/**
 * Load (once) the unfold module: until it has loaded, `kernelQuery(mesh)`'s
 * `develop` and `unfold` read `null` (and start the load). `loadKernel()`
 * loads it with every other part.
 *
 * @since 2026-Q4
 * @stability experimental
 * @experimental — stable-by target: 2027-Q2
 */
export function loadUnfolding(): Promise<void> {
    return unfoldingPart().then(() => undefined);
}

/**
 * The unfold module, or `null` while it is still loading: the load is started.
 * @internal
 */
export function unfoldingOrNull(): UnfoldingModule | null {
    if (!loaded) void loadUnfolding().catch(() => undefined);
    return loaded;
}
