/**
 * Shells of an exact Boolean's result thinner than the weld: no part of
 * it (`sewExactBoolean`). Split from ExactBoolean.ts (file-size cap).
 * @internal
 */
import type { HalfEdgeMesh } from '../half-edge/HalfEdgeMesh';
import { computeFaceSurfaceArea } from '../half-edge/FaceArea';
import { computeSignedVolume } from '../half-edge/MeshValidator';
import { activeWeldTolerance } from '../half-edge/Cutter';
import { findSolidShells, solidPartOf, solidShellsKeepingIds } from '../half-edge/DisjointShells';

/**
 * `mesh` less every closed shell {@link thinnerThanWeld}, where another
 * shell is left: two of the operands' faces a weld apart sewn into a
 * shell of their own beside the real result (an intersection of two
 * cylinders, one a millionth off the other's end: a flat shell of two
 * coincident faces at that end, which the next Boolean could not read the
 * sense of; fuzz hunt 4293349a53). The same verdict as a result that is
 * all sliver (`select:empty-result`), shell by shell.
 * @internal
 */
export function withoutWeldThinShells(mesh: HalfEdgeMesh): HalfEdgeMesh {
    const { solids } = findSolidShells(mesh);
    if (solids.length < 2) return mesh;
    // Each shell measured on its own copy, all of them split off in one pass:
    // a whole-mesh copy per shell made this quadratic in the result (a cut
    // into a 5,000-face model of 70 shells spent 15 s here).
    const parts = solidShellsKeepingIds(mesh, solids);
    const keep = solids.filter((_, i) => !thinnerThanWeld(parts[i]));
    return keep.length === solids.length || keep.length === 0 ? mesh : solidPartOf(mesh, keep);
}

/**
 * Whether `mesh` encloses no more than a surface moved by half the weld
 * sweeps over its area.
 * @internal
 */
export function thinnerThanWeld(mesh: HalfEdgeMesh): boolean {
    let area = 0;
    for (const face of mesh.faces.values()) area += computeFaceSurfaceArea(mesh, face);
    if (!(area > 0)) return false;
    return Math.abs(computeSignedVolume(mesh)) <= (activeWeldTolerance() * area) / 2;
}

/** A result's volume past this many weld widths times its box's squared diagonal is not measured as a sliver. */
const THIN_GATE = 64;

/**
 * Whether a whole result of volume `volume` is thinner than the weld
 * ({@link thinnerThanWeld}): an intersection of a box with a cylinder
 * whose end it only touches, sewn as two coincident faces that close a
 * valid shell in one operand order and none in the other (fuzz hunt
 * 4293349a53). Its faces are measured only when the volume is small
 * enough for that.
 * @internal
 */
export function resultThinnerThanWeld(mesh: HalfEdgeMesh, volume: number): boolean {
    let x0 = Infinity, y0 = Infinity, z0 = Infinity, x1 = -Infinity, y1 = -Infinity, z1 = -Infinity;
    for (const v of mesh.vertices.values()) {
        const p = v.position;
        x0 = Math.min(x0, p.x); y0 = Math.min(y0, p.y); z0 = Math.min(z0, p.z);
        x1 = Math.max(x1, p.x); y1 = Math.max(y1, p.y); z1 = Math.max(z1, p.z);
    }
    const diagSq = (x1 - x0) ** 2 + (y1 - y0) ** 2 + (z1 - z0) ** 2;
    if (!(Math.abs(volume) <= THIN_GATE * activeWeldTolerance() * diagSq)) return false;
    return thinnerThanWeld(mesh);
}
