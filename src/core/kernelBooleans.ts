/**
 * The package's three Boolean functions (ADR-132), in a module of their
 * own beside `kernelApi.ts`, which declares the rest of the surface.
 */
import { meshDifference as meshDifferenceImpl, meshIntersection as meshIntersectionImpl, meshUnion as meshUnionImpl } from './bsp/MeshBoolean';
import type { BooleanOptions as BooleanOptionsImpl, BooleanResult as BooleanResultImpl } from './bsp/MeshBoolean';
import type { HalfEdgeMesh } from './half-edge/HalfEdgeMesh';

/**
 * The three functions run as the `unite`, `subtract` and `intersect` verbs
 * do (ADR-118 D1): the exact engine first, and where it refuses, the BSP
 * engine with each cut curved wall put back on its own surface, its answer
 * kept only where nothing is left faceted (else a refusal, since
 * 2026-12-18). An option the caller sets wins: `exactFirst: false` is the
 * BSP engine alone, `exactOnly: true` refuses (`exact-refused`) where the
 * exact engine does. The exact engine loads with the rest of the kernel:
 * before `await loadKernel()` the Boolean refuses, saying it is still
 * loading.
 */
function withExactFirst(options: BooleanOptionsImpl | undefined): BooleanOptionsImpl {
    return { exactFirst: true, refitCurvedFaces: true, ...options };
}

/**
 * The union of two solids, as a new mesh or a reason it was refused. The
 * exact engine runs first, as in `unite`.
 *
 * @deprecated Use `unite`, which edits the mesh as one undoable step
 * and reports the engine that answered. To be removed in 0.2.0.
 * @since 2026-Q4
 * @stability experimental
 * @experimental — stable-by target: 2027-Q2
 */
export function meshUnion(a: HalfEdgeMesh, b: HalfEdgeMesh, options?: BooleanOptionsImpl): BooleanResultImpl {
    return meshUnionImpl(a, b, withExactFirst(options));
}

/**
 * The intersection of two solids, as a new mesh or a reason it was
 * refused. The exact engine runs first, as in `intersect`.
 *
 * @deprecated Use `intersect`, which edits the mesh as one undoable
 * step and reports the engine that answered. To be removed in 0.2.0.
 * @since 2026-Q4
 * @stability experimental
 * @experimental — stable-by target: 2027-Q2
 */
export function meshIntersection(a: HalfEdgeMesh, b: HalfEdgeMesh, options?: BooleanOptionsImpl): BooleanResultImpl {
    return meshIntersectionImpl(a, b, withExactFirst(options));
}

/**
 * The first solid less the second, as a new mesh or a reason it was
 * refused. The exact engine runs first, as in `subtract`.
 *
 * @deprecated Use `subtract`, which edits the mesh as one undoable
 * step and reports the engine that answered. To be removed in 0.2.0.
 * @since 2026-Q4
 * @stability experimental
 * @experimental — stable-by target: 2027-Q2
 */
export function meshDifference(a: HalfEdgeMesh, b: HalfEdgeMesh, options?: BooleanOptionsImpl): BooleanResultImpl {
    return meshDifferenceImpl(a, b, withExactFirst(options));
}
