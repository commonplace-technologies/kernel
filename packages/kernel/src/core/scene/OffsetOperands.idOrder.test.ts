/**
 * An open chain offset by a signed distance goes to the same side
 * whatever the ids of its ends: the chain is walked from the end made
 * first, not the end whose id sorts first. Before, an arc offset by 0.5
 * came out at radius 1.5 or 2.5 depending only on the id strings (a
 * counter gaining a digit, a loaded document's UUIDs).
 */
import { beforeAll, describe, expect, it } from 'vitest';
import { meshVerbContext, type MeshHostContext } from '../commands/MeshHistory';
import { Vector3 } from '../math/linear';
import type { ArcCurve } from '../half-edge/EdgeCurve';
import { HalfEdgeMesh } from '../half-edge/HalfEdgeMesh';
import { withReversedIds } from '../half-edge/IdOrder.testutil';
import { loadKernel } from '../kernelLoad';
import { offsetParams, offsetVerb } from '../verbs/offsetVerb';
import { activeMesh } from '../verbs/VerbCore';
import { openPlanarChain } from './OffsetOperands';

beforeAll(async () => {
    await loadKernel();
}, 60_000);

/** A half circle of radius 2 about the origin, (2, 0, 0) → (−2, 0, 0), in z = 0. Returns its edge id. */
function halfCircle(mesh: HalfEdgeMesh): string {
    const a = mesh.addVertex(new Vector3(2, 0, 0));
    const b = mesh.addVertex(new Vector3(-2, 0, 0));
    const arc: ArcCurve = {
        type: 'arc', center: new Vector3(), normal: new Vector3(0, 0, 1), refAxis: new Vector3(1, 0, 0),
        radius: 2, startAngle: 0, sweepAngle: Math.PI,
    };
    return mesh.makeArcEdge(a, b, arc).id;
}

/** A free L, (0, 0) → (2, 0) → (2, 2) in z = 0, drawn from its corner out. Returns its edge ids. */
function cornerFirstL(mesh: HalfEdgeMesh): string[] {
    const corner = mesh.addVertex(new Vector3(2, 0, 0));
    const { edge: e1 } = mesh.makeEdgeVertex(corner, new Vector3(0, 0, 0));
    const { edge: e2 } = mesh.makeEdgeVertex(corner, new Vector3(2, 2, 0));
    return [e1.id, e2.id];
}

const corners = (mesh: HalfEdgeMesh, edgeIds: readonly string[]) =>
    openPlanarChain(mesh, edgeIds.map((id) => mesh.halfEdges.get(id)!))!.vertices.map((v) => v.position.toArray());

describe('openPlanarChain walks from the end made first, whatever the ids', () => {
    it('a half circle', () => {
        const mesh = new HalfEdgeMesh();
        const edge = halfCircle(mesh);
        const reversed = withReversedIds(mesh);
        expect(corners(mesh, [edge])).toEqual([[2, 0, 0], [-2, 0, 0]]);
        expect(corners(reversed.mesh, [reversed.idOf(edge)])).toEqual([[2, 0, 0], [-2, 0, 0]]);
    });

    it('an L whose ends were made after its corner', () => {
        const mesh = new HalfEdgeMesh();
        const edges = cornerFirstL(mesh);
        const reversed = withReversedIds(mesh);
        expect(corners(mesh, edges)).toEqual([[0, 0, 0], [2, 0, 0], [2, 2, 0]]);
        expect(corners(reversed.mesh, edges.map(reversed.idOf))).toEqual([[0, 0, 0], [2, 0, 0], [2, 2, 0]]);
    });
});

describe('Offset of a chain by a signed distance', () => {
    async function offsetRadii(reverse: boolean): Promise<number[]> {
        const ctx: MeshHostContext = meshVerbContext(new HalfEdgeMesh());
        const mesh = activeMesh(ctx);
        let edge = halfCircle(mesh);
        if (reverse) {
            const drawn = new HalfEdgeMesh();
            edge = halfCircle(drawn);
            edge = withReversedIds(drawn, mesh).idOf(edge);
        }
        const r = await offsetVerb(ctx, offsetParams.parse({ mode: 'chain', edgeIds: [edge], distance: 0.5 }));
        expect(r.error).toBeUndefined();
        return [...mesh.halfEdges.values()]
            .filter((h) => h.curve.type === 'arc')
            .map((h) => (h.curve as ArcCurve).radius)
            .sort((x, y) => x - y);
    }

    it('goes to the same side when the ids sort the other way', async () => {
        const drawn = await offsetRadii(false);
        expect(drawn).toEqual([1.5, 1.5, 2, 2]);
        expect(await offsetRadii(true)).toEqual(drawn);
    });
});
