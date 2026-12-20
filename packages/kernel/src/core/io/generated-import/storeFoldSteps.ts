/**
 * Store a source's fold sequence on the creases the
 * builder made (`HalfEdge.foldSteps`): each crease's angle at each step,
 * 0 at a step that does not name it. Its own module, out of the builder.
 * @module
 */
import type { ImportFoldStep, Vec3 } from './ImportIR';

/** The few half-edge fields this writes, so the module reads no kernel internals (the builder hands them over). */
interface CreaseHalf {
    readonly face: unknown;
    readonly twin: CreaseHalf | null;
    foldSteps?: number[];
}

/**
 * Write `steps` onto the creases of `mesh` whose ends `find` locates (the
 * builder's welded-position lookup); an edge without a face on each side
 * is no crease and is left alone.
 * @internal
 */
export function storeFoldSteps<V>(
    steps: readonly ImportFoldStep[],
    find: (p: Vec3) => V[],
    mesh: { findHalfEdge(a: V, b: V): CreaseHalf | null | undefined },
): void {
    const n = steps.length;
    const lists = new Map<CreaseHalf, number[]>();
    steps.forEach(({ creases }, k) => {
        for (const { ends: [a, b], degrees } of creases) {
            for (const va of find(a)) for (const vb of find(b)) {
                const h = mesh.findHalfEdge(va, vb);
                if (!h?.face || !h.twin?.face) continue;
                let list = lists.get(h) ?? lists.get(h.twin);
                if (!list) { list = new Array<number>(n).fill(0); lists.set(h, list); }
                list[k] = degrees;
            }
        }
    });
    for (const [h, list] of lists) {
        h.foldSteps = list;
        h.twin!.foldSteps = [...list];
    }
}
