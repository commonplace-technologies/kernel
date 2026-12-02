/**
 * The eager seam of the curved-surface builders (`CurvedSurfaceBuilders.ts`):
 * extrude, loft, revolve, the developable and bicubic face makers and the
 * frame inset. `HalfEdgeMesh`'s facade methods for them call through here,
 * so the builders stay off first paint (the bundle budget).
 *
 * Nothing on the first frame builds a face: every caller is a tool, a verb,
 * an importer or the Context regenerator, each loaded on first use. Each
 * module that calls one of these facade methods imports
 * `CurvedSurfaceBuilders` statically, and the builders register themselves
 * as they evaluate, so the registration has landed before the call.
 * {@link requireCurvedSurfaceBuilders} throws rather than degrade when a
 * caller skipped that import.
 * @internal
 */
import { kernelPart } from '../kernelPart';

/**
 * The builders `CurvedSurfaceBuilders.ts` registers.
 * @internal
 */
export type CurvedSurfaceBuildersImpl = typeof import('./CurvedSurfaceBuilders').CURVED_SURFACE_BUILDERS;

let registered: CurvedSurfaceBuildersImpl | null = null;

/**
 * Called by `CurvedSurfaceBuilders.ts` when it evaluates.
 * @internal
 */
export function registerCurvedSurfaceBuilders(impl: CurvedSurfaceBuildersImpl | null): void {
    registered = impl;
}

const curvedSurfaceBuildersPart = kernelPart('curved-surface-builders', async () => {
    const mod = await import('./CurvedSurfaceBuilders');
    registerCurvedSurfaceBuilders(mod.CURVED_SURFACE_BUILDERS);
}, () => registered !== null);

/**
 * Load (once) the builders.
 * @internal
 */
export function loadCurvedSurfaceBuilders(): Promise<void> {
    return curvedSurfaceBuildersPart();
}

/**
 * The builders. Throws when they have not landed: the calling module owed
 * a static `import './CurvedSurfaceBuilders'` (or an
 * `await loadCurvedSurfaceBuilders()`).
 * @internal
 */
export function requireCurvedSurfaceBuilders(): CurvedSurfaceBuildersImpl {
    if (!registered) {
        void loadCurvedSurfaceBuilders().catch(() => undefined);
        throw new Error(
            'CurvedSurfaceBuilders is not loaded: import it (or await loadCurvedSurfaceBuilders()) before building a face',
        );
    }
    return registered;
}
