/**
 * Duplicate a set of vertices with the edges and faces they span.
 *
 * ## What a copy is
 *
 * The copy is a structural clone of the sub-mesh the vertices span, built
 * in place (coincident with its source) for the caller to move:
 *
 * - every vertex in the set;
 * - every edge with both ends in the set, with its own copy of the
 *   source edge's curve (arc, Bézier of every kind, `surface-trim`);
 * - every face whose simple outer loop is spanned, with each inner loop
 *   that is spanned, and its surface, color and kind.
 *
 * ## How the loops are rebuilt
 *
 * No Euler operator is replayed and no face is detected. A half-edge's
 * successor in the copy is read off the SOURCE's vertex rotation: from
 * `h.next`, turn about `h`'s end vertex (`n → n.twin.next`) until an edge
 * that is being copied is met. Filtering a rotation keeps its cyclic
 * order, so every loop made only of copied half-edges is kept exactly (a
 * face loop, a hole ring, a slit threaded into its face), and a loop that
 * loses members closes round what is left (the outside of a copied face,
 * the two sides of a wire).
 *
 * A loop of the copy belongs to the copy of face `F` when `F` is copied
 * and every member is the copy of a half-edge of `F`. Anything else is a
 * wire or an open boundary and has no face.
 *
 * The rebuild used to replay `makeFaceEdge` between the copied vertices.
 * That reads no curve, cannot make a self-loop (a circle's one edge
 * became a zero-length straight edge with no face), cannot tell the two
 * edges of a digon apart, and cannot rebuild a wall whose rails are
 * curved.
 *
 * ## What cannot be copied as it is
 *
 * A `surface-trim` edge is a `(u, v)` curve on a host face, and a
 * `host-patch` face lies on one. When the host is copied too, the copy
 * names the copied host. When it is not, the curve has nothing to be
 * evaluated on:
 *
 * - a `host-patch` face lying on the host (a decal's disc, a window's
 *   pane) becomes the piece of the host's surface it covers: a
 *   `trimmed-rail` face carrying the host's rail pair by value
 *   (`railPairOfFace`), and the trims bounding it name that copy as
 *   their host, so the copy is exact (2026-11-28);
 * - an open trim bounding no such face becomes a `trim-rim`, the same
 *   `(u, v)` curve on the host's surface by value;
 * - a trim lifted off its host (an Offset bump's cap rim), or one whose
 *   host has no rail pair by value, is not copied, and a face it bounds
 *   is not copied either; a `host-patch` face lifted off its host takes
 *   the descriptor its copied loop supports (a ruled quad, else planar).
 *
 * The gizmo's copies then replace such a piece with a new decal or
 * window on the wall when the transform keeps it on that wall
 * (`HostedWallCopy.ts`, decision 2026-10-15).
 */
import { cloneCreaseMark } from '../folding/CreaseMark';
import { cloneCurvedFoldRecord } from './CurvedFoldRecord';
import { detachWire, isDetachedWire, threadedSuccessor, writeVertexRingFromThreading } from './VertexRing';
import { meshStoresRadialRing, radialRingImplOrNull } from './RadialRingCore';
import { newEntityId } from './EntityId';

import type { Face, HalfEdge, HalfEdgeMesh, Vertex } from './HalfEdgeMesh';
import {
    LINE_CURVE, bindSurfaceTrimHost, edgeCurveFromJSON, edgeCurveToJSON, isIntrinsicCircleUV,
    type DevelopedArc, type EdgeCurve, type SurfaceTrim,
} from './EdgeCurve';
import { developedArcImplOrNull, selfLoopTrimForward } from './DevelopedArcCore';
import { rowEdgePointsAt } from './RowEdge';
import {
    faceSurfaceFromJSON, faceSurfaceToJSON, makeQuadRuledSurface,
    type FaceSurface,
} from './FaceSurface';
import { newFace } from './KernelJournal';
import { railPairOfFace } from './RailPairOfFace';
import { cloneRailPair, cloneTrimRimUV, type RailTrimRim } from '../math/RailPairEval';
import { offsetRailPair } from '../math/RailPairSurface';
import { railPairScale } from '../math/RailPairScale';
import { TOLERANCES } from '../math/KernelTolerances';
import { markCarried } from './CreationTags';
import { hypot3 } from '../math/hypot';
import type { WritableRecord } from '../math/Writable';

