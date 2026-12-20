/**
 * The order a mesh's spatial index keeps each cell's items in
 * (`SpatialIndex.setOrder`): the order a build of the whole index files
 * them in (`HalfEdgeMeshIO.indexEdgesAndFaces`), read off the mesh, not off
 * when each item was filed. Every vertex first, in the mesh's order; then
 * every edge, its halves together, edges in the order of their first half
 * in the mesh and halves as `halfEdgesOfEdge` of that half lists them;
 * then every face, in the mesh's order.
 *
 * An index edited item by item then answers each query in the order one
 * built afresh from the same mesh does, so a state written in place (a
 * journal restore) reads as its load, and a query's ties, which picking
 * and the kernel's coincidence loops take the first of, do not depend on
 * the index's history.
 * @internal
 */
import type { HalfEdge, HalfEdgeMesh } from './HalfEdgeMesh';
import { JournalMap, JournalRecord } from './KernelJournal';
import { halfEdgesOfEdge, isRingCorruption } from './RadialRingCore';
import type { SpatialItem } from '../spatial/SpatialIndex';

/** Keys of one kind sit in a band of their own: vertices, then edges, then faces. */
const BAND = 2 ** 50;
/** An edge's halves sit together, this many slots for each. */
const HALVES = 64;

/** When an entity entered its map; `Infinity` when it has no stamp (last). */
function stampOf(x: unknown): number {
    return x instanceof JournalRecord ? x._inserted : Infinity;
}

/** The key of half-edge `h`: its edge's first half's stamp, then its place among the halves. */
function edgeKey(h: HalfEdge): number {
    let halves: HalfEdge[];
    try {
        halves = halfEdgesOfEdge(h);
    } catch (e) {
        if (isRingCorruption(e)) return Infinity;
        throw e;
    }
    let first = h;
    for (const x of halves) if (stampOf(x) < stampOf(first)) first = x;
    const ordered = first === h ? halves : halfEdgesOfEdge(first);
    const at = ordered.indexOf(h);
    return BAND + stampOf(first) * HALVES + Math.min(Math.max(at, 0), HALVES - 1);
}

const keys = new WeakMap<HalfEdgeMesh, (id: string, type: SpatialItem['type']) => number>();

/**
 * The key of each of `mesh`'s index items, or `null` when its maps carry
 * no entry stamps (not journaled): its index then keeps insertion order.
 * The same function for a mesh every time.
 * @internal
 */
export function meshIndexOrder(mesh: HalfEdgeMesh): ((id: string, type: SpatialItem['type']) => number) | null {
    if (!(mesh.vertices instanceof JournalMap) || !(mesh.halfEdges instanceof JournalMap) || !(mesh.faces instanceof JournalMap)) return null;
    let key = keys.get(mesh);
    if (!key) {
        key = (id, type) => {
            if (type === 'vertex') return stampOf(mesh.vertices.get(id));
            if (type === 'face') return 2 * BAND + stampOf(mesh.faces.get(id));
            const h = mesh.halfEdges.get(id);
            return h ? edgeKey(h) : Infinity;
        };
        keys.set(mesh, key);
    }
    return key;
}
