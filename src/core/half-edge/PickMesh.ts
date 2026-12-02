/**
 * Which mesh a pick (`KernelPick.ts`) reads, for the kernel's own modules
 * behind the pick contract (`KernelPickExact.ts`). Not a seam module: code
 * outside the kernel holds the pick, never the mesh behind it.
 * @internal
 */
import type { HalfEdgeMesh } from './HalfEdgeMesh';

const meshes = new WeakMap<object, HalfEdgeMesh>();

/**
 * Record the mesh behind a pick (`kernelPick` does, once per mesh).
 * @internal
 */
export function registerPickMesh(pick: object, mesh: HalfEdgeMesh): void {
    meshes.set(pick, mesh);
}

/**
 * The mesh behind a pick, or `null` for one this kernel did not make.
 * @internal
 */
export function meshOfPick(pick: object): HalfEdgeMesh | null {
    return meshes.get(pick) ?? null;
}
