/**
 * ADR-109 phase 4 — the region of a face, read off the stored vertex ring.
 *
 * Once slits are detached (ADR-109 D5, Path Y retired), a face's loops are
 * its boundary and nothing else: a wire drawn on a face from one of its
 * corners (a slit), or joining its outline to an island (a bridge), has no
 * face on either side and is in no `.next` chain. It is in both vertex
 * rings, and its place in the ring at a vertex of the face's loop says
 * which face it lies in: the sector between two consecutive threaded
 * half-edges of the ring belongs to one face, and a wire that sits there
 * lies in that face.
 *
 * This module answers the questions the threaded slit used to answer by
 * being in the loop:
 *
 * - **Does wire `w` lie in face `F` at its origin?** ({@link wireInFaceAt})
 *   — its ring sector is `F`'s, and, at a corner where every sector is a
 *   face (a corner of a solid), it also lies in `F`'s plane and strictly
 *   inside `F`'s wedge there. The second test is what keeps a line through
 *   a solid between two of its corners (ADR-108 K9 row 1) out of every
 *   face's region: the sort must put it in SOME sector of the closed fan.
 * - **The traced region cycle** from a half-edge of `F`
 *   ({@link traceRegionCycle}): the classic face traversal of the
 *   embedding, `h → (first half-edge after h.twin in the ring that is F's
 *   or a wire lying in F)`. Traced from `F.outerLoop` it is what the
 *   threaded outer loop used to be: the outline, every slit hanging off
 *   it out and back, and every island a bridge reaches.
 * - **The face's effective hole count** ({@link effectiveHoleCount}), for
 *   the Euler–Poincaré accounting (decision, 2026-10-04):
 *   a bridge is a wire and its island stays an inner loop, but `H` skips
 *   an inner loop a wire joins to the outline, so `V − E + F − H` keeps
 *   the value it had while the bridge threaded the island into the
 *   outline.
 * - **Rebuilding a face from its region** ({@link rebuildFaceRegion}):
 *   after an operation changed which edges separate the region (a chord
 *   drawn across the face, a merge that left an edge with the face on both
 *   sides), the face's loops are re-derived from the ring, and the face is
 *   split into the sub-faces its region now has.
 *
 * @module
 */
import { newEntityId } from './EntityId';
import { Vector3 } from 'three';
import type { Face, HalfEdge, HalfEdgeMesh, Vertex } from './HalfEdgeMesh';
import {
    collectVertexRing,
    isDetachedWire,
    threadVertexFromRing,
    threadedSuccessor,
} from './VertexRing';
import { densifiedLoop, signedLoopArea, vectorArea2, wrapsBand } from './FaceRegionLoop';
import { sampleHalfEdgeUniform } from './EdgeTessellation';
import { wireInWedge } from './WedgeSide';
import { wireEndsOnOtherSheet } from './SharedLineEnd';
import { hasRails, makeQuadRuledSurface } from './FaceSurface';
import { planarityBand, scaleFor } from '../math/ScaleRelativeTolerance';
import { getPlanarityRel } from './useExactTopology';
import { TOLERANCES } from '../math/KernelTolerances';
import { pointInLoop2D, type Point2D } from './PointInLoop2D';
import { developedArcImplOrNull } from './DevelopedArcCore';
import { gridPatchImplOrNull } from './TrimmedPatchCore';
import { railHostOf } from './RailHostView';
import { collectVertexFans, facesAroundEdge } from './RadialRingCore';
import { distanceToRailSurface } from './RailSurfaceDistance';
import { SLIVER_AREA_REL } from '../math/tolerances/halfEdge';
import { newFace } from './KernelJournal';
import { markCarried } from './CreationTags';
import { editLane } from './EditLane';
import { outgoingEdgeDirection } from './FanGeometry';
import { invalidateFaceSimpleCache } from './MeshFaceSimple';
import { tracedInRegion, tracedNormal, tracedRing, withRegionTraceMemo, type RingView } from './RegionTraceMemo';
export { cornersOffPlane, outlineFlatness } from './FaceFlatness';

// ---------------------------------------------------------------------------
// Geometry helpers
// ---------------------------------------------------------------------------

/**
 * The unit normal of a flat face (its outer loop as drawn), or `null` for
 * a face that is not flat or has no area. Flat: `planar`, or a `ruled`
 * face whose outer loop lies in one plane (ADR-003 quads).
 * @internal
 */
export function flatFaceNormal(mesh: HalfEdgeMesh, face: Face): Vector3 | null {
    const kind = face.surface.kind;
    if (kind !== 'planar' && kind !== 'ruled') return null;
    if (!mesh.isFaceOuterLoopPlanar(face, TOLERANCES.facePlanarity)) return null;
    const pts = densifiedLoop(mesh, mesh.getFaceHalfEdges(face));
    const n = vectorArea2(pts);
    const len = n.length();
    if (!(len > 0) || !Number.isFinite(len)) return null;
    return n.divideScalar(len);
}

/**
 * Whether `face`'s outer loop runs along one of its edges both ways: a
 * closed band (a cylinder's wall) and its seam. Its loop visits each
 * seam end twice, so a copy of it made vertex by vertex (`extrudeFace`)
 * gives each closed rim's copy two vertices at one point (ABC 00067046).
 * @internal
 */
export function isClosedBandLoop(mesh: HalfEdgeMesh, face: Face): boolean {
    const loop = mesh.getFaceHalfEdges(face, 'outer');
    const inLoop = new Set(loop);
    return loop.some((h) => !!h.twin && h.twin !== h && inLoop.has(h.twin));
}

// ---------------------------------------------------------------------------
// Which face a wire lies in
// ---------------------------------------------------------------------------

