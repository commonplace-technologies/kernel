/**
 * Plan 202 K7, §6 rule 1: a verb that makes a face which is not
 * paper (its developability certificate neither `constructed` nor
 * `recognized`) says so. Skin between two skew lines, and Move, Rotate or
 * Scale twisting a flat quad beside the selection (ADR-100), make a
 * hyperbolic paraboloid on purpose; the person is told the face will not
 * unfold, as Merge Triangle Pair and the Developable Brush's ruled
 * fallback already tell them. A Loft between profiles turned against
 * each other twists its walls, and a Revolve of a curved profile makes
 * doubly curved walls (a torus, a sphere): both say so too.
 * Host code lists which verbs may.
 *
 * Only faces with a corner moved and a corner not ({@link bentFaces}) are
 * read, before and after: a face that was paper and is not any more is
 * the loss. The certificate reader loads lazily (it is not on first
 * paint).
 * @internal
 */
import type { Face, HalfEdgeMesh } from '../half-edge/HalfEdgeMesh';
import { collectVertexRing } from '../half-edge/VertexRingWalk';
import { kernelPart } from '../kernelPart';
import type { VerbNotice } from './VerbNotice';

let certificates: typeof import('../analysis/DevelopabilityCertificate') | null = null;

/**
 * Load the certificate reader {@link notPaper} needs.
 * @internal
 */
export const loadPaperCheck = kernelPart('paper-check', () =>
    import('../analysis/DevelopabilityCertificate').then((m) => { certificates = m; return m; }));

/**
 * The faces among `faces` that are not paper. Empty until
 * {@link loadPaperCheck} has resolved.
 * @internal
 */
export function notPaper(mesh: HalfEdgeMesh, faces: Iterable<Face>): Face[] {
    const c = certificates;
    if (!c) return [];
    return [...faces].filter((f) => mesh.faces.has(f.id) && !c.isPaperCertificate(c.developabilityCertificate(mesh, f)));
}

/**
 * The faces of `mesh` made since `before` (the face ids it had) that are
 * not paper: what a verb that builds new faces (Loft, Revolve) says it
 * made. Empty until {@link loadPaperCheck} has resolved.
 * @internal
 */
export function newFacesNotPaper(mesh: HalfEdgeMesh, before: ReadonlySet<string>): Face[] {
    return notPaper(mesh, [...mesh.faces.values()].filter((f) => !before.has(f.id)));
}

/**
 * The faces a transform of the vertices `moved` can reshape: those with a
 * corner moved and a corner not. A face moved whole is a rigid image and
 * keeps its certificate, so a large selection moved whole reads none.
 * @internal
 */
export function bentFaces(mesh: HalfEdgeMesh, moved: ReadonlySet<string>): Face[] {
    // A face with a corner moved and one not has an edge from one to the
    // other on its boundary: read only those edges' faces.
    const out = new Map<string, Face>();
    if (moved.size * 4 > mesh.vertices.size) {
        // Most of the model moves: one pass over its half-edges.
        for (const h of mesh.halfEdges.values()) {
            const from = h.twin?.vertex;
            if (h.face && from && moved.has(from.id) !== moved.has(h.vertex.id)) out.set(h.face.id, h.face);
        }
        return [...out.values()];
    }
    const bound = mesh.loopWalkBound();
    for (const id of moved) {
        const v = mesh.vertices.get(id);
        if (!v) continue;
        for (const h of collectVertexRing(v, bound, 'paperNotice/bentFaces')) {
            if (moved.has(h.vertex.id)) continue;
            for (const f of [h.face, h.twin?.face]) if (f) out.set(f.id, f);
        }
    }
    return [...out.values()];
}

/**
 * The notice for `count` faces a verb made that are not paper.
 * @internal
 */
export function notPaperNotice(code: string, verb: string, count: number): VerbNotice {
    const what = count === 1 ? 'a face that is' : `${count} faces that are`;
    return {
        level: 'warning',
        code,
        message: `${verb} made ${what} not developable: it will not unfold flat.`,
    };
}
