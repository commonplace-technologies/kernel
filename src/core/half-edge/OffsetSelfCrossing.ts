/**
 * The refusal for a push whose result failed validation, and was undone.
 * When the solid pushed was not one clean solid to begin with (its surface
 * passes through or folds onto itself, as meshes read from files often do:
 * Thingi10K, 2026-11-19), no carve of it can be valid, and the refusal says
 * that instead of blaming the distance. On an open sheet, a result whose
 * new wall lies on the surface beside it (validator rule 36: two faces on
 * each other) is the sheet-wall gap `GrownFaceOverlap.laidRefusal` names
 * (Thingi10K 338196).
 */
import { findSolidShells, solidPartOf } from './DisjointShells';
import type { HalfEdgeMesh } from './HalfEdgeMesh';
import { flatShellTriangles, overlapsItself, surfaceCrossesItself } from './SurfaceSelfCrossing';
import { toleranceContext } from '../ToleranceContext';
import { laidRefusal } from './GrownFaceOverlap';

/**
 * The code and sentence for an undone push of face `faceId` of `mesh`
 * (as it was before the push), whose result failed validation with `errors`.
 * @internal
 */
export function invalidResultRefusal(mesh: HalfEdgeMesh, faceId: string, errors: readonly string[] = []): { code: string; message: string } {
    const shell = findSolidShells(mesh).solids.find((s) => s.has(faceId));
    if (!shell && errors.length > 0 && errors.every((e) => e.includes('[rule36]'))) return laidRefusal(mesh, faceId);
    if (shell) {
        const part = shell.size === mesh.faces.size ? mesh : solidPartOf(mesh, [shell]);
        const tris = flatShellTriangles(part);
        if (overlapsItself(part) || (tris && surfaceCrossesItself(tris, toleranceContext.linear))) {
            return {
                code: 'offset.self-crossing-solid',
                message: 'This solid\'s surface passes through or folds onto itself, so it cannot be pushed. Repair the model where its faces cross or overlap and try again.',
            };
        }
    }
    return { code: 'offset.invalid-result', message: 'That offset was undone: the result was not a valid solid. Try a different distance or direction.' };
}