/**
 * Whether the detached wire `w` (outgoing at its origin `u = w.twin.vertex`)
 * lies in face `face` at `u`.
 *
 * - `u` has no threaded edge (a tip, wires only): `true`, unless `w` is
 *   straight and leaves a flat face's plane; another sheet's outline only:
 *   `SharedLineEnd.ts`.
 * - Otherwise the sector `w` sits in must be `face`'s: the first threaded
 *   half-edge after `w` in the ring leaves along `face`'s loop.
 * - At a CLOSED fan (every sector a face — a corner of a solid, or a
 *   vertex inside a flat sheet divided into faces), `w` must also lie in
 *   `face`'s plane, strictly inside its wedge at `u`. The vertex sort
 *   places a wire through the solid (ADR-108 K9 row 1) in SOME sector of
 *   a closed fan; this keeps it out of that face's region. A face that is
 *   not flat is judged by its sector alone (no wire runs through a solid
 *   at a curved or folded face: the sanitizer refuses it there).
 * @internal
 */
export function wireInFaceAt(mesh: HalfEdgeMesh, w: HalfEdge, face: Face): boolean {
    const t = w.twin;
    if (!t) return false;
    const u = t.vertex;
    const view = tracedRing(u, () => collectVertexRing(u, mesh.loopWalkBound(), 'wireInFaceAt', w));
    const threaded = view.threaded;
    const inPlane = (f: Face): boolean => wireInFacePlane(mesh, w, f);
    if (!threaded.some((e) => e.face === face || e.twin?.face === face)) return threaded.length === 0 ? inPlane(face) : wireEndsOnOtherSheet(mesh, w, face, threaded, inPlane);
    const s = threadedSuccessor(w);
    if (!s || s === w || s.face !== face) return false;
    // An open fan: the sort placed the wire in the gap or in the face it
    // lies in (the flat-fan and open-corner sorts), so the sector decides.
    if (threaded.some((e) => e.face === null)) return true;
    return wireLiesInWedge(mesh, w, s, view, face);
}

/**
 * At a wire tip or junction: a straight wire leaving a flat face's plane is
 * no part of it (a line up from a slit's tip); else the component decides.
 */
function wireInFacePlane(mesh: HalfEdgeMesh, w: HalfEdge, face: Face): boolean {
    if (w.curve.type !== 'line') return true;
    const n = tracedNormal(face, () => flatFaceNormal(mesh, face));
    if (!n) return true;
    const u = w.twin!.vertex.position;
    const chord = new Vector3().subVectors(w.vertex.position, u);
    return Math.abs(chord.dot(n)) <= planarityBand(scaleFor([u, w.vertex.position]), getPlanarityRel());
}

/**
 * At a closed fan: does `w` lie in `face`'s plane, strictly inside the
 * wedge from `s` (the face's loop leaving `u`) counter-clockwise to the
 * half-edge whose twin arrives at `u` along the face's loop?
 */
function wireLiesInWedge(mesh: HalfEdgeMesh, w: HalfEdge, s: HalfEdge, ring: RingView, face: Face): boolean {
    const n = tracedNormal(face, () => flatFaceNormal(mesh, face));
    const u = s.twin!.vertex;
    // The threaded half-edge before `w` in the ring: its twin arrives at
    // `u` along `face`'s loop (the sector is between it and `s`).
    const p = ring.threadedBefore(w);
    if (!p) return true;
    const tw = outgoingEdgeDirection(mesh, u, w).normalize();
    if (!n) {
        // A face that is not flat. On a curved one, a curve drawn on it
        // (a trim) lies in it, and a straight wire lies in it only if its
        // midpoint is on the surface (a ruling); a chord across a window
        // in the wall, through space, is not (ADR-108 §8, re-tested after
        // ADR-109). A surface that cannot be read keeps the old answer.
        if (w.curve.type !== 'line' || !editLane().isCurvedFaceForFanSort(face)) return true;
        // A corner between two straight sides (a twisted quad, a flat face
        // folded mid-edit) keeps the old answer too.
        if (s.curve.type === 'line' && p.curve.type === 'line') return true;
        const mid = u.position.clone().add(w.vertex.position).multiplyScalar(0.5);
        const off = distanceToRailSurface(mesh, face, mid);
        if (off === null) return true;
        return off <= planarityBand(scaleFor([u.position, w.vertex.position]), getPlanarityRel());
    }
    const chord = new Vector3().subVectors(w.vertex.position, u.position);
    const band = planarityBand(
        scaleFor([u.position, w.vertex.position, s.vertex.position, p.vertex.position]),
        getPlanarityRel(),
    );
    if (Math.abs(chord.dot(n)) > band) return false;
    if (Math.abs(tw.dot(n)) * chord.length() > band) return false;
    const a = outgoingEdgeDirection(mesh, u, s).normalize();
    const b = outgoingEdgeDirection(mesh, u, p).normalize();
    return wireInWedge(w, s, p, a, b, tw, n);
}

/**
 * Whether `x` (outgoing at the vertex a region trace just reached) continues
 * `face`'s region: a half-edge of the face, or a wire in it at both ends.
 */
function inRegion(mesh: HalfEdgeMesh, x: HalfEdge, face: Face): boolean {
    if (x.face === face) return true;
    return tracedInRegion(x, face, () => isDetachedWire(x) && wireInFaceAt(mesh, x, face) && wireInFaceAt(mesh, x.twin!, face));
}

/**
 * The step of a region trace of `face`: from the half-edge `h` arriving at
 * a vertex, the first half-edge after `h.twin` in that vertex's ring that
 * is `face`'s or a wire lying in it. `null` when there is none (a ring
 * that does not close is reported by `collectVertexRing` elsewhere; here
 * the walk stops after a full turn).
 * @internal
 */
export function stepRegion(mesh: HalfEdgeMesh, h: HalfEdge, face: Face): HalfEdge | null {
    const t = h.twin;
    if (!t) return null;
    let x: HalfEdge | null = t.rotationNext ?? null;
    let k = 0;
    const bound = mesh.loopWalkBound();
    while (x && k++ <= bound) {
        if (inRegion(mesh, x, face)) return x;
        if (x === t) return null;
        x = x.rotationNext ?? null;
    }
    return null;
}

/**
 * The traced region cycle of `face` through `start` (a half-edge of the
 * face, or a wire lying in it), in order. `null` when the walk does not
 * close within the mesh's loop bound.
 * @internal
 */