/**
 * Which copy each original became. An entity with no copy has no entry.
 * @internal
 */
export interface DuplicateEntitiesMap {
    /** Original vertex id → copied vertex id. */
    readonly vertices: Map<string, string>;
    /** Original half-edge id → the copy running the same way. */
    readonly halfEdges: Map<string, string>;
    /** Original face id → copied face id. */
    readonly faces: Map<string, string>;
    /**
     * Vertices of the copy that copy no vertex: the far point of a circle
     * lifted off its wall (an Offset bump's cap) copied without the wall,
     * which is two edges by value. Moved with the copy.
     */
    readonly addedVertices: readonly string[];
}

/** A developed circle's own copy (a geodesic one is never copied by value: its host does not unroll). */
function asDevelopedArc(uv: SurfaceTrim['uvCurve']): DevelopedArc {
    if (uv.type !== 'developed-arc') throw new Error('asDevelopedArc: not a developed circle');
    return { type: 'developed-arc', center: [uv.center[0], uv.center[1]], radius: uv.radius, startAngle: uv.startAngle, sweepAngle: uv.sweepAngle };
}

/**
 * A closed rim by value is two edges (validator rule 38): cut the copied
 * self-loop `he` at the far point of `rim`, each half the piece of the
 * circle it runs along (`forward`: the copy walks the circle as `t` grows).
 */
function cutClosedRim(mesh: HalfEdgeMesh, he: HalfEdge, rim: RailTrimRim, forward: boolean): Vertex {
    const arc = rim.uvCurve as DevelopedArc;
    const piece = (t0: number, t1: number): RailTrimRim => ({
        ...rim,
        host: cloneRailPair(rim.host),
        uvCurve: { ...arc, center: [arc.center[0], arc.center[1]], startAngle: arc.startAngle + t0 * arc.sweepAngle, sweepAngle: (t1 - t0) * arc.sweepAngle },
    });
    const mid = rowEdgePointsAt(rim, [0.5])?.[0];
    if (!mid) throw new Error('duplicateEntities: a lifted circle is copied before its evaluator has loaded');
    he.curve = LINE_CURVE;
    he.twin!.curve = LINE_CURVE;
    const m = mesh.splitEdge(he, mid);
    const first = he.vertex === m ? he : he.twin!;
    const second = first.next!;
    const [a, b] = forward ? [piece(0, 0.5), piece(0.5, 1)] : [piece(0.5, 1), piece(0, 0.5)];
    first.curve = a;
    first.twin!.curve = a;
    second.curve = b;
    second.twin!.curve = b;
    return m;
}

/** A loop of the copy, as the source half-edges its members copy. */
interface Cycle {
    members: HalfEdge[];
    /** The face every member bounds, when there is one such face and it is copied. */
    owner: Face | null;
}

/** How far a trim is lifted off its host (an Offset bump's cap rim), 0 when it lies on it. */
function liftOf(he: HalfEdge): number {
    return he.curve.type === 'surface-trim' ? he.curve.offset ?? 0 : 0;
}

/**
 * A face lying on `host`'s surface lifted by `offset`: a decal's disc or a
 * window's pane at 0, an Offset bump's cap at its distance.
 */
function liesOn(face: Face | null, hostId: string, offset: number): boolean {
    return !!face && face.surface.kind === 'host-patch' && face.surface.hostFaceId === hostId && face.surface.offset === offset;
}

