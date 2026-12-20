/**
 * A sheet folded three times, kept as the model was
 * before and after each Fold: the fold history `FoldSequence` reads and a
 * FOLD file carries as frames.
 */
import type { HalfEdgeMesh } from '../half-edge/HalfEdgeMesh';
import { kernelQuery, type KernelQuery } from '../half-edge/KernelQuery';
import { miuraSheet } from './FoldSheet.testutil';
import { planFold } from './planFold';

/** A 4 × 4 Miura sheet marked to fold in its Miura mode. */
function markedMiura() {
    const f = miuraSheet(4, 4);
    const index = new Map(f.vertices.map((v, k) => [v.id, k]));
    for (const h of f.mesh.halfEdges.values()) {
        if (!h.twin || !h.face || !h.twin.face) continue;
        const a = index.get(h.twin.vertex.id)!, b = index.get(h.vertex.id)!;
        const [ia, ja, ib] = [Math.floor(a / 5), a % 5, Math.floor(b / 5)];
        const mountain = ia === ib ? ia % 2 === 0 : (Math.min(ia, ib) + ja) % 2 === 1;
        h.crease = { kind: mountain ? 'mountain' : 'valley' };
    }
    return f;
}

/** Fold `mesh` towards its marks to `progress`, in place. */
function foldTo(mesh: HalfEdgeMesh, progress: number): void {
    const q = kernelQuery(mesh)!;
    const faceIds = q.faceIds();
    const plan = planFold(q, { faceIds, groundFaceId: faceIds[0], progress });
    if (!plan.ok) throw new Error(plan.message);
    const p = plan.solver.positions();
    plan.sheet.vertexIds.forEach((id, i) => mesh.vertices.get(id)!.position.set(p[i * 3], p[i * 3 + 1], p[i * 3 + 2]));
}

/**
 * The model before and after each of three folds towards the marks, and once between with nothing done (no step).
 * @internal
 */
export function threeFolds(): { mesh: HalfEdgeMesh; states: KernelQuery[] } {
    const { mesh } = markedMiura();
    const states = [kernelQuery(mesh.clone())!];
    for (const t of [0.3, 0.6, null, 0.9]) {
        if (t !== null) foldTo(mesh, t);
        states.push(kernelQuery(mesh.clone())!);
    }
    return { mesh, states };
}