export function traceRegionCycle(mesh: HalfEdgeMesh, start: HalfEdge, face: Face): HalfEdge[] | null {
    return withRegionTraceMemo(() => {
        const out: HalfEdge[] = [];
        const bound = mesh.loopWalkBound();
        let h: HalfEdge | null = start;
        do {
            if (!h) return null;
            out.push(h);
            h = stepRegion(mesh, h, face);
            if (out.length > bound) return null;
        } while (h !== start);
        return out;
    });
}

/**
 * Whether any detached wire touches a vertex of `face`'s loops. The fast
 * path of {@link effectiveHoleCount} and {@link faceRegionWires}.
 */
function faceTouchesDetachedWire(mesh: HalfEdgeMesh, face: Face): boolean {
    for (const root of [face.outerLoop, ...face.innerLoops]) {
        let h: HalfEdge | null = root;
        let steps = 0;
        const bound = mesh.loopWalkBound();
        while (h && steps++ <= bound) {
            // The ring entries between `h.twin` and `h.next` are the
            // detached wires in this sector of the face.
            const t = h.twin;
            if (t) {
                const r = t.rotationNext;
                if (r && r !== h.next && isDetachedWire(r)) return true;
            }
            h = h.next;
            if (h === root) break;
        }
    }
    return false;
}

/**
 * The wires lying in `face` and reaching its loops, both halves of each:
 * the slits and bridges of its region. Empty for a face with none.
 * @internal
 */
export function faceRegionWires(mesh: HalfEdgeMesh, face: Face): Set<HalfEdge> {
    const out = new Set<HalfEdge>();
    if (!faceTouchesDetachedWire(mesh, face)) return out;
    const visited = new Set<HalfEdge>();
    for (const root of [face.outerLoop, ...face.innerLoops]) {
        if (!root || visited.has(root)) continue;
        const cycle = traceRegionCycle(mesh, root, face);
        if (!cycle) continue;
        for (const h of cycle) {
            visited.add(h);
            if (isDetachedWire(h)) {
                out.add(h);
                if (h.twin) out.add(h.twin);
            }
        }
    }
    return out;
}

/**
 * Whether a face lies on either side of some edge at `v` (an unreadable
 * ring counts as none).
 *
 * @internal
 */
export function vertexTouchesFace(mesh: HalfEdgeMesh, v: Vertex): boolean {
    let ring: HalfEdge[] = [];
    try { if (v.halfEdge) ring = collectVertexRing(v, mesh.loopWalkBound(), 'vertexTouchesFace'); } catch { ring = []; }
    return ring.some((h) => h.face !== null || (h.twin?.face ?? null) !== null);
}

/**
 * The face whose region holds the detached wire `w` (a slit or a bridge
 * of it, reached through a chain of wires), or `null` for a wire that
 * lies in no face (a free polyline, a line through a solid). The faces
 * tried are those threaded at the vertices of `w`'s chain of wires; the
 * answer is {@link faceRegionWires}'.
 * @internal
 */
export function faceHoldingWire(mesh: HalfEdgeMesh, w: HalfEdge): Face | null {
    if (!isDetachedWire(w)) return null;
    const bound = mesh.loopWalkBound();
    const seen = new Set<Vertex>();
    const queue: Vertex[] = [];
    const visit = (v: Vertex) => { if (!seen.has(v)) { seen.add(v); queue.push(v); } };
    if (w.twin) visit(w.twin.vertex);
    visit(w.vertex);
    const candidates = new Set<Face>();
    while (queue.length > 0 && seen.size <= bound) {
        const v = queue.pop()!;
        for (const h of collectVertexRing(v, bound, 'faceHoldingWire')) {
            if (isDetachedWire(h)) visit(h.vertex);
            else {
                if (h.face) candidates.add(h.face);
                if (h.twin?.face) candidates.add(h.twin.face);
            }
        }
    }
    for (const f of candidates) {
        if (faceRegionWires(mesh, f).has(w)) return f;
    }
    return null;
}

// ---------------------------------------------------------------------------
// The Euler–Poincaré hole count (decision, 2026-10-04)
// ---------------------------------------------------------------------------

/**
 * The number of holes of `face` for the Euler–Poincaré count.
 *
 * Ruling (2026-10-04): a bridge (a wire joining a face's
 * outline to an island inside it) is a detached wire and the island stays
 * an inner loop, but `H` skips an inner loop that a wire joins to the
 * outline, so `V − E + F − H` keeps the value it had while the bridge
 * threaded the island into the outline. In general, with `k` inner loops
 * and the wires lying in the face added to the graph of its loops,
 *
 *   `H = k + E_w − V_w + 2·(c(loops + wires) − c(loops))`
 *
 * where `E_w` is the number of those wires, `V_w` the vertices they reach
 * that are on none of the face's loops, and `c` counts connected
 * components. A slit tree hanging off a loop adds as many edges as
 * vertices and joins nothing: `H = k`. A bridge joins two components: one
 * fewer. A face with no wire in it: `k`, exactly.
 * @internal
 */
export function effectiveHoleCount(mesh: HalfEdgeMesh, face: Face): number {
    const k = face.innerLoops.length;
    const wires = faceRegionWires(mesh, face);
    if (wires.size === 0) return k;

    const parent = new Map<Vertex, Vertex>();
    const find = (v: Vertex): Vertex => {
        let r = v;
        while (parent.get(r) !== r) {
            const p = parent.get(r);
            if (!p) { parent.set(r, r); return r; }
            r = p;
        }
        // Path compression.
        let c = v;
        while (parent.get(c) !== r) {
            const n = parent.get(c)!;
            parent.set(c, r);
            c = n;
        }
        return r;
    };
    let components = 0;
    const add = (v: Vertex) => {
        if (!parent.has(v)) { parent.set(v, v); components++; }
    };
    const union = (a: Vertex, b: Vertex) => {
        add(a); add(b);
        const ra = find(a), rb = find(b);
        if (ra !== rb) { parent.set(ra, rb); components--; }
    };

    // The loops' own graph.
    const loopVertices = new Set<Vertex>();
    const bound = mesh.loopWalkBound();
    for (const root of [face.outerLoop, ...face.innerLoops]) {
        let h: HalfEdge | null = root;
        let steps = 0;
        while (h && steps++ <= bound) {
            loopVertices.add(h.vertex);
            if (h.twin) union(h.twin.vertex, h.vertex);
            else add(h.vertex);
            h = h.next;
            if (h === root) break;
        }
    }
    const cLoops = components;

    // Add the wires.
    let edges = 0;
    const wireVertices = new Set<Vertex>();
    for (const h of wires) {
        if (!h.twin) continue;
        const a = h.twin.vertex, b = h.vertex;
        if (!loopVertices.has(a)) wireVertices.add(a);
        if (!loopVertices.has(b)) wireVertices.add(b);
        // Each wire once.
        if (wires.has(h.twin) && h.id > h.twin.id) continue;
        edges++;
        union(a, b);
    }
    return k + edges - wireVertices.size + 2 * (components - cLoops);
}

