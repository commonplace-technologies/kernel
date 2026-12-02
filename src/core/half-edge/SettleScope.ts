/**
 * The checks and repairs `settleAsLoaded` makes over a whole mesh, made
 * over what an edit wrote (`IndexRefile.readSettleWrites`) when the mesh
 * stood settled before it: what was not written is as the last settle
 * (or load) left it.
 *
 * Each whole-mesh pass is local to an entity or an edge: a tolerance, a
 * wire threaded into a loop, an edge with one flat face on both sides, a
 * straight edge's curve, the curve an edge's two halves share. Three
 * mesh-wide facts gate the scoped reads, remembered from the last
 * settle: whether any entity carries a tolerance (its cap is relative to
 * the whole mesh's box), whether any edge has more than one use (the
 * curve a radial ring shares), and whether any edge is a
 * `patch-intersection` (the grid-surface twins). While any of them holds,
 * or the edit sets one, the settle reads the whole mesh.
 * @internal
 */
import type { Face, HalfEdge, HalfEdgeMesh } from './HalfEdgeMesh';
import { LINE_CURVE } from './EdgeCurve';
import { JournalRecord } from './KernelJournal';
import type { SettleWrites } from './IndexRefile';


/**
 * The mesh-wide facts of the last settle.
 * @internal
 */
export interface SettleFacts {
    readonly tolerances: boolean;
    readonly radial: boolean;
    readonly patchCurves: boolean;
}

const facts = new WeakMap<HalfEdgeMesh, SettleFacts>();

/**
 * Remember `mesh`'s facts at a settle; `null` forgets them (a whole load follows).
 * @internal
 */
export function rememberSettleFacts(mesh: HalfEdgeMesh, f: SettleFacts | null): void {
    if (f) facts.set(mesh, f); else facts.delete(mesh);
}

/**
 * The facts of `mesh` read whole.
 * @internal
 */
export function readSettleFacts(mesh: HalfEdgeMesh, radial: boolean): SettleFacts {
    let tolerances = false;
    for (const v of mesh.vertices.values()) if (v.tol !== undefined) { tolerances = true; break; }
    let patchCurves = false;
    for (const h of mesh.halfEdges.values()) {
        if (!tolerances && h.tol !== undefined) tolerances = true;
        if (h.curve.type === 'patch-intersection') patchCurves = true;
        if (tolerances && patchCurves) break;
    }
    return { tolerances, radial, patchCurves };
}

/** When an entity entered its map: the map's order. */
function stamp(x: HalfEdge): number {
    return x instanceof JournalRecord ? x._inserted : Infinity;
}

/**
 * Settle `mesh` from `w`: `'whole'` when it cannot be read from the
 * writes (no facts remembered, a fact that holds or that the edit sets),
 * `'load'` when a load might change the state (the caller loads it
 * whole), else the facts after it, the writes' straight edges given the
 * one `LINE_CURVE` and their halves one curve object.
 * @internal
 */
export function settleWrites(mesh: HalfEdgeMesh, w: SettleWrites): SettleFacts | 'whole' | 'load' {
    const before = facts.get(mesh);
    if (!before || before.tolerances || before.radial) return 'whole';
    for (const v of w.vertices) if (v.tol !== undefined) return 'whole';
    // The half-edges a local check reads: those written, their twins,
    // and the loops of the faces written.
    const halves = new Set<HalfEdge>();
    const take = (h: HalfEdge | null): void => { if (h) halves.add(h); };
    for (const h of w.halfEdges) { take(h); take(h.twin); }
    for (const f of w.faces) {
        for (const loop of [f.outerLoop, ...(f.innerLoops ?? [])] as (HalfEdge | null | undefined)[]) {
            if (!loop) continue;
            let h: HalfEdge | null = loop;
            let guard = 0;
            do {
                take(h); take(h!.twin);
                h = h!.next;
                if (++guard > mesh.halfEdges.size) return 'whole';
            } while (h && h !== loop);
        }
    }
    let patchCurves = before.patchCurves;
    for (const h of halves) {
        if (mesh.halfEdges.get(h.id) !== h) continue;
        if (h.tol !== undefined || h.radialNext) return 'whole';
        if (h.curve.type === 'patch-intersection') patchCurves = true;
        if (mayBeRepaired(h)) return 'load';
    }
    // A load reads every straight edge as the one LINE_CURVE, and gives
    // an edge's halves one curve object: the first half in the mesh's
    // order that is not straight gives the other its curve.
    for (const h of halves) if (h.curve.type === 'line' && h.curve !== LINE_CURVE) h.curve = LINE_CURVE;
    for (const h of halves) {
        const t = h.twin;
        if (!t || mesh.halfEdges.get(h.id) !== h) continue;
        const [a, b] = stamp(h) <= stamp(t) ? [h, t] : [t, h];
        if (a.curve.type !== 'line') { if (b.curve !== a.curve) b.curve = a.curve; } else if (b.curve.type !== 'line') a.curve = b.curve;
    }
    return { tolerances: false, radial: false, patchCurves };
}

/**
 * Whether a load's format migrations (5a, 5c of `settleLoadedMesh`)
 * could change `e`'s edge: a face-less wire with a `.next` or `.prev`,
 * or one flat face on both sides (`HalfEdgeMeshIO.mayBeRepairedByLoad`).
 * @internal
 */
export function mayBeRepaired(e: HalfEdge): boolean {
    const t = e.twin;
    if (!t) return false;
    if (e.face === null) return t.face === null && (e.next !== null || e.prev !== null);
    return t.face === e.face && (e.face as Face).surface.kind === 'planar';
}
