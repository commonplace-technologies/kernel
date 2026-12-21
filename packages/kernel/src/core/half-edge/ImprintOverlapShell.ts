/**
 * Imprint Intersections on two faces that lie on each other over an area
 * (ADR-108 D3: each one's outline is cut into the other), when both are
 * faces of one closed shell: a sweep kept crossing itself (ADR-108
 * Layer 4) lays two of its walls on each other. Cutting each outline into
 * the other then makes two faces of the shell on one region, which
 * validator rule 36 refuses in any shell, so the postcondition gate rolled
 * the imprint back (fuzz hunt 13ba2c012f). No division of the two is
 * valid: the imprint refuses first, typed (`faces-overlap`).
 * @module
 */
import type { Face, HalfEdgeMesh } from './HalfEdgeMesh';
import { say, sentencesAtLoad } from '../messages/sayAtLoad';

/**
 * The `faces-overlap` refusal's sentence when the two faces bound one solid.
 * @internal
 */
export const FACES_OVERLAP_ONE_SHELL = sentencesAtLoad(say('faces-overlap#one-shell'));

/**
 * Whether `a` and `b` are faces of one closed shell: `b` is reached from
 * `a` face to face across twin pairs, and every half-edge of the faces
 * walked has a face across. A sheet, open, is not read: the layers of a
 * sheet folded shut lie on each other by design (rule 36 passes them).
 * @internal
 */
export function inOneClosedShell(mesh: HalfEdgeMesh, a: Face, b: Face): boolean {
    const seen = new Set<Face>([a]);
    const stack: Face[] = [a];
    while (stack.length > 0) {
        const f = stack.pop()!;
        for (const h of mesh.getFaceHalfEdges(f, 'all')) {
            const across = h.twin?.face;
            if (!across || !mesh.faces.has(across.id)) return false;
            if (!seen.has(across)) { seen.add(across); stack.push(across); }
        }
    }
    return seen.has(b);
}

