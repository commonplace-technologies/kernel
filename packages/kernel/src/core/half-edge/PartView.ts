/**
 * A mesh seen as part of itself: its entity maps iterate and count the
 * part, and answer lookups from the whole (a trim's host on another solid
 * still resolves).
 */
import type { Face, HalfEdge, HalfEdgeMesh, Vertex } from './HalfEdgeMesh';
import { markScopedView } from './ValidatorRuleScope';

/**
 * The entities of a part of a mesh.
 * @internal
 */
export interface MeshPart {
    readonly vertices: Iterable<Vertex>;
    readonly halfEdges: Iterable<HalfEdge>;
    readonly faces: Iterable<Face>;
}

/**
 * `mesh` seen as `part` only (its lookups the whole mesh's).
 * @internal
 */
export function partView(mesh: HalfEdgeMesh, part: MeshPart): HalfEdgeMesh {
    const view = Object.create(mesh) as HalfEdgeMesh;
    Object.defineProperty(view, 'vertices', { value: new PartMap(mesh.vertices, byId(part.vertices)) });
    Object.defineProperty(view, 'halfEdges', { value: new PartMap(mesh.halfEdges, byId(part.halfEdges)) });
    Object.defineProperty(view, 'faces', { value: new PartMap(mesh.faces, byId(part.faces)) });
    markScopedView(view, mesh);
    return view;
}

/**
 * Entities by their ids, in the order given.
 * @internal
 */
export function byId<E extends { id: string }>(entities: Iterable<E>): Map<string, E> {
    const m = new Map<string, E>();
    for (const e of entities) m.set(e.id, e);
    return m;
}

/**
 * A map that is `part` as far as iterating and counting go, and answers
 * lookups from `all`.
 */
class PartMap<V> extends Map<string, V> {
    private readonly all: ReadonlyMap<string, V>;
    private readonly part: ReadonlyMap<string, V>;

    constructor(all: ReadonlyMap<string, V>, part: ReadonlyMap<string, V>) {
        super();
        this.all = all;
        this.part = part;
    }
    override get size(): number { return this.part.size; }
    override get(key: string): V | undefined { return this.all.get(key); }
    override has(key: string): boolean { return this.all.has(key); }
    override keys(): MapIterator<string> { return this.part.keys(); }
    override values(): MapIterator<V> { return this.part.values(); }
    override entries(): MapIterator<[string, V]> { return this.part.entries(); }
    override [Symbol.iterator](): MapIterator<[string, V]> { return this.part.entries(); }
    override forEach(fn: (value: V, key: string, map: Map<string, V>) => void, self?: unknown): void {
        for (const [k, v] of this.part) fn.call(self, v, k, this);
    }
}