/**
 * The mesh's `H` for the Euler–Poincaré count: {@link effectiveHoleCount}
 * summed over its faces. With no detached wire in the mesh it is the plain
 * count of inner loops.
 * @internal
 */
export function meshEffectiveHoleCount(mesh: HalfEdgeMesh): number {
    let any = false;
    for (const h of mesh.halfEdges.values()) {
        if (h.face === null && h.next === null && isDetachedWire(h)) { any = true; break; }
    }
    let H = 0;
    for (const face of mesh.faces.values()) {
        H += any ? effectiveHoleCount(mesh, face) : face.innerLoops?.length ?? 0;
    }
    return H;
}

// ---------------------------------------------------------------------------
// Faces a vertex reached through wires lies in
// ---------------------------------------------------------------------------

/**
 * The faces around `v`: the faces of the half-edges in its ring, then, when
 * its ring has detached wires, the faces those wires (and the wires they
 * lead to through vertices with no threaded edge) lie in where they meet a
 * face's loop. In ring order, each face once.
 * @internal
 */
export function facesAroundVertexRegion(mesh: HalfEdgeMesh, v: Vertex, site: string): Face[] {
    const out: Face[] = [];
    const bound = mesh.loopWalkBound();
    // Every fan at `v`, and every face on each of its edges (ADR-110
    // phase 2).
    const ring = collectVertexFans(v, bound, site).flat();
    let hasWire = false;
    for (const h of ring) {
        for (const f of facesAroundEdge(h)) if (!out.includes(f)) out.push(f);
        if (isDetachedWire(h)) hasWire = true;
    }
    if (!hasWire) return out;
    // Breadth-first over detached wires from `v`.
    const seenV = new Set<Vertex>([v]);
    const queue: HalfEdge[] = ring.filter(isDetachedWire);
    // The faces the wires at `v` itself lie in (a vertex on a loop).
    for (const w of queue) {
        const s = threadedSuccessor(w);
        if (s && s !== w && s.face && !out.includes(s.face) && wireInFaceAt(mesh, w, s.face)) out.push(s.face);
    }
    let steps = 0;
    while (queue.length > 0 && steps++ <= bound) {
        const w = queue.shift()!;
        const far = w.vertex;
        const back = w.twin;
        if (!back) continue;
        const farRing = collectVertexRing(far, bound, site);
        const threaded = farRing.filter((e) => !isDetachedWire(e));
        if (threaded.length > 0) {
            const s = threadedSuccessor(back);
            if (s && s !== back && s.face && !out.includes(s.face) && wireInFaceAt(mesh, back, s.face)) {
                out.push(s.face);
            }
            continue;
        }
        if (seenV.has(far)) continue;
        seenV.add(far);
        for (const e of farRing) if (e !== back && isDetachedWire(e)) queue.push(e);
    }
    return out;
}

// ---------------------------------------------------------------------------
// Rebuilding a face from its region
// ---------------------------------------------------------------------------

/**
 * What {@link rebuildFaceRegion} did.
 * @internal
 */
export interface RegionRebuild {
    /** The faces the region now has; `faces[0]` is the face passed in. */
    faces: Face[];
    /** Whether the region was divided (more than one face). */
    split: boolean;
    /** Whether `chord` (when given) was in the face's region. */
    chordInRegion: boolean;
}

/**
 * Re-derive `face` from its region, read off the vertex rings.
 *
 * The region is the face's half-edges and the wires lying in it. Its
 * traced cycles ({@link traceRegionCycle}) are the boundary walks of the
 * parts the region now has. An edge whose two halves are on the same
 * traced cycle bounds nothing: it is a wire (detached; a slit or a bridge).
 * An edge whose halves are on different cycles bounds a part on each side:
 * it is a boundary edge. So
 *
 * - a wire drawn across the face (`chord`, already in the rings as a
 *   detached wire) that now has its halves on two cycles divides the face:
 *   it, and any wire that divides with it (the bar of a T drawn
 *   stem-first), become boundary edges, and the face is split;
 * - an edge with the face on both sides (left so by a merge) whose halves
 *   are on one cycle becomes a wire — on a flat face; on a curved face it
 *   is a closed band's seam and stays (`opts.wires` names edges that are
 *   wires whatever the face).
 *
 * The loops are then threaded from the rings and collected again. A loop
 * running counter-clockwise about the face (flat faces; the face's own
 * normal) is an outline, a clockwise one a hole; the holes on an outline's
 * traced cycle (bridged islands) go with it, the others to the outline
 * that contains them. One outline: the face, unsplit. Two: the face keeps
 * the part `chord`'s twin bounds (as `splitFace` always did), the other is
 * a new face (`ruled` for a rulable quad, else `planar`).
 *
 * Aborts, changing nothing, when a part the chord would bound has no area
 * (the chord laid along a wire): the chord stays a wire. O(region · degree).
 *
 * @internal
 */
