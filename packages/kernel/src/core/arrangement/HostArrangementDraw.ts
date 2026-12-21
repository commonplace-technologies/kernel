/**
 * ADR-080 — a line drawn on a curved wall, routed through an arrangement in
 * the wall's own (u, v) (plan 080,
 * decision "Curved arrangement", 2026-10-24).
 *
 * A rail-pair wall is the image of its parameter square,
 * `S(u, v) = (1 − v)·A(u) + v·B(1 − u)`, and that map is one to one on the
 * wall, so the cut can be decided in (u, v): a `uv-line` trim and a ruling
 * are both straight there. The wires already drawn on the wall that the
 * segment joins, and the segment, go into an {@link Arrangement2D}; a cell
 * the segment closes is the window pane, an inner loop of the wall, wound
 * with it. The planar routes decline these draws (`bothOnFaceOffPlane`,
 * decline census C10); before this route they took the legacy cutter's face
 * detection, on the straight 3D chords.
 *
 * Slice C1 (this file): segments between points inside one wall, joined to
 * nothing but wires on it, crossing nothing, not straddling a closed band's
 * seam; a closed cell must hold nothing. Everything else declines (`null`,
 * the mesh untouched) to the routes after this one. The Line tool's
 * `applySurfaceTrim` then makes the trims and the `host-patch` pane, as
 * before.
 *
 * @internal
 */
import type { Vector3 } from '../math/linear';
import type { Face, HalfEdge, HalfEdgeMesh, Vertex } from '../half-edge/HalfEdgeMesh';
import { hasRails, makeQuadRuledSurface } from '../half-edge/FaceSurface';
import { railHostOf } from '../half-edge/RailHostView';
import { inscribedLoopRunsWithHost } from '../half-edge/InscribedLoopOrientation';
import { threadVertexFromRing } from '../half-edge/VertexRing';
import { claimHalfEdges } from '../half-edge/LinkSplice';
import { newFace } from '../half-edge/KernelJournal';
import { Arrangement2D, cellContains, type Cell } from './Arrangement2D';
import { faceMayContainPoint } from '../half-edge/FacePrefilter';
import type { Pt } from './predicates';
import { TOLERANCES } from '../math/KernelTolerances';
import { newEntityId } from '../half-edge/EntityId';

/** The most wires a draw on a wall is joined to before this route declines. */
const MAX_WIRES = 256;

/**
 * The draw from `v1` to `v2` on the curved wall both ends lie inside, or
 * `null`. Returns the drawn half-edge, `v1 → v2`.
 *
 * @internal
 */
export function tryHostArrangementDraw(mesh: HalfEdgeMesh, v1: Vertex, v2: Vertex): HalfEdge[] | null {
    if (v1 === v2 || mesh.findHalfEdge(v1, v2)) return null;
    if (!onlyWires(v1) || !onlyWires(v2)) return null;
    const host = hostOf(mesh, v1.position, v2.position);
    if (!host) return null;
    const view = railHostOf(host);
    if (!view) return null;

    // The wires the segment joins, all lying in the wall.
    const wires = wiresFrom([v1, v2]);
    if (!wires) return null;
    const vertices = new Set<Vertex>([v1, v2]);
    for (const h of wires) {
        vertices.add(h.vertex);
        vertices.add(h.twin!.vertex);
    }
    const uv = new Map<Vertex, Pt>();
    for (const v of vertices) {
        if (v !== v1 && v !== v2 && !mesh.pointInFaceTrimmed(v.position, host)) return null;
        const p = mesh.projectPointToRuledUV(v.position, view);
        if (!p) return null;
        uv.set(v, { x: p.u, y: p.v });
    }
    // A closed band's seam (slice C4): every point within half a turn.
    const us = [...uv.values()].map((p) => p.x);
    if (Math.max(...us) - Math.min(...us) > 0.5) return null;

    const arr = new Arrangement2D();
    for (const h of wires) arr.insertSegment(uv.get(h.twin!.vertex)!, uv.get(h.vertex)!);
    arr.insertSegment(uv.get(v1)!, uv.get(v2)!);
    // A crossing or a touch splits a fragment: not this slice.
    if (arr.failure !== null || arr.fragmentCount !== wires.length + 1) return null;

    const vidOf = new Map<number, Vertex>();
    for (const f of arr.allFragments()) {
        for (const vid of [f.a, f.b]) {
            const at = arr.vertexPosition(vid);
            const v = at ? [...uv].find(([, p]) => p.x === at.x && p.y === at.y)?.[0] : undefined;
            if (!v) return null;
            vidOf.set(vid, v);
        }
    }
    const { cycles, cells } = arr.structure();
    const newFrag = arr.allFragments().find((f) => {
        const a = vidOf.get(f.a);
        const b = vidOf.get(f.b);
        return (a === v1 && b === v2) || (a === v2 && b === v1);
    });
    if (!newFrag) return null;
    const closed = cells.filter((rec) => cycles[rec.outerCycle].some((d) => d.frag === newFrag.id));
    if (closed.length > 1) return null;
    const rec = closed[0];
    if (rec && rec.holeCycles.length > 0) return null;
    // Nothing else of the wall inside the closed cell: its holes, or any
    // vertex the wall's region holds.
    if (rec && holdsAnything(mesh, host, view, rec.cell, vertices)) return null;

    const drawn = mesh.makeFaceEdge(v1, v2, true);
    if (!rec) return [drawn];

    // The cell's outer cycle runs counter-clockwise in (u, v): the way a
    // pane on a rail host winds (`WindowPaneHostPatch`).
    const loop: HalfEdge[] = [];
    for (const d of cycles[rec.outerCycle]) {
        const h = mesh.findHalfEdge(vidOf.get(d.from)!, vidOf.get(d.to)!);
        if (!h || h.face || h.twin!.face) throw new Error('tryHostArrangementDraw: the cell lost a half-edge');
        loop.push(h);
    }
    if (inscribedLoopRunsWithHost(mesh, host, loop) === false) {
        loop.reverse();
        for (let i = 0; i < loop.length; i++) loop[i] = loop[i].twin!;
    }
    const pane: Face = newFace({
        id: newEntityId(),
        outerLoop: loop[0],
        innerLoops: [],
        surface: loop.length === 4 && mesh.canBeRuledQuad(loop) ? makeQuadRuledSurface(loop) : { kind: 'planar' },
    });
    mesh.faces.set(pane.id, pane);
    claimHalfEdges(loop, pane);
    const bound = mesh.loopWalkBound();
    for (const h of loop) threadVertexFromRing(h.vertex, bound, 'tryHostArrangementDraw');
    mesh.indexFace(pane);
    mesh.punchHole(host, loop[0].twin!);
    return [drawn];
}