/** Diagonal of the box round a loop's vertices: a face's outline encloses its other loops. */
function extentOf(cycle: Cycle): number {
    const lo = [Infinity, Infinity, Infinity];
    const hi = [-Infinity, -Infinity, -Infinity];
    for (const he of cycle.members) {
        const p = he.vertex.position.toArray();
        for (let i = 0; i < 3; i++) {
            lo[i] = Math.min(lo[i], p[i]);
            hi[i] = Math.max(hi[i], p[i]);
        }
    }
    return hypot3(hi[0] - lo[0], hi[1] - lo[1], hi[2] - lo[2]);
}

/**
 * Implementation of {@link HalfEdgeMesh.duplicateEntitiesMapped}.
 *
 * Everything is planned on the source before the mesh is touched, so a
 * source whose vertex rotation does not close throws with the mesh as it
 * was.
 * @internal
 */
export function duplicateEntitiesMapped(mesh: HalfEdgeMesh, vertexIds: ReadonlySet<string>): DuplicateEntitiesMap {
    // ---- Plan ----------------------------------------------------------

    // Both halves of every edge with both ends in the set, in the mesh's
    // own (insertion) order: a pair's first half stays its first half,
    // which is what orders a self-loop's two sides.
    const spanned = new Set<HalfEdge>();
    for (const he of mesh.halfEdges.values()) {
        if (!he.twin) continue;
        if (vertexIds.has(he.vertex.id) && vertexIds.has(he.twin.vertex.id)) spanned.add(he);
    }

    const bound = mesh.loopWalkBound();
    /**
     * The successor of `h` among the copied half-edges: from `h.next`
     * (the face step), turn about the vertex `h` arrives at, in the stored
     * ring among the threaded half-edges (ADR-109; the order of
     * `n.twin.next`), to the first that is copied. `null` on a ring that
     * does not close.
     */
    const nextSpanned = (h: HalfEdge): HalfEdge | null => {
        let n = h.next;
        for (let steps = 0; n && !spanned.has(n); steps++) {
            if (steps > bound) return null;
            n = threadedSuccessor(n);
        }
        return n;
    };
    /** The copy's loop through `start`; `null` when it does not close. */
    const loopThrough = (start: HalfEdge): HalfEdge[] | null => {
        const members: HalfEdge[] = [];
        let h: HalfEdge | null = start;
        do {
            members.push(h);
            if (members.length > bound) return null;
            h = nextSpanned(h);
        } while (h && h !== start);
        return h ? members : null;
    };

    // A host's surface by value, for what lies on it copied without it,
    // and its offset surface by value for what is lifted off it (an
    // Offset bump's cap): the same `(u, v)`, `S + d·N`.
    // A wall whose rails are trims (an Offset bump's side wall) is read
    // through the trim rims by value, in the parameters its trims use.
    const hostValues = new Map<Face, ReturnType<typeof railPairOfFace>>();
    const hostValue = (host: Face) => {
        if (!hostValues.has(host)) {
            const rims = railPairOfFace(host) ? null : developedArcImplOrNull()?.trimRim.railsOfFace(host) ?? null;
            hostValues.set(host, railPairOfFace(host) ?? (rims ? { rails: rims, sourceKind: 'ruled' } : null));
        }
        return hostValues.get(host)!;
    };
    const liftedValue = (host: Face, offset: number): ReturnType<typeof railPairOfFace> => {
        const value = hostValue(host);
        if (!value || offset === 0) return value;
        const rails = offsetRailPair(value.rails, offset, TOLERANCES.railSurfaceIncidenceRel * railPairScale(value.rails));
        return rails ? { rails, sourceKind: value.sourceKind } : null;
    };

    // Faces whose outline is spanned. A trim that needs a host which is
    // not among them is dropped, which can take a face with it (a decal's
    // disc, a bump's wall), so repeat until nothing more goes.
    let faces: Set<Face>;
    for (;;) {
        faces = new Set<Face>();
        for (const face of mesh.faces.values()) {
            const outline = mesh.getFaceHalfEdges(face);
            if (outline.length === 0 || !outline.every((he) => spanned.has(he))) continue;
            const loop = loopThrough(outline[0]);
            if (loop && loop.every((he) => he.face === face)) faces.add(face);
        }
        let dropped = false;
        for (const he of spanned) {
            if (he.curve.type !== 'surface-trim') continue;
            const host = mesh.faces.get(he.curve.hostFaceId);
            if (host && faces.has(host)) continue;
            // Host left behind: a trim bounding a copied face that lies on
            // the host at the trim's lift goes onto that face's copy, which
            // carries that surface by value; an open trim becomes a curve
            // on the host by value, lifted as it was. One whose host has no
            // rail pair by value cannot.
            const lift = liftOf(he);
            const onCopied = (f: Face | null) => !!f && faces.has(f) && liesOn(f, host?.id ?? '', lift);
            // A closed developed circle that bounds a copied face (a
            // bump's side wall) is one too, cut in two (rule 38).
            const selfLoop = he.twin?.vertex === he.vertex;
            const boundsCopied = (he.face && faces.has(he.face)) || (he.twin?.face && faces.has(he.twin.face));
            // (A geodesic circle is read on its own host only: lifted, it is not copied alone.)
            const geodesicLifted = lift !== 0 && he.curve.uvCurve.type === 'geodesic-circle';
            if (host && !geodesicLifted && liftedValue(host, lift)
                && (onCopied(he.face) || onCopied(he.twin?.face ?? null)
                    || (selfLoop ? boundsCopied && he.curve.uvCurve.type === 'developed-arc' : he.curve.uvCurve.type !== 'geodesic-circle'))) continue;
            spanned.delete(he);
            if (he.twin) spanned.delete(he.twin);
            dropped = true;
        }
        if (!dropped) break;
    }

    // Every loop of the copy, and the face it belongs to.
    const cycles: Cycle[] = [];
    const cycleOf = new Map<HalfEdge, Cycle>();
    // ADR-109 phase 4 — a detached wire is in no `.next` chain, so it is
    // in no cycle: its copy is detached too, placed in the copy's rings
    // below from the source's stored ring.
    const detachedSource = new Set<HalfEdge>();
    for (const he of spanned) if (isDetachedWire(he)) detachedSource.add(he);
    for (const he of spanned) {
        if (cycleOf.has(he) || detachedSource.has(he)) continue;
        const members = loopThrough(he);
        if (!members) throw new Error('duplicateEntities: the vertex rotation of the source does not close');
        const face = members[0].face;
        const owner = face && faces.has(face) && members.every((m) => m.face === face) ? face : null;
        const cycle: Cycle = { members, owner };
        cycles.push(cycle);
        for (const m of members) cycleOf.set(m, cycle);
    }

    // ---- Build ---------------------------------------------------------

    const vertices = new Map<string, string>();
    const vertexCopy = new Map<Vertex, Vertex>();
    for (const id of vertexIds) {
        const v = mesh.vertices.get(id);
        if (!v) continue;
        const copy = mesh.addVertex(v.position.clone(), v.isPoint ? { point: true } : undefined);
        if (v.tags) copy.tags = v.tags;
        // ADR-126 D7: a copy carries its tolerances unchanged.
        if (v.tol !== undefined) copy.tol = v.tol;
        markCarried(copy);
        vertexCopy.set(v, copy);
        vertices.set(id, copy.id);
    }

    // The copied faces exist (unregistered) before the edges, so a trim
    // can name its copied host.
    const faceCopy = new Map<Face, Face>();
    for (const face of faces) {
        faceCopy.set(face, newFace({
            id: newEntityId(),
            outerLoop: null,
            innerLoops: [],
            surface: { kind: 'planar' },
            ...(face.color ? { color: face.color } : {}),
            ...(face.kind ? { kind: face.kind } : {}),
            ...(face.semanticType ? { semanticType: face.semanticType } : {}),
            // ADR-128 D2: a copy keeps its tags (interned, so shared safely).
            ...(face.tags ? { tags: face.tags } : {}),
            // A copy of a fitted face is still fitted (`FaceSource.ts`).
            ...(face.source ? { source: face.source } : {}),
        }));
    }
    for (const copy of faceCopy.values()) markCarried(copy);

    // Lifted circles copied as rims by value, cut in two once the copy is built.
    const closedRims = new Map<HalfEdge, { rim: RailTrimRim; forward: boolean }>();
    const cloneCurve = (he: HalfEdge): EdgeCurve => {
        const curve = he.curve;
        if (curve.type === 'line') return LINE_CURVE;
        if (curve.type !== 'surface-trim') return edgeCurveFromJSON(edgeCurveToJSON(curve));
        const source = mesh.faces.get(curve.hostFaceId)!;
        // Host copied: the trim names the copy. Left behind: the copy of
        // the face it bounds on that host, which takes the host's surface
        // by value; else a curve on the host by value (see the module note).
        const lift = curve.offset ?? 0;
        const onIt = [he.face, he.twin?.face ?? null].find((f) => f && faceCopy.has(f) && liesOn(f, source.id, lift));
        const hostCopy = faceCopy.get(source);
        const host = hostCopy ?? (onIt ? faceCopy.get(onIt) : undefined);
        // A lifted trim stays a curve on its host by value, lifted as it
        // was (`S + d·N`, exact by construction): a circle drawn by its
        // center and radius is read through its host's development, which
        // the lifted surface does not share. A self-loop is cut in two
        // below (rule 38).
        const intrinsic = isIntrinsicCircleUV(curve.uvCurve);
        if (!host || (!hostCopy && lift !== 0)) {
            const value = hostValue(source)!;
            const uv = intrinsic ? asDevelopedArc(curve.uvCurve) : cloneTrimRimUV(curve.uvCurve as RailTrimRim['uvCurve']);
            const rim: RailTrimRim = { type: 'trim-rim', host: cloneRailPair(value.rails), uvCurve: uv, offset: lift };
            if (he.twin?.vertex === he.vertex) closedRims.set(he, { rim, forward: selfLoopTrimForward(he) ?? true });
            return rim;
        }
        const trim = edgeCurveFromJSON(edgeCurveToJSON(curve)) as WritableRecord<SurfaceTrim>;
        trim.hostFaceId = host.id;
        bindSurfaceTrimHost(trim, host);
        return trim;
    };

    const heCopy = new Map<HalfEdge, HalfEdge>();
    for (const he of spanned) {
        if (heCopy.has(he)) continue;
        const twin = he.twin!;
        const origin = vertexCopy.get(twin.vertex)!;
        const dest = vertexCopy.get(he.vertex)!;
        const { h1, h2 } = mesh.createHalfEdgePair(origin, dest, cloneCurve(he));
        if (he.isSoft) h1.isSoft = true;
        if (twin.isSoft) h2.isSoft = true;
        // ADR-123 D2: a copied sheet keeps its crease marks.
        if (he.crease) h1.crease = cloneCreaseMark(he.crease);
        if (he.tags) h1.tags = he.tags;
        if (twin.tags) h2.tags = twin.tags;
        markCarried(h1);
        markCarried(h2);
        if (twin.crease) h2.crease = cloneCreaseMark(twin.crease);
        if (he.foldSteps) h1.foldSteps = [...he.foldSteps];
        if (twin.foldSteps) h2.foldSteps = [...twin.foldSteps];
        if (he.foldStrain !== undefined) h1.foldStrain = he.foldStrain;
        if (twin.foldStrain !== undefined) h2.foldStrain = twin.foldStrain;
        if (he.curveForward !== undefined) h1.curveForward = he.curveForward;
        if (twin.curveForward !== undefined) h2.curveForward = twin.curveForward;
        if (he.curvedFold) h1.curvedFold = cloneCurvedFoldRecord(he.curvedFold);
        if (twin.curvedFold) h2.curvedFold = cloneCurvedFoldRecord(twin.curvedFold);
        if (he.tol !== undefined) h1.tol = he.tol;
        if (twin.tol !== undefined) h2.tol = twin.tol;
        if (he.glued !== undefined) h1.glued = he.glued;
        if (twin.glued !== undefined) h2.glued = twin.glued;
        heCopy.set(he, h1);
        heCopy.set(twin, h2);
        origin.halfEdge ??= h1;
        dest.halfEdge ??= h2;
    }
    // A sheet edge's record of the solid edge it was drawn against goes
    // with the copy only when that edge is copied too (decision
    // 2026-10-14).
    for (const [he, copy] of heCopy) {
        if (!he.attachedToEdgeId) continue;
        const target = mesh.halfEdges.get(he.attachedToEdgeId);
        const targetCopy = target ? heCopy.get(target) : undefined;
        if (targetCopy) copy.attachedToEdgeId = targetCopy.id;
    }
    for (const [v, copy] of vertexCopy) {
        const out = v.halfEdge && heCopy.get(v.halfEdge);
        if (out) copy.halfEdge = out;
    }

    for (const cycle of cycles) {
        const owner = cycle.owner ? faceCopy.get(cycle.owner)! : null;
        const n = cycle.members.length;
        for (let i = 0; i < n; i++) {
            const source = cycle.members[i];
            const he = heCopy.get(source)!;
            const next = heCopy.get(cycle.members[(i + 1) % n])!;
            he.next = next;
            next.prev = he;
            he.face = owner;
            // A trimmed NURBS face's trim curve (ADR-006 addendum) goes with
            // its face: it is in the surface's parameters, which a copy keeps.
            if (owner && source.paramTrim) he.paramTrim = source.paramTrim;
        }
    }
    // ADR-110 — a stored radial ring goes with the copy, restricted to the
    // copied members that have a face: a box copied with the fin on its
    // edge keeps both uses, a fin or a box copied alone has one.
    // (Nothing stores a ring before ADR-110 phase 4, and a document that
    // does starts the lazy module's load as it is read.)
    if (meshStoresRadialRing(mesh)) radialRingImplOrNull()?.copyRadialRings(heCopy, bound);
        // ADR-109 phase 1 — the copy's rings, from the loops just threaded.
    // Phase 4: with a detached wire in the copy, from the source's stored
    // ring instead (each copy's successor is the copy of the first copied
    // half-edge after its source around the vertex), which the threading
    // above agrees with everywhere else.
    if (detachedSource.size === 0) {
        writeVertexRingFromThreading(heCopy.values());
    } else {
        for (const [source, copy] of heCopy) {
            let r = source.rotationNext;
            let steps = 0;
            while (r && r !== source && !heCopy.has(r) && steps++ <= bound) r = r.rotationNext;
            copy.rotationNext = r ? heCopy.get(r) ?? copy : copy;
        }
    }

    const faceIds = new Map<string, string>();
    for (const [face, copy] of faceCopy) {
        // The outline is the loop the simple outer loop lies on. When an
        // uncopied bridge has parted that loop, it is the part enclosing
        // the others.
        let outer: Cycle | null = null;
        for (const he of mesh.getFaceHalfEdges(face)) {
            const cycle = cycleOf.get(he)!;
            if (cycle.owner !== face || cycle === outer) continue;
            if (!outer || extentOf(cycle) > extentOf(outer)) outer = cycle;
        }
        if (!outer) continue; // unreachable: the plan kept only faces with an outline of their own
        const anchorIn = (cycle: Cycle, wanted: HalfEdge | null): HalfEdge =>
            heCopy.get(wanted && cycleOf.get(wanted) === cycle ? wanted : cycle.members[0])!;
        copy.outerLoop = anchorIn(outer, face.outerLoop);
        // Inner loops in the source's order, then any loop parted from the outline.
        const placed = new Set<Cycle>([outer]);
        for (const ring of face.innerLoops) {
            const cycle = cycleOf.get(ring);
            if (!cycle || cycle.owner !== face || placed.has(cycle)) continue;
            placed.add(cycle);
            copy.innerLoops.push(anchorIn(cycle, ring));
        }
        for (const cycle of cycles) {
            if (cycle.owner !== face || placed.has(cycle)) continue;
            placed.add(cycle);
            copy.innerLoops.push(anchorIn(cycle, null));
        }
        mesh.faces.set(copy.id, copy);
        faceIds.set(face.id, copy.id);
    }

    // Surfaces once every face is registered: a patch names its host by id.
    const cloneSurface = (source: Face, copy: Face): FaceSurface => {
        const s = source.surface;
        if (s.kind === 'planar') return { kind: 'planar' };
        const derived = (): FaceSurface => {
            const outline = mesh.getFaceHalfEdges(copy);
            return mesh.canBeRuledQuad(outline) ? makeQuadRuledSurface(outline) : { kind: 'planar' };
        };
        if (s.kind === 'host-patch') {
            const host = mesh.faces.get(s.hostFaceId);
            const hostCopy = host && faceCopy.get(host);
            if (hostCopy) return { ...s, hostFaceId: hostCopy.id };
            // Copied without its host: the piece of the host's surface it is.
            const value = host ? liftedValue(host, s.offset) : null;
            return value ? { kind: 'trimmed-rail', rails: cloneRailPair(value.rails), sourceKind: value.sourceKind } : derived();
        }
        if (s.kind === 'ruled-chain') {
            const rulingA = heCopy.get(s.rulingA);
            const rulingB = heCopy.get(s.rulingB);
            return rulingA && rulingB ? { kind: 'ruled-chain', rulingA, rulingB } : derived();
        }
        if (s.kind === 'ruled' || s.kind === 'developable-bezier') {
            const railA = heCopy.get(s.railA);
            const railB = heCopy.get(s.railB);
            // Rails that were trims and are now curves by value (their
            // host left behind): the wall's surface goes by value too.
            if (railA?.curve.type === 'trim-rim' || railB?.curve.type === 'trim-rim') {
                const value = hostValue(source);
                return value ? { kind: 'trimmed-rail', rails: cloneRailPair(value.rails), sourceKind: value.sourceKind } : derived();
            }
            return railA && railB ? { kind: s.kind, railA, railB } : derived();
        }
        // Carried by value: a copy of its own.
        return faceSurfaceFromJSON(faceSurfaceToJSON(s), mesh.halfEdges);
    };
    for (const [face, copy] of faceCopy) {
        if (!copy.outerLoop) continue;
        copy.surface = cloneSurface(face, copy);
        mesh.indexFace(copy);
    }

    // ADR-109 phase 4 — a copied edge with no face on either side (the
    // edges of a face copied without it) is a free wire: detached.
    for (const copy of heCopy.values()) {
        if (copy.face === null && copy.twin && copy.twin.face === null && !isDetachedWire(copy)) {
            detachWire(copy, bound, 'duplicateEntities');
        }
    }

    const addedVertices: string[] = [];
    for (const [he, { rim, forward }] of closedRims) {
        const copy = heCopy.get(he);
        if (copy) addedVertices.push(cutClosedRim(mesh, copy, rim, forward).id);
    }

    const halfEdges = new Map<string, string>();
    for (const [he, copy] of heCopy) halfEdges.set(he.id, copy.id);
    return { vertices, halfEdges, faces: faceIds, addedVertices };
}
