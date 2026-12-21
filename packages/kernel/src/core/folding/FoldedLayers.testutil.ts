/**
 * A sheet folded flat, for the layer-lift tests.
 */
import { kernelQuery } from '../half-edge/KernelQuery';
import { halvedSquare } from './FoldSheet.testutil';
import { planFold } from './planFold';
import type { CreaseKind } from './CreaseMark';

/**
 * A halved square marked `kind` and folded shut towards its mark.
 * @internal
 */
export function foldedHalves(kind: CreaseKind) {
    const f = halvedSquare();
    for (const h of f.mesh.halfEdges.values()) if (h.face && h.twin?.face) h.crease = { kind };
    const q = kernelQuery(f.mesh)!;
    const faceIds = q.faceIds();
    const plan = planFold(q, { faceIds, groundFaceId: faceIds[0], progress: 1 });
    if (!plan.ok) throw new Error(plan.message);
    const p = plan.solver.positions();
    plan.sheet.vertexIds.forEach((id, i) => f.mesh.vertices.get(id)!.position.set(p[i * 3], p[i * 3 + 1], p[i * 3 + 2]));
    return f;
}