/** Every half-edge at `v` is a wire (no face either side), or `v` has none. */
function onlyWires(v: Vertex): boolean {
    const start = v.halfEdge;
    if (!start) return true;
    let h: HalfEdge | null = start;
    for (let i = 0; i < MAX_WIRES && h; i++) {
        if (h.face || h.twin!.face) return false;
        h = h.rotationNext;
        if (h === start) return true;
    }
    return false;
}

/** The one rail-pair or `trimmed-rail` face both points lie inside. */
function hostOf(mesh: HalfEdgeMesh, a: Vector3, b: Vector3): Face | null {
    let found: Face | null = null;
    for (const f of mesh.faces.values()) {
        if (!hasRails(f.surface) && f.surface.kind !== 'trimmed-rail') continue;
        // A flat rail face (a box's side) is the planar routes' to take.
        if (mesh.isFaceOuterLoopPlanar(f, TOLERANCES.facePlanarity)) continue;
        if (!mesh.pointInFaceTrimmed(a, f) || !mesh.pointInFaceTrimmed(b, f)) continue;
        if (found) return null;
        found = f;
    }
    return found;
}

/** The wires joined to `from`, one half of each, or `null` when one is curved or there are too many. */
function wiresFrom(from: readonly Vertex[]): HalfEdge[] | null {
    const out: HalfEdge[] = [];
    const seenEdge = new Set<HalfEdge>();
    const seen = new Set<Vertex>(from);
    const queue = [...from];
    while (queue.length > 0) {
        const v = queue.pop()!;
        const start = v.halfEdge;
        if (!start) continue;
        let h: HalfEdge | null = start;
        for (let i = 0; i <= MAX_WIRES; i++) {
            if (!h) return null;
            if (!seenEdge.has(h) && !seenEdge.has(h.twin!)) {
                if (h.face || h.twin!.face) return null;
                if (h.curve.type !== 'line' && h.curve.type !== 'surface-trim') return null;
                seenEdge.add(h);
                out.push(h);
                if (out.length > MAX_WIRES) return null;
                if (!seen.has(h.vertex)) {
                    seen.add(h.vertex);
                    queue.push(h.vertex);
                }
            }
            h = h.rotationNext;
            if (h === start) break;
        }
    }
    return out;
}

/** Whether the wall holds a hole or a vertex (other than `own`) inside `cell`. */
function holdsAnything(mesh: HalfEdgeMesh, host: Face, view: Face, cell: Cell, own: ReadonlySet<Vertex>): boolean {
    const inside = (v: Vertex): boolean => {
        const p = mesh.projectPointToRuledUV(v.position, view);
        return p !== null && cellContains(cell, { x: p.u, y: p.v });
    };
    for (const start of host.innerLoops) {
        let h = start;
        for (let i = 0; i < mesh.loopWalkBound(); i++) {
            if (inside(h.vertex)) return true;
            h = h.next!;
            if (h === start) break;
        }
    }
    for (const v of mesh.vertices.values()) {
        if (own.has(v) || !faceMayContainPoint(v.position, host) || !mesh.pointInFaceTrimmed(v.position, host)) continue;
        if (inside(v)) return true;
    }
    return false;
}