export function rebuildFaceRegion(
    mesh: HalfEdgeMesh,
    face: Face,
    opts: { chord?: HalfEdge; wires?: ReadonlySet<HalfEdge> } = {},
): RegionRebuild {
    const chord = opts.chord ?? null;
    const bound = mesh.loopWalkBound();
    const normal = flatFaceNormal(mesh, face);
    const oldOuter = face.outerLoop;
    const oldInnerList = [...face.innerLoops];
    const oldInner = new Set(oldInnerList);
    const oldOuterPoints = normal ? [] : densifiedLoop(mesh, mesh.getFaceHalfEdges(face));
    const oldOutline = new Set(mesh.getFaceHalfEdges(face));
    // Every half-edge on the face's holes as it stands (a hole's ring may
    // already have been split where a chord meets it).
    const oldHoleEdges = new Set<HalfEdge>();
    for (const root of oldInnerList) {
        let h: HalfEdge | null = root;
        for (let k = 0; h && k <= bound; k++) {
            oldHoleEdges.add(h);
            h = h.next;
            if (h === root) break;
        }
    }

    // 1. The face's half-edges (by its loops) — the start points.
    const faceHalves: HalfEdge[] = [];
    {
        const seen = new Set<HalfEdge>();
        for (const root of [face.outerLoop, ...face.innerLoops]) {
            let h: HalfEdge | null = root;
            let steps = 0;
            while (h && !seen.has(h) && steps++ <= bound) {
                seen.add(h);
                if (h.face === face) faceHalves.push(h);
                h = h.next;
            }
        }
    }

    // 2. Trace the region's cycles from every face half-edge, and from the
    //    far half of every wire met on the way (a cycle of wires alone —
    //    the inside of a triangle drawn of wires off a slit — has no face
    //    half-edge to start from).
    const cycleOf = new Map<HalfEdge, number>();
    const cycles: HalfEdge[][] = [];
    const work: HalfEdge[] = [...faceHalves];
    if (chord) work.push(chord, chord.twin!);
    let chordInRegion = false;
    while (work.length > 0) {
        const s = work.pop()!;
        if (cycleOf.has(s)) continue;
        if (s.face !== face && !isDetachedWire(s)) continue;
        if (s.face !== face) {
            // A wire start: only when it lies in the face (it was met by a
            // trace, or it is the chord and one of its ends is in a sector
            // of the face).
            if (!(wireStartsInRegion(mesh, s, face) || isMetWire(s, cycleOf))) continue;
        }
        const cycle = traceRegionCycle(mesh, s, face);
        if (!cycle) {
            // A walk that does not close: nothing is changed.
            return { faces: [face], split: false, chordInRegion: false };
        }
        const idx = cycles.length;
        cycles.push(cycle);
        for (const h of cycle) {
            if (cycleOf.has(h)) continue;
            cycleOf.set(h, idx);
            if (h.face !== face && h.twin && !cycleOf.has(h.twin)) work.push(h.twin);
            if (h.face === face && h.twin && h.twin.face === face && !cycleOf.has(h.twin)) work.push(h.twin);
        }
    }
    if (chord && (cycleOf.has(chord) || cycleOf.has(chord.twin!))) chordInRegion = true;

    // 3. Classify the edges.
    const toWire: HalfEdge[] = [];       // face on both sides, one cycle
    const toBoundary: HalfEdge[] = [];   // a wire whose halves are on two cycles
    const rethread: HalfEdge[] = [];     // face on both sides, two cycles
    const visitedPair = new Set<HalfEdge>();
    for (const [h, c] of cycleOf) {
        const t = h.twin;
        if (!t || visitedPair.has(h)) continue;
        visitedPair.add(h);
        visitedPair.add(t);
        const ct = cycleOf.get(t);
        if (isDetachedWire(h)) {
            if (ct !== undefined && ct !== c) toBoundary.push(h);
        } else if (h.face === face && t.face === face) {
            // On a flat face an edge with the face on both sides and both
            // halves on one cycle bounds nothing: a wire. On a curved face
            // it is the seam of a closed band (a cylinder wall's pillar),
            // which stays — unless the caller names it a wire (an older
            // document's labeled slit, `opts.wires`).
            if (ct === c && (normal !== null || opts.wires?.has(h) || opts.wires?.has(t))) toWire.push(h);
            // On two cycles it bounds a part on each side: a line drawn
            // across an opening (ADR-108 K9 row 2), or — in an older
            // document — a slit Path Y had not promoted although it closed
            // a region. Its ends are threaded from the rings, so the loops
            // follow the cycles.
            else if (ct !== undefined && ct !== c) rethread.push(h);
        }
    }

    // 4. A part the chord would bound must have area.
    if (toBoundary.length > 0) {
        const touched = new Set<number>();
        for (const h of toBoundary) {
            touched.add(cycleOf.get(h)!);
            touched.add(cycleOf.get(h.twin!)!);
        }
        for (const c of touched) {
            // A cycle of a curved face holding both halves of its seam runs
            // round a closed band: its vector area is the difference of its
            // two ends' (none, for a band between two plane curves round a
            // cylinder), not its own. It has area: its rims are apart.
            if (!normal && wrapsBand(cycles[c], face)) continue;
            const pts = densifiedLoop(mesh, cycles[c]);
            const a = vectorArea2(pts);
            const area2 = normal ? Math.abs(a.dot(normal)) : a.length();
            // Scale-relative: twice the area against the cycle's own extent
            // squared (a chord laid along a wire bounds exactly nothing).
            const extent = scaleFor(pts);
            if (!(area2 > SLIVER_AREA_REL * extent * extent)) {
                return { faces: [face], split: false, chordInRegion };
            }
        }
    }

    const areaOf = normal ? signedLoopArea(mesh, face, normal) : null; // read before step 5 rethreads the loops
    // 5. Apply: wires off the loops, separators onto them, and thread the
    //    vertices whose detached set changed from their rings.
    //    Each end is threaded from the ring cycle the edge is on (a pinch
    //    vertex of a triangle soup has one cycle per fan).
    const touchedOutgoing: HalfEdge[] = [];
    for (const h of toWire) {
        const t = h.twin!;
        h.face = null; t.face = null;
        h.next = null; h.prev = null; t.next = null; t.prev = null;
        touchedOutgoing.push(h, t);
    }
    for (const h of toBoundary) {
        const t = h.twin!;
        h.face = face; t.face = face;
        touchedOutgoing.push(h, t);
    }
    for (const h of rethread) touchedOutgoing.push(h, h.twin!);
    const threaded = new Set<HalfEdge>();
    for (const o of touchedOutgoing) {
        if (threaded.has(o)) continue;
        const v = o.twin!.vertex;
        for (const m of collectVertexRing(v, bound, 'rebuildFaceRegion', o)) threaded.add(m);
        threadVertexFromRing(v, bound, 'rebuildFaceRegion', o);
    }

    // 6. The loops: `.next` cycles of the face's half-edges now.
    const boundaryHalves: HalfEdge[] = [];
    for (const h of cycleOf.keys()) if (h.face === face) boundaryHalves.push(h);
    const loopOf = new Map<HalfEdge, number>();
    const loops: HalfEdge[][] = [];
    for (const s of boundaryHalves) {
        if (loopOf.has(s)) continue;
        const loop: HalfEdge[] = [];
        let h: HalfEdge | null = s;
        let steps = 0;
        while (h && !loopOf.has(h) && steps++ <= bound) {
            loopOf.set(h, loops.length);
            loop.push(h);
            h = h.next;
        }
        if (h !== s) {
            // The threading does not close back here: give up quietly with
            // the face as it is (the validator reports the loop).
            for (const x of loop) loopOf.delete(x);
            continue;
        }
        loops.push(loop);
    }
    if (loops.length === 0) return { faces: [face], split: false, chordInRegion };
    // Nothing changed: every loop already rooted, one root per loop.
    if (toWire.length === 0 && toBoundary.length === 0) {
        const roots = [face.outerLoop, ...face.innerLoops];
        const rooted = new Set<number>();
        let same = roots.length === loops.length;
        for (const r of roots) {
            const li = r ? loopOf.get(r) : undefined;
            if (li === undefined || rooted.has(li)) { same = false; break; }
            rooted.add(li);
        }
        if (same) return { faces: [face], split: false, chordInRegion };
    }

    // 7. Outline or hole, and which traced cycle (group) each loop is on.
    const separators = new Set<HalfEdge>();
    for (const h of toBoundary) { separators.add(h); separators.add(h.twin!); }
    // ADR-026 4c-X — on a curved wall a hole cut by a chord (a circle
    // across a window's jamb, across another circle) leaves one loop that
    // is still a hole and one that is a new part's outline; which is which
    // is a cut loop's winding in the wall's `(u, v)` (read in the lazy
    // chunk; until it has loaded, the rule below stands, as before).
    const wall = normal ? null : orientationHost(mesh, face);
    const patchFace = !normal && face.surface.kind === 'trimmed-patch' ? face.surface : null;
    const info = loops.map((loop) => {
        const area = areaOf ? areaOf(loop) : 0;
        const hasOldInner = loop.some((h) => oldInner.has(h));
        const hasSeparator = loop.some((h) => separators.has(h));
        const curvedHole = wall && hasSeparator && loop.some((h) => oldHoleEdges.has(h))
            ? developedArcImplOrNull()?.railLoopRunsWithHostDense(mesh, wall, loop) ?? null
            : null;
        // On a trimmed patch, the same read in its grid's `(u, v)`.
        const patchArea = patchFace && hasSeparator && curvedHole === null && loop.some((h) => oldHoleEdges.has(h))
            ? gridPatchImplOrNull()?.loopArea(patchFace.patch, loop) ?? null
            : null;
        const outline = normal ? area > 0 : curvedHole !== null ? curvedHole
            : patchArea !== null ? (patchFace!.reversed ? -patchArea : patchArea) > 0 : !(hasOldInner && !hasSeparator);
        return { loop, area, outline, group: cycleOf.get(loop[0]) ?? -1 };
    });
    // A separator cuts one traced cycle into parts. When that cycle was an
    // outline (the parts' areas sum positive), every part is an outline: a
    // chord across a face splits it in two whatever one part's own winding
    // reads (a curved chord that bulges past a corner leaves a part that
    // crosses itself). Otherwise (a hole cut by a chord, a ring of wires
    // closed) each part's own sign decides.
    if (normal && separators.size > 0) {
        const parent = info.map((_, i) => i);
        const find = (i: number): number => (parent[i] === i ? i : (parent[i] = find(parent[i])));
        for (const h of separators) {
            const a = loopOf.get(h);
            const b = loopOf.get(h.twin!);
            if (a !== undefined && b !== undefined) parent[find(a)] = find(b);
        }
        const sum = new Map<number, number>();
        const cut = new Set<number>();
        for (let i = 0; i < info.length; i++) {
            if (!info[i].loop.some((h) => separators.has(h))) continue;
            const r = find(i);
            cut.add(r);
            sum.set(r, (sum.get(r) ?? 0) + info[i].area);
        }
        for (let i = 0; i < info.length; i++) {
            const r = find(i);
            if (cut.has(r) && (sum.get(r) ?? 0) > 0 && info[i].loop.some((h) => separators.has(h))) info[i].outline = true;
        }
    }
    // Per traced cycle: its outline (the largest), and its holes.
    const groups = new Map<number, { outline: number | null; holes: number[] }>();
    for (let i = 0; i < info.length; i++) {
        const g = groups.get(info[i].group) ?? { outline: null, holes: [] };
        groups.set(info[i].group, g);
        if (info[i].outline) {
            if (g.outline === null) g.outline = i;
            else {
                // Two outlines on one cycle: keep the larger, the other is
                // a hole. On a curved face (no plane, every area 0) the
                // larger by vector area (ABC 00064770: a chord across a slot in a dish
                // left the slot's rest an outline beside the dish's own).
                const size = (k: number): number => (normal ? Math.abs(info[k].area) : vectorArea2(densifiedLoop(mesh, info[k].loop)).length());
                const keep = size(i) > size(g.outline) ? i : g.outline;
                g.holes.push(keep === i ? g.outline : i);
                g.outline = keep;
            }
        } else g.holes.push(i);
    }
    const parts: { outline: number; holes: number[] }[] = [];
    const floating: number[] = [];
    for (const g of groups.values()) {
        if (g.outline !== null) parts.push({ outline: g.outline, holes: [...g.holes] });
        else floating.push(...g.holes);
    }
    if (parts.length === 0) {
        // No loop reads as an outline (orientation unreadable): the loop
        // holding the old root, or the largest, is the outline.
        let best = 0;
        for (let i = 0; i < info.length; i++) {
            if (oldOuter && info[i].loop.includes(oldOuter)) { best = i; break; }
            if (Math.abs(info[i].area) > Math.abs(info[best].area)) best = i;
        }
        parts.push({ outline: best, holes: floating.filter((i) => i !== best) });
        floating.length = 0;
    }
    // Holes no wire joins to an outline: the part whose outline contains them.
    const projNormal = normal ?? (() => {
        const a = oldOuterPoints.length >= 3 ? vectorArea2(oldOuterPoints) : new Vector3();
        return a.lengthSq() > 0 ? a.normalize() : null;
    })();
    for (const hi of floating) {
        // Not the part whose outline is this hole's own ring run the other
        // way (a ring of wires just closed: the face inside it and the hole
        // it leaves share every edge, and the hole's corners are on that
        // outline, so a point test cannot tell them apart).
        // An outline that shares only some edges with the hole (a chord
        // that divided an opening, then became a side of a new face drawn
        // over part of it) can hold it, and is tested like any other.
        const candidates = parts.filter((p) => {
            const outline = new Set(info[p.outline].loop);
            return !info[hi].loop.every((h) => h.twin !== null && outline.has(h.twin));
        });
        let host = candidates[0] ?? parts[0];
        // (On a curved wall the outline is read in the wall's `(u, v)`: a
        // projection along one normal cannot hold a band that goes round.)
        const dense = wall ? developedArcImplOrNull()?.railPointInLoopDense : undefined;
        // (On a trimmed patch, in its grid's `(u, v)`: ABC 00069950, a wall
        // turning through a right angle folds along any one normal.)
        const grid = face.surface.kind === 'trimmed-patch' ? face.surface.patch : null;
        const gridHolds = grid ? gridPatchImplOrNull()?.loopHolds : undefined;
        if (candidates.length > 1 && (projNormal || dense || gridHolds)) {
            for (const p of candidates) {
                // Where the hole meets this outline, its corners there are
                // on the boundary of more than one part: read the middle
                // of a side of the hole that is not a side of the outline.
                const outline = new Set(info[p.outline].loop);
                const corners = new Set(info[p.outline].loop.map((h) => h.vertex));
                const touches = info[hi].loop.some((h) => corners.has(h.vertex));
                const side = touches ? info[hi].loop.find((h) => h.twin !== null && !outline.has(h.twin)) : undefined;
                const sample = side ? sampleHalfEdgeUniform(side, 3, mesh)[1] : info[hi].loop[0].vertex.position;
                const inUV = wall && dense ? dense(mesh, wall, info[p.outline].loop, sample)
                    : grid && gridHolds ? gridHolds(grid, info[p.outline].loop, sample) : null;
                const inside = inUV ?? (projNormal ? pointInLoopProjected(mesh, info[p.outline].loop, sample, projNormal) : false);
                if (inside) { host = p; break; }
            }
        }
        host.holes.push(hi);
    }

    // 8. Which part keeps the face: the one `chord`'s twin bounds (as
    //    `splitFace` always did), else the one holding the old outer root,
    //    else the first.
    let keepIndex = 0;
    const partOfLoop = (loopIndex: number) => parts.findIndex((p) => p.outline === loopIndex || p.holes.includes(loopIndex));
    if (parts.length > 1) {
        const byChord = chord && loopOf.has(chord.twin!) ? partOfLoop(loopOf.get(chord.twin!)!) : -1;
        const byRoot = oldOuter && loopOf.has(oldOuter) ? partOfLoop(loopOf.get(oldOuter)!) : -1;
        keepIndex = byChord >= 0 ? byChord : byRoot >= 0 ? byRoot : 0;
        // A curved face keeps its id and surface on the part that is still
        // curved: a new part is `planar` (or a ruled quad), so a flat pane
        // cut out of a curved wall must be the new one, whichever side of
        // the chord it is on.
        if (normal === null && face.surface.kind !== 'planar') {
            const curvedParts = parts.map((p, i) => (outlineIsFlat(mesh, info[p.outline].loop) ? -1 : i)).filter((i) => i >= 0);
            if (curvedParts.length === 1) keepIndex = curvedParts[0];
        }
    }

    // 9. Assign.
    const result: Face[] = [];
    const rootIn = (loop: HalfEdge[], preferred: (HalfEdge | null | undefined)[]): HalfEdge => {
        for (const p of preferred) if (p && loop.includes(p)) return p;
        return loop[0];
    };
    const ordered = [parts[keepIndex], ...parts.filter((_, i) => i !== keepIndex)];
    for (let pi = 0; pi < ordered.length; pi++) {
        const part = ordered[pi];
        const outlineLoop = info[part.outline].loop;
        let target: Face;
        if (pi === 0) {
            target = face;
            target.outerLoop = rootIn(outlineLoop, [oldOuter, chord?.twin]);
        } else {
            target = newFace({
                id: newEntityId(),
                outerLoop: rootIn(outlineLoop, [chord, oldOuter]),
                innerLoops: [],
                surface: outlineLoop.length === 4 && mesh.canBeRuledQuad(outlineLoop)
                    ? makeQuadRuledSurface(outlineLoop)
                    : { kind: 'planar' },
                // ADR-128 D2: a split face's parts keep its tags.
                ...(face.tags ? { tags: face.tags } : {}),
                // Hide and Show: every part of a hidden face stays hidden.
                ...(face.hidden ? { hidden: true as const } : {}),
            });
            mesh.faces.set(target.id, target);
            markCarried(target);
        }
        // Holes keep the order the face listed them in; new ones after.
        const oldOrder = (hi: number) => {
            const idx = oldInnerList.findIndex((r) => info[hi].loop.includes(r));
            return idx < 0 ? Number.MAX_SAFE_INTEGER : idx;
        };
        const holes = [...part.holes].sort((x, y) => oldOrder(x) - oldOrder(y));
        target.innerLoops = holes.map((hi) => rootIn(info[hi].loop, oldInnerList));
        for (const h of outlineLoop) h.face = target;
        for (const hi of part.holes) for (const h of info[hi].loop) h.face = target;
        invalidateFaceSimpleCache(mesh, target);
        result.push(target);
    }

    // 10. The face's surface, when its outline changed.
    const split = result.length > 1;
    const outline = info[ordered[0].outline].loop;
    const railsStale = hasRails(face.surface)
        && (face.surface.railA.face !== face || face.surface.railB.face !== face
            || !outline.includes(face.surface.railA) || !outline.includes(face.surface.railB));
    // A split re-derives the kept part's descriptor as `splitFace` always
    // did (a rulable quad becomes `ruled`); a re-derivation that only
    // turned edges into wires keeps the kind, and fixes stale rails.
    // ADR-026 4c-X — a curved wall whose outline is exactly what it was
    // (a circle cut a piece off inside it: a decal across a window) keeps
    // its descriptor: its rails are still its outline's.
    const outlineKept = normal === null && !railsStale && hasRails(face.surface)
        && outline.length === oldOutline.size && outline.every((h) => oldOutline.has(h));
    if (!outlineKept && (split || toBoundary.length > 0 || toWire.length > 0 || railsStale)) {
        const canRule = outline.length === 4 && mesh.canBeRuledQuad(outline);
        const upgrade = split && face.surface.kind === 'planar';
        if (canRule && (upgrade || (railsStale && face.surface.kind === 'ruled'))) {
            face.surface = makeQuadRuledSurface(outline);
        } else if (railsStale || (!canRule && face.surface.kind === 'ruled')) {
            face.surface = { kind: 'planar' };
        }
    }
    // ADR-100 amendment — an n-sided ruled face that changed: each part
    // is ruled again on its own loop (a quad as a quad, a larger part on
    // the least-twisted rulings), or planar when that fails or it is flat.
    if (face.surface.kind === 'ruled-chain' && (split || toBoundary.length > 0 || toWire.length > 0)) {
        for (const f of result) {
            const loop = mesh.getFaceHalfEdges(f);
            if (loop.length === 4 && mesh.canBeRuledQuad(loop)) f.surface = makeQuadRuledSurface(loop);
            else if (loop.length >= 5) {
                f.surface = { kind: 'ruled-chain', rulingA: loop[0], rulingB: loop[2] };
                editLane().reconcileRuledChain(mesh, f);
            } else f.surface = { kind: 'planar' };
        }
    }

    // 11. Index.
    mesh.spatialIndex.remove(face.id);
    for (const f of result) mesh.indexFace(f);
    return { faces: result, split, chordInRegion };
}

