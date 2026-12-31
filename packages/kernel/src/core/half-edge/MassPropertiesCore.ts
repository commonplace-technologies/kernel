/**
 * The eager seam for {@link computeMassProperties} (`MassProperties.ts`),
 * which rides off the first-paint path with `FaceArea`. A synchronous
 * reader ({@link massPropertiesOrNull}, `KernelQuery.massProperties`) gets
 * `null` until the chunk lands (and the load is started); an async one
 * awaits {@link loadMassProperties}.
 * @internal
 */
import type { HalfEdgeMesh } from './HalfEdgeMesh';
import type { MassPropertiesOptions, MassPropertiesResult } from './MassProperties';
import { kernelPart } from '../kernelPart';

type MassPropertiesModule = typeof import('./MassProperties');

let loaded: MassPropertiesModule | null = null;

/** The part behind {@link loadMassProperties}. */
const massPropertiesPart = kernelPart('mass-properties', () => import('./MassProperties').then((m) => (loaded = m)));

/**
 * Load (once) the mass-properties module: until it has loaded,
 * `kernelQuery(mesh).massProperties()` reads `null` (and starts the load).
 * `loadKernel()` loads it with every other part.
 *
 * @since 2026-Q4
 * @stability experimental
 * @experimental — stable-by target: 2027-Q2
 */
export function loadMassProperties(): Promise<void> {
    return massPropertiesPart().then(() => undefined);
}

/**
 * The mass properties (see `MassProperties.computeMassProperties`), or
 * `null` while the module is still loading — the load is started.
 * @internal
 */
export function massPropertiesOrNull(mesh: HalfEdgeMesh, options?: MassPropertiesOptions): MassPropertiesResult | null {
    if (!loaded) {
        void loadMassProperties().catch(() => undefined);
        return null;
    }
    return loaded.computeMassProperties(mesh, options);
}
