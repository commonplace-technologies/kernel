/**
 * Whether a mesh reads as a load of a state would: the check, under
 * vitest, that a state written in place and then settled
 * (`HalfEdgeMeshIO.settleAsLoaded`) left nothing a load
 * (`meshFromJSON`) would have left otherwise. A commit used to load its
 * after-state whole (`StateChangeCommand`'s first run); it now writes it
 * through the journal, and this is what keeps the two the same.
 * @internal
 */
import { Vector3 } from '../math/linear';
import { HalfEdgeMesh, type HalfEdge } from './HalfEdgeMesh';
import { jsonEqual } from './RestoreInPlace';

/** Every item of the index, as `kind:id`, in the order a query over all of it returns them. */
function indexOrder(mesh: HalfEdgeMesh): string[] {
    const big = 1e300;
    return mesh.spatialIndex.queryBox(new Vector3(-big, -big, -big), new Vector3(big, big, big)).map((it) => `${it.type}:${it.id}`);
}

/** Which of an edge's halves and uses share one curve object with `h`, by id. */
function sharing(h: HalfEdge): string {
    return h.twin && h.twin.curve === h.curve ? 'twin' : '';
}

/**
 * What differs between `mesh` and a fresh load of `state`, or `null`:
 * the records, the spatial index's items and their order, and the curve
 * objects an edge's halves share.
 * @internal
 */
export function differenceFromLoadOf(mesh: HalfEdgeMesh, state: unknown): string | null {
    const fresh = new HalfEdgeMesh();
    fresh.fromJSON(state);
    if (!jsonEqual(HalfEdgeMesh.prototype.toJSON.call(mesh), fresh.toJSON())) return 'the records differ';
    const a = indexOrder(mesh), b = indexOrder(fresh);
    if (a.length !== b.length) return `the index holds ${a.length} items, a load's ${b.length}`;
    const at = a.findIndex((x, i) => x !== b[i]);
    if (at >= 0) {
        const where = (x: string): string => {
            const id = x.slice(x.indexOf(':') + 1);
            return `${x} in [${mesh.spatialIndex.cellsOf(id).join(' ')}] here, [${fresh.spatialIndex.cellsOf(id).join(' ')}] after a load`;
        };
        return `the index's item ${at} is ${a[at]}, a load's ${b[at]}: ${where(a[at])}; ${where(b[at])}`;
    }
    for (const h of mesh.halfEdges.values()) {
        const f = fresh.halfEdges.get(h.id);
        if (f && sharing(h) !== sharing(f)) return `half-edge ${h.id} (${h.curve.type}${h.twin ? '' : ', no twin'}) shares its curve as '${sharing(h)}', after a load as '${sharing(f)}'`;
    }
    return null;
}