/**
 * The rail-pair face a curved face's loops wind against: the face itself
 * (a curved `ruled` wall), the rail view of a `trimmed-rail` face, or a
 * `host-patch`'s wall. `null` for anything else.
 */
function orientationHost(mesh: HalfEdgeMesh, face: Face): Face | null {
    const s = face.surface;
    if (hasRails(s) || s.kind === 'trimmed-rail') return railHostOf(face);
    if (s.kind === 'host-patch') return railHostOf(mesh.faces.get(s.hostFaceId));
    return null;
}

/** Whether a loop, as drawn, lies in one plane (the scale-relative planarity band). */
function outlineIsFlat(mesh: HalfEdgeMesh, loop: readonly HalfEdge[]): boolean {
    const pts = densifiedLoop(mesh, loop);
    if (pts.length < 3) return true;
    const n = vectorArea2(pts);
    if (!(n.lengthSq() > 0)) return true;
    n.normalize();
    const o = pts[0];
    const band = planarityBand(scaleFor(pts), getPlanarityRel());
    for (const p of pts) if (Math.abs(p.clone().sub(o).dot(n)) > band) return false;
    return true;
}

/** A wire already met by a trace (its twin is on a cycle). */
function isMetWire(w: HalfEdge, cycleOf: ReadonlyMap<HalfEdge, number>): boolean {
    return !!w.twin && cycleOf.has(w.twin);
}

