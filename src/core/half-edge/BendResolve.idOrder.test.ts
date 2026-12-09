/**
 * The bend re-solve visits corners and faces in the mesh's order, not in
 * the order their ids sort: a refusal names the same face, and a solve
 * gives the same positions, whatever the ids. Before, the face an
 * `edge-collapses` refusal named (the one the user is shown) followed the
 * id strings, which sort by how the ids were drawn (a counter gaining a
 * digit, a loaded document's UUIDs).
 */
import { describe, expect, it } from 'vitest';
import { Vector3 } from '../math/linear';
import type { HalfEdgeMesh } from './HalfEdgeMesh';
import { withReversedIds } from './IdOrder.testutil';
import { FRAMES } from './PlaneResolve.testutil';
import { D, roofedBox, vertexAt } from './BendResolve.testutil';
import { resolveBend, resolveMoveBend, type MoveBendResult } from './BendResolve';

const key = (p: Vector3) => p.toArray().map((x) => x.toFixed(6)).join(',');

/** The centroid of each face `ids` names, sorted: the faces, independent of their ids. */
function facesAt(mesh: HalfEdgeMesh, ids: readonly string[]): string[] {
    return ids.map((id) => {
        const vs = mesh.getFaceVertices(mesh.faces.get(id)!);
        return key(vs.reduce((c, v) => c.add(v.position), new Vector3()).divideScalar(vs.length));
    }).sort();
}

function refusedFaces(mesh: HalfEdgeMesh, r: MoveBendResult): string[] {
    if (r.kind !== 'refused') throw new Error(`expected a refusal, got ${r.kind}`);
    return facesAt(mesh, r.rejection.faceIds);
}

describe.each(FRAMES)('BendResolve reads no id order — $name', (f) => {
    it('an edge-collapses refusal names the same face', () => {
        const m = roofedBox(f);
        const { mesh: r, idOf } = withReversedIds(m);
        const delta = D(f, -1, -1, 1);
        const a = refusedFaces(m, resolveMoveBend(m, [vertexAt(m, f, 1, 1, 1).id], delta));
        const b = refusedFaces(r, resolveMoveBend(r, [idOf(vertexAt(m, f, 1, 1, 1).id)], delta));
        expect(b).toEqual(a);
    });

    it('a split solve places the same corners', () => {
        const m = roofedBox(f);
        const { mesh: r, idOf } = withReversedIds(m);
        const turn = (mesh: HalfEdgeMesh, id: (s: string) => string) => {
            const targets = new Map<string, Vector3>();
            for (const [x, y] of [[1, 1], [1, -1]] as const) {
                const v = vertexAt(m, f, x, y, 0);
                targets.set(id(v.id), mesh.vertices.get(id(v.id))!.position.clone().add(D(f, 0.2 * y, 0, 0)));
            }
            const out = resolveBend(mesh, targets);
            if (out.kind !== 'resolved') return out.kind;
            return [...out.positions.entries()].map(([vid, p]) => `${key(mesh.vertices.get(vid)!.position)}→${key(p)}`).sort();
        };
        expect(turn(r, idOf)).toEqual(turn(m, (s) => s));
    });
});
