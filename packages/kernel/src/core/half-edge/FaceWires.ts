/**
 * The wires drawn on a face and attached to its outline — a line from a
 * corner partway across the face — which an Offset of the face carries
 * with it.
 *
 * Such a wire is in the vertex rings and in no face loop (ADR-109 phase
 * 4); its place in the ring at the corner says it lies in the face. The
 * face's traced region cycle (`FaceRegion.traceRegionCycle`, from its
 * outer loop) runs out along it and back: the wire half-edges on that
 * cycle come in runs, each between the loop edge arriving at a corner and
 * the one leaving it, and each run is a tree hanging off that corner
 * (every half-edge's twin is on the same run). `extrudeFace` and the in-place translation move a face's
 * outline; before they carried these runs, the extrusion left them naming
 * the deleted face (validator rule 23, face liveness) and the translation
 * left them slanting off the moved face.
 */
import type { Face, HalfEdge, HalfEdgeMesh, Vertex } from './HalfEdgeMesh';
import { traceRegionCycle } from './FaceRegion';
import { isDetachedWire } from './VertexRing';
import { collectVertexFans } from './RadialRingCore';

/**
 * One tree of wires hanging off corner `at` of the face's outline, as the
 * threaded loop runs through it.
 * @internal
 */
export interface FaceWireRun {
    at: Vertex;
    run: HalfEdge[];
}

/**
 * What {@link collectFaceWires} found.
 * @internal
 */
export type FaceWireScan =
    | { kind: 'none' }
    | { kind: 'unsupported'; reason: string }
    | { kind: 'wires'; runs: FaceWireRun[]; vertices: Set<Vertex> };

/**
 * The wires on `face` attached to its outline, with the vertices they
 * reach (not the corners they hang from). `unsupported` when a run is not
 * a tree hanging off one corner, or reaches another vertex of one of the
 * face's loops: a wire from one corner to another, or to a hole, is not
 * something that moves rigidly with the face; nor is a wire to a
 * vertex that edges off the run also leave.
 * @internal
 */
export function collectFaceWires(mesh: HalfEdgeMesh, face: Face): FaceWireScan {
    if (!face.outerLoop) return { kind: 'none' };
    const threaded = traceRegionCycle(mesh, face.outerLoop, face);
    if (!threaded) return { kind: 'unsupported', reason: /* internal */ 'the face\'s region does not close' };
    const simple = new Set(threaded.filter((h) => !isDetachedWire(h)));
    if (threaded.length === simple.size) return { kind: 'none' };
    const loopVertices = new Set<Vertex>(mesh.getFaceVertices(face, 'outer'));
    for (let k = 0; k < face.innerLoops.length; k++) {
        for (const v of mesh.getFaceVertices(face, k)) loopVertices.add(v);
    }

    // Start the walk on a simple edge so every run is contiguous.
    const start = threaded.findIndex((h) => simple.has(h));
    if (start < 0) return { kind: 'unsupported', reason: /* internal */ 'the outer loop has no boundary edge' };
    const ordered = [...threaded.slice(start), ...threaded.slice(0, start)];
    const runs: FaceWireRun[] = [];
    const vertices = new Set<Vertex>();
    let i = 0;
    while (i < ordered.length) {
        if (simple.has(ordered[i])) { i++; continue; }
        const at = ordered[i - 1].vertex;
        const run: HalfEdge[] = [];
        while (i < ordered.length && !simple.has(ordered[i])) run.push(ordered[i++]);
        const onRun = new Set(run);
        if (run[run.length - 1].vertex !== at) {
            return { kind: 'unsupported', reason: /* internal */ 'a wire does not come back to the corner it leaves' };
        }
        for (const h of run) {
            if (!h.twin || !onRun.has(h.twin)) {
                return { kind: 'unsupported', reason: /* internal */ 'a wire is not a tree hanging off one corner' };
            }
            if (h.vertex !== at) {
                if (loopVertices.has(h.vertex)) {
                    return { kind: 'unsupported', reason: /* internal */ 'a wire reaches another vertex of the face\'s loops' };
                }
                // A wire's far end that other edges leave too (a corner of
                // another part's face the wire was drawn to) does not move
                // rigidly with this face: moving it would drag that face's
                // corner off its curves (fuzz hunt bucket 813890a046, a line
                // across a box's bottom to a developable strip's corner).
                if (!vertices.has(h.vertex)
                    && collectVertexFans(h.vertex, mesh.loopWalkBound(), 'collectFaceWires').flat().some((x) => !onRun.has(x))) {
                    return { kind: 'unsupported', reason: /* internal */ 'a wire reaches a vertex other edges leave' };
                }
                vertices.add(h.vertex);
            }
        }
        runs.push({ at, run });
    }
    return runs.length > 0 ? { kind: 'wires', runs, vertices } : { kind: 'none' };
}
