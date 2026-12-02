/**
 * Whether a mesh is closed, apart from the validator (`MeshValidator.ts`)
 * so the scene can ask it without loading the validator: the validator
 * is in the edit lane, off first paint (its first-paint rule).
 */
import type { HalfEdgeMesh } from './HalfEdgeMesh';
import { meshStoresRadialRing, radialEdgeOpsOrNull } from './RadialRingCore';

/**
 * Whether every half-edge in the mesh has a non-null face on both
 * itself and its twin. Used by rule 10 to gate the signed-volume
 * check — an open mesh's enclosed volume is undefined.
 *
 * Exported (ADR-078 fast-follow) so callers can decide whether to assert
 * the closed-mesh Euler–Poincaré postcondition (`validateMesh`'s
 * `expectClosed`): a closed-solid operand's result must stay closed, an
 * open sheet's need not.
 * @internal
 */
export function isMeshClosed(mesh: HalfEdgeMesh): boolean {
    let open = false;
    for (const h of mesh.halfEdges.values()) {
        if (h.face === null || !h.twin || h.twin.face === null) { open = true; break; }
    }
    if (!open) return true;
    // ADR-110 D7 — a closed shell carrying attached sheets (a fin, a
    // flange, an inner wall: open geometry joined to it through an edge
    // with more than one use) is closed: the shells are what composite,
    // orient and are measured, and the sheets are carried. Before the
    // radial ring module has loaded, such a mesh reads open, as it did.
    if (!meshStoresRadialRing(mesh)) return false;
    const ops = radialEdgeOpsOrNull();
    return ops ? ops.closedWithAttachedSheets(mesh) : false;
}
