/**
 * The meshes that may hold a hidden flag (ADR-128 D3). Every path that can
 * write one (set hidden command, a load, a delta replay) marks its mesh
 * here, so a mesh never marked skips `meshVisibility`'s scan
 * (`KernelVisibility.ts`): a frame of a model with nothing hidden pays one
 * lookup. A scan that finds nothing unmarks.
 *
 * Its own module so `HalfEdgeMeshIO.ts` marks a loaded mesh without
 * importing `KernelVisibility.ts`, which imports `HalfEdgeMesh` (plan 132
 * W1: no runtime import cycles in the kernel package).
 * @internal
 */
export const mayHide = new WeakSet<object>();

/**
 * Record that `mesh` may now hold a hidden flag (see `meshVisibility`).
 * @internal
 */
export function markMayHide(mesh: object): void {
    mayHide.add(mesh);
}