/** Whether the detached wire `w` lies in `face` at its origin or at its far end. */
function wireStartsInRegion(mesh: HalfEdgeMesh, w: HalfEdge, face: Face): boolean {
    if (wireInFaceAt(mesh, w, face)) {
        // At a vertex with no threaded edge, `wireInFaceAt` is true for any
        // face; there the far end must decide.
        const ring = collectVertexRing(w.twin!.vertex, mesh.loopWalkBound(), 'rebuildFaceRegion', w);
        if (ring.some((e) => !isDetachedWire(e))) return true;
    }
    const t = w.twin!;
    const farRing = collectVertexRing(w.vertex, mesh.loopWalkBound(), 'rebuildFaceRegion', t);
    return farRing.some((e) => !isDetachedWire(e)) && wireInFaceAt(mesh, t, face);
}

/** Point-in-polygon of `p` against a loop, both projected along `normal`. */
function pointInLoopProjected(mesh: HalfEdgeMesh, loop: readonly HalfEdge[], p: Vector3, normal: Vector3): boolean {
    const ax = Math.abs(normal.x), ay = Math.abs(normal.y), az = Math.abs(normal.z);
    const drop: 'x' | 'y' | 'z' = ax > ay && ax > az ? 'x' : (ay > az ? 'y' : 'z');
    const to2D = (q: Vector3): Point2D => (drop === 'x' ? [q.y, q.z] : drop === 'y' ? [q.x, q.z] : [q.x, q.y]);
    const poly = densifiedLoop(mesh, loop).map(to2D);
    const [px, py] = to2D(p);
    return pointInLoop2D(px, py, poly);
}
