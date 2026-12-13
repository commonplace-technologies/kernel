/**
 * ADR-026 4c-X — the Offset of a PIECE of a split circle on a curved wall:
 * a `host-patch` face bounded by stretches of one or more circles on the
 * wall (developed arcs, or geodesic arcs on a wall that does not unroll),
 * such as the lens or a crescent of two crossing circles, or the region
 * between a circle and the foot of a raised one.
 *
 * Raised or recessed as a whole disc is (`DevelopedDiscBump`), along the
 * wall's normal field:
 *
 *  - each edge gets a SIDE WALL: a `ruled` face whose rails are the edge's
 *    stretch at the two offsets (rule 7d on stretches), rail A the edge
 *    itself and rail B the lifted stretch walked the other way, so every
 *    ruling is a normal segment;
 *  - each corner gets a RULING, the normal segment from the corner to its
 *    lifted copy, shared by the two walls there;
 *  - the TOP is a `host-patch` at the new offset bounded by the lifted
 *    stretches.
 *
 * `ΔV = n, ΔE = 2n, ΔF = n` for `n` edges (the face is replaced by `n`
 * walls and a top), so the genus is kept.
 *
 * Refused, typed, the mesh untouched: past the wall's focal distance over
 * the piece (`offset-past-focal`), an outward push into another face
 * (`reaches-far-wall`), an inward push to the far side of the wall (a
 * piece is not drilled), a top pushed back through its base, and a piece
 * one of whose edges is the foot of a raised or recessed circle (its wall
 * would stand on that circle's wall).
 *
 * In the developed-arc chunk: {@link CIRCLE_BUMP_IMPL} is the disc bump's
 * implementation with a piece taken wherever a disc is.
 * @internal
 */
import { Vector3 } from '../math/linear';
import type { Face, HalfEdge, HalfEdgeMesh, Vertex } from './HalfEdgeMesh';
import { bindSurfaceTrimHost, isIntrinsicCircleTrim, surfaceTrimHostCache, type IntrinsicCircleTrim } from './EdgeCurve';
import { DevelopedTrimRejection, developedArcImplOrNull } from './DevelopedArcCore';
import { hasRails } from './FaceSurface';
import { railHostOf } from './RailHostView';
import { newFace, newHalfEdge } from './KernelJournal';
import { newEntityId } from './EntityId';
import { writeRingFromThreading } from './VertexRing';
import { linkNext, linkTwins, setHalfEdgeFace, setOutgoing } from './LinkSplice';
import { ringPieceWalksForward } from './BumpWallCut';
import { GRAPH_CONDITION_COS, graphConditionTurnDegrees } from './StraightDrill';
import { renderDeviationFor, surfaceTrimSize } from './RenderDeviation';
import { TOLERANCES } from '../math/KernelTolerances';
import { WALL_PROBE_NUDGE_REL } from '../math/tolerances/halfEdge';
import {
    DISC_BUMP_IMPL, assertBelowFocal, focalLimitOver, insideRing, isBumpWall, wallDepthFrom,
    type DiscBumpImpl, type DiscOffsetPlan, type FocalLimit,
} from './DevelopedDiscBump';
import { hypot2 } from '../math/hypot';
import { rewriteEdgeCurve } from './EdgeCurveCopy';

const OFFSET_REL = WALL_PROBE_NUDGE_REL;
const WALL_DEPTH_REL_TOL = TOLERANCES.wallDepthBackoffRel;
/** Grid (per side) searched for the probe point inside a piece. */
const INSIDE_GRID = 15;

/**
 * A piece of a split circle (see the module header).
 * @internal
 */
export interface CirclePiece {
    face: Face;
    /** The face whose rails give the surface (see `DevelopedDisc.host`). */
    host: Face;
    /** The host as a face of the mesh. */
    meshHost: Face;
    /** The outer loop, in order. */
    loop: HalfEdge[];
    /** Does each loop edge walk its stretch forward (curve parameter 0 → 1)? */
    forward: boolean[];
    /** The holes (circles drawn inside it, whole or in pieces), each as the outer loop is. */
    holes: Array<{ loop: HalfEdge[]; forward: boolean[] }>;
    offset: number;
}

/** A loop of stretches (or one whole ring) on `hostId` at offset `o`, in order, and each edge's sense; `null` otherwise. */
function loopOf(root: HalfEdge, hostId: string, o: number, mesh?: HalfEdgeMesh): { loop: HalfEdge[]; forward: boolean[] } | null {
    const loop: HalfEdge[] = [];
    for (let h: HalfEdge | null = root; h && loop.length < 4096; h = h.next) {
        loop.push(h);
        if (h.next === root) break;
    }
    if (loop[loop.length - 1].next !== root) return null;
    const forward: boolean[] = [];
    for (const h of loop) {
        const c = h.curve;
        if (!isIntrinsicCircleTrim(c) || c.hostFaceId !== hostId || (c.offset ?? 0) !== o) return null;
        // (A whole ring walks from its one vertex round to it: either sense starts there.)
        const f = loop.length === 1 ? true : ringPieceWalksForward(h, mesh);
        if (f === null) return null;
        forward.push(f);
    }
    return { loop, forward };
}

/**
 * The {@link CirclePiece} view of `face`: a `host-patch` with no holes,
 * two or more edges, every one a developed-arc or geodesic-circle stretch
 * on the face's host at the face's offset. `null` otherwise (a whole disc
 * is `developedDiscOf`'s).
 * @internal
 */
export function circlePieceOf(face: Face, mesh?: HalfEdgeMesh): CirclePiece | null {
    const s = face.surface;
    if (s.kind !== 'host-patch' || !face.outerLoop) return null;
    const outer = loopOf(face.outerLoop, s.hostFaceId, s.offset, mesh);
    // (A whole disc with no holes is `developedDiscOf`'s.)
    if (!outer || (outer.loop.length < 2 && face.innerLoops.length === 0)) return null;
    const holes: CirclePiece['holes'] = [];
    for (const root of face.innerLoops) {
        const hole = root ? loopOf(root, s.hostFaceId, s.offset, mesh) : null;
        if (!hole) return null;
        holes.push(hole);
    }
    const { loop, forward } = outer;
    const meshHost = mesh ? mesh.faces.get(s.hostFaceId) : surfaceTrimHostCache(loop[0].curve as IntrinsicCircleTrim);
    const host = railHostOf(meshHost);
    if (!meshHost || !host || !hasRails(host.surface)) return null;
    return { face, host, meshHost, loop, forward, holes, offset: s.offset };
}

function impl() {
    const i = developedArcImplOrNull();
    if (!i) throw new Error('CirclePieceBump: the developed-arc evaluator is not registered');
    return i;
}

/** A loop as a closed `(u, v)` polygon, in its order. */
function ringOf(p: CirclePiece, l: { loop: HalfEdge[]; forward: boolean[] } = p): Array<[number, number]> {
    const ring: Array<[number, number]> = [];
    l.loop.forEach((h, i) => {
        const trim = h.curve as IntrinsicCircleTrim;
        const uv = impl().developedArcUVSamples(trim, p.host, renderDeviationFor(surfaceTrimSize(trim)));
        const walk = l.forward[i] ? uv : uv.slice().reverse();
        ring.push(...(ring.length === 0 ? walk : walk.slice(1)));
    });
    return ring;
}

/** A point well inside the `(u, v)` polygon `ring` and outside its `holes`: the inside grid point farthest from their edges. */
function insidePoint(outer: ReadonlyArray<[number, number]>, holes: ReadonlyArray<ReadonlyArray<[number, number]>> = []): [number, number] | null {
    let u0 = Infinity, u1 = -Infinity, v0 = Infinity, v1 = -Infinity;
    for (const [u, v] of outer) {
        u0 = Math.min(u0, u); u1 = Math.max(u1, u);
        v0 = Math.min(v0, v); v1 = Math.max(v1, v);
    }
    let best: [number, number] | null = null;
    let bestD = -1;
    for (let i = 1; i < INSIDE_GRID; i++) {
        for (let j = 1; j < INSIDE_GRID; j++) {
            const u = u0 + ((u1 - u0) * i) / INSIDE_GRID;
            const v = v0 + ((v1 - v0) * j) / INSIDE_GRID;
            if (!insideRing(outer, u, v) || holes.some((r) => insideRing(r, u, v))) continue;
            let d = Infinity;
            for (const ring of [outer, ...holes]) {
                for (let k = 0; k < ring.length; k++) {
                    const [au, av] = ring[k];
                    const [bu, bv] = ring[(k + 1) % ring.length];
                    const du = bu - au, dv = bv - av;
                    const len2 = du * du + dv * dv;
                    const t = len2 > 0 ? Math.max(0, Math.min(1, ((u - au) * du + (v - av) * dv) / len2)) : 0;
                    d = Math.min(d, hypot2(u - au - t * du, v - av - t * dv));
                }
            }
            if (d > bestD) { bestD = d; best = [u, v]; }
        }
    }
    return best;
}

/** The piece's focal limits and its probe (a point inside, on its offset surface, and the front there). */
function measure(p: CirclePiece): { focal: FocalLimit | null; probe: { origin: Vector3; front: Vector3 } | null } {
    const ring = ringOf(p);
    // (The focal limit is read over the whole outline, holes included: on the safe side.)
    const inside = insidePoint(ring, p.holes.map((x) => ringOf(p, x)));
    if (!inside) return { focal: null, probe: null };
    const focal = focalLimitOver(p.host, ring, inside);
    const hs = impl().hostSurface(p.host);
    const front = hs?.frontNormal(inside[0], inside[1]);
    const probe = hs && front && front.lengthSq() > 0
        ? { origin: hs.surfaceAt(inside[0], inside[1]).addScaledVector(front, p.offset), front }
        : null;
    return { focal, probe };
}

/**
 * What a straight drill through the piece `p` reads off its wall: the
 * front at a point well inside it (the drill runs along its reverse), that
 * point, the outline's `(u, v)` samples and the outline and an inside grid
 * on the wall (the cutter starts above all of them). `null` when the piece
 * cannot be measured.
 * @internal
 */
export function pieceDrillFrame(p: CirclePiece): {
    front: Vector3; origin: Vector3; uvs: Array<[number, number]>; samples: Vector3[];
    normalAt: (u: number, v: number) => Vector3;
} | null {
    const uvs = ringOf(p);
    const inside = insidePoint(uvs);
    const hs = impl().hostSurface(p.host);
    if (!inside || !hs) return null;
    const front = hs.frontNormal(inside[0], inside[1]);
    if (front.lengthSq() === 0) return null;
    const samples = uvs.map(([u, v]) => hs.surfaceAt(u, v));
    let u0 = Infinity, u1 = -Infinity, v0 = Infinity, v1 = -Infinity;
    for (const [u, v] of uvs) {
        u0 = Math.min(u0, u); u1 = Math.max(u1, u);
        v0 = Math.min(v0, v); v1 = Math.max(v1, v);
    }
    for (let i = 1; i < INSIDE_GRID; i++) {
        for (let j = 1; j < INSIDE_GRID; j++) {
            const u = u0 + ((u1 - u0) * i) / INSIDE_GRID, v = v0 + ((v1 - v0) * j) / INSIDE_GRID;
            if (insideRing(uvs, u, v)) samples.push(hs.surfaceAt(u, v));
        }
    }
    return { front, origin: hs.surfaceAt(inside[0], inside[1]), uvs, samples, normalAt: (u, v) => hs.frontNormal(u, v) };
}

/** The least `N(sample)·front` over the outline of `p` (the drill's graph condition), `null` when it cannot be read. */
function pieceGraphWorst(p: CirclePiece): number | null {
    const frame = pieceDrillFrame(p);
    if (!frame) return null;
    let worst = 1;
    for (const [u, v] of frame.uvs) {
        const n = frame.normalAt(u, v);
        if (n.lengthSq() > 0) worst = Math.min(worst, n.dot(frame.front));
    }
    return worst;
}

/**
 * The offset of the base below a piece that is the top of a raised or
 * recessed piece (every edge the lifted rail B of a wall), `null` for a
 * piece lying on its wall; `'beside'` when an edge is the foot of a raised
 * circle's wall (or the walls disagree).
 */
function baseBelow(p: CirclePiece): number | null | 'beside' {
    let base: number | null = null;
    let tops = 0;
    const all = [p.loop, ...p.holes.map((x) => x.loop)].flat();
    for (const h of all) {
        const wall = h.twin?.face;
        if (!wall || !isBumpWall(wall)) continue;
        const s = wall.surface as { railA: HalfEdge; railB: HalfEdge };
        if (s.railB !== h.twin) return 'beside';
        const o = isIntrinsicCircleTrim(s.railA.curve) ? s.railA.curve.offset ?? 0 : null;
        if (o === null || (base !== null && o !== base)) return 'beside';
        base = o;
        tops++;
    }
    if (tops === 0) return null;
    return tops === all.length ? base : 'beside';
}

const reject = (code: Extract<DiscOffsetPlan, { kind: 'reject' }>['code'], reason: string): DiscOffsetPlan => ({ kind: 'reject', code, reason });

/**
 * Classify an Offset of the piece `face` (the {@link DiscOffsetPlan} of a
 * disc; `through-cut` only for a piece lying on its wall). `null` when
 * `face` is not a piece.
 * @internal
 */
export function planPieceOffset(mesh: HalfEdgeMesh, face: Face, distance: number): DiscOffsetPlan | null {
    const p = circlePieceOf(face, mesh);
    if (!p) return null;
    const base = baseBelow(p);
    if (base === 'beside') {
        return reject('bump-unsupported', 'This piece of a circle runs along the foot of a raised or recessed circle, so it cannot be raised or recessed yet.');
    }
    const o1 = p.offset + distance;
    let kind: 'bump' | 'reoffset' = 'bump';
    if (base !== null && Math.sign(distance) !== Math.sign(p.offset - base)) {
        if (Math.sign(o1 - base) !== Math.sign(p.offset - base) || Math.abs(o1 - base) <= OFFSET_REL * Math.abs(p.offset - base)) {
            return reject('bump-unsupported', p.offset > base
                ? 'That would push a raised piece of a circle through the wall it stands on. Push it back down first.'
                : 'That would push the piece of a circle through its own base. Try a smaller distance.');
        }
        kind = 'reoffset';
    }
    const { focal, probe } = measure(p);
    if (!probe) return reject('bump-unsupported', 'This piece of a circle could not be measured on its wall.');
    // An inward push of a piece on its wall that reaches the far side (or
    // the focal distance, with a far side behind it) drills through.
    if (kind === 'bump' && distance < 0 && p.offset === 0 && base === null) {
        const depth = wallDepthFrom(mesh, probe, face, p.meshHost.id, -1);
        const threshold = Math.min(depth, focal ? focal.toBack : Infinity);
        if (Number.isFinite(depth) && Math.abs(distance) >= threshold * (1 - WALL_DEPTH_REL_TOL)) {
            const worst = pieceGraphWorst(p);
            if (worst !== null && worst < GRAPH_CONDITION_COS) {
                return reject('decal-too-wide-for-straight-cut', `That piece of a circle wraps too far round the wall to drill straight through (the wall turns ${graphConditionTurnDegrees(worst).toFixed(0)}° across it; at most 80°).`);
            }
            return { kind: 'through-cut', depth: threshold };
        }
    }
    try {
        assertBelowFocal(p.host, focal, o1);
    } catch (err) {
        if (err instanceof DevelopedTrimRejection) return reject('offset-past-focal', err.message);
        throw err;
    }
    if (kind === 'bump') {
        const depth = wallDepthFrom(mesh, probe, face, p.meshHost.id, distance > 0 ? 1 : -1);
        if (Number.isFinite(depth) && Math.abs(distance) >= depth * (1 - WALL_DEPTH_REL_TOL)) {
            if (distance > 0) return reject('reaches-far-wall', 'That push runs into another face. Try a smaller distance.');
            return reject('bump-unsupported', 'A raised or recessed piece of a circle cannot be cut through the wall yet. Try a smaller distance.');
        }
    }
    return { kind };
}

/**
 * The largest offset magnitudes the live drag may preview for the piece
 * `face` along and against its front (see `discDragLimits`).
 * @internal
 */
export function pieceDragLimits(mesh: HalfEdgeMesh, face: Face): { toFront: number; toBack: number } | null {
    const p = circlePieceOf(face, mesh);
    if (!p) return null;
    const { focal, probe } = measure(p);
    if (!probe) return null;
    let toFront = wallDepthFrom(mesh, probe, face, p.meshHost.id, 1);
    let toBack = wallDepthFrom(mesh, probe, face, p.meshHost.id, -1);
    if (focal) {
        toFront = Math.min(toFront, focal.toFront - p.offset);
        toBack = Math.min(toBack, focal.toBack + p.offset);
    }
    const base = baseBelow(p);
    if (typeof base === 'number') {
        if (p.offset > base) toBack = Math.min(toBack, p.offset - base);
        else toFront = Math.min(toFront, base - p.offset);
    }
    return { toFront, toBack };
}

/** `trim`'s stretch at total offset `o`, bound to the same host. */
function liftedStretch(trim: IntrinsicCircleTrim, o: number): IntrinsicCircleTrim {
    const c = trim.uvCurve;
    const lifted = {
        type: 'surface-trim',
        hostFaceId: trim.hostFaceId,
        uvCurve: { type: c.type, center: [c.center[0], c.center[1]], radius: c.radius, startAngle: c.startAngle, sweepAngle: c.sweepAngle },
        ...(o !== 0 ? { offset: o } : {}),
    } as IntrinsicCircleTrim;
    const host = surfaceTrimHostCache(trim);
    if (host) bindSurfaceTrimHost(lifted, host);
    return lifted;
}

/** The point of `trim` at the end `he` (walking `forward`) starts from. */
function startOf(trim: IntrinsicCircleTrim, host: Face, forward: boolean): Vector3 {
    return impl().developedArcPoints(trim, host, [forward ? 0 : 1])[0];
}

/**
 * Raise or recess the piece `face` by `distance` along its front (see the
 * module header). Returns the new top corners; `out.topFace` is the top.
 *
 * @throws {DevelopedTrimRejection} as {@link planPieceOffset} refuses.
 * @internal
 */
export function extrudeCirclePiece(mesh: HalfEdgeMesh, face: Face, distance: number, out?: { topFace?: Face }): Vertex[] {
    const plan = planPieceOffset(mesh, face, distance);
    if (!plan || plan.kind !== 'bump') {
        throw new DevelopedTrimRejection(
            plan?.kind === 'reject' && plan.code === 'offset-past-focal' ? 'offset-past-focal' : 'bump-unsupported',
            plan?.kind === 'reject' ? plan.reason : 'That face is not a piece of a circle that can be raised here.',
        );
    }
    const p = circlePieceOf(face, mesh)!;
    const o1 = p.offset + distance;
    const tags = face.tags ? { tags: face.tags } : {};
    const hidden = face.hidden ? { hidden: true as const } : {};
    const walls: Face[] = [];
    const tops: Vertex[] = [];
    // Each loop, the outline and every hole: a wall on each of its edges,
    // and the loop of the top lifted above it.
    const raised = [p, ...p.holes].map((l) => {
        const n = l.loop.length;
        const lifted = l.loop.map((h) => liftedStretch(h.curve as IntrinsicCircleTrim, o1));
        const base = l.loop.map((h) => h.twin!.vertex);
        const top = lifted.map((t, i) => mesh.addVertex(startOf(t, p.host, l.forward[i])));
        tops.push(...top);
        const up = base.map((v, i) => mesh.createHalfEdgePair(v, top[i])); // h1: base → top, h2: top → base
        const capEdges: HalfEdge[] = [];
        const wallTops: HalfEdge[] = [];
        for (let i = 0; i < n; i++) {
            const j = (i + 1) % n;
            const capE = newHalfEdge({
                id: newEntityId(), vertex: top[j], twin: null, next: null, prev: null, rotationNext: null, radialNext: null, face: null, curve: lifted[i],
            });
            const wallTop = newHalfEdge({
                id: newEntityId(), vertex: top[i], twin: capE, next: null, prev: null, rotationNext: null, radialNext: null, face: null, curve: lifted[i],
            });
            linkTwins(capE, wallTop);
            for (const h of [capE, wallTop]) {
                mesh.halfEdges.set(h.id, h);
                mesh.spatialIndex.insert({ id: h.id, position: top[i].position, type: 'edge', start: top[i].position, end: top[j].position });
            }
            capEdges.push(capE);
            wallTops.push(wallTop);
            setOutgoing(top[i], capE);
        }
        for (let i = 0; i < n; i++) {
            const j = (i + 1) % n;
            const h = l.loop[i];
            // railA (the edge) → up at its end → railB (lifted, reverse) → down at its start.
            const loop = [h, up[j].h1, wallTops[i], up[i].h2];
            const wall = newFace({ id: newEntityId(), outerLoop: h, innerLoops: [], surface: { kind: 'ruled', railA: h, railB: wallTops[i] }, ...tags, ...hidden });
            for (let k = 0; k < 4; k++) linkNext(loop[k], loop[(k + 1) % 4]);
            setHalfEdgeFace(loop, wall);
            mesh.faces.set(wall.id, wall);
            walls.push(wall);
        }
        for (let i = 0; i < n; i++) linkNext(capEdges[i], capEdges[(i + 1) % n]);
        return { loop: l.loop, capEdges, up };
    });
    const cap = newFace({
        id: newEntityId(), outerLoop: raised[0].capEdges[0], innerLoops: raised.slice(1).map((r) => r.capEdges[0]),
        surface: { kind: 'host-patch', hostFaceId: p.meshHost.id, offset: o1 }, ...tags, ...hidden,
    });
    for (const r of raised) setHalfEdgeFace(r.capEdges, cap);
    mesh.faces.set(cap.id, cap);
    for (const r of raised) writeRingFromThreading([...r.loop, ...r.capEdges, ...r.up.map((x) => x.h1)]);

    mesh.spatialIndex.remove(face.id);
    mesh.faces.delete(face.id);
    for (const w of walls) mesh.indexFace(w);
    mesh.indexFace(cap);
    if (out) out.topFace = cap;
    return tops;
}

/**
 * Move the top of a raised or recessed piece to a new TOTAL offset in
 * place: every top stretch's offset, the top's offset and its corners.
 * @internal
 */
export function setPieceCapOffset(mesh: HalfEdgeMesh, cap: Face, offset: number): boolean {
    const p = circlePieceOf(cap, mesh);
    if (!p || cap.surface.kind !== 'host-patch') return false;
    const loops = [p, ...p.holes];
    // A new record on each stretch (`EdgeCurveCopy.ts`), once per curve.
    const moved = new Set<unknown>();
    for (const l of loops) {
        for (const h of l.loop) {
            if (moved.has(h.curve)) continue;
            moved.add(rewriteEdgeCurve<IntrinsicCircleTrim>(h, (c) => { c.offset = offset; }));
        }
    }
    cap.surface = { kind: 'host-patch', hostFaceId: cap.surface.hostFaceId, offset };
    for (const l of loops) {
        l.loop.forEach((h, i) => {
            const v = h.twin!.vertex;
            v.position.copy(startOf(h.curve as IntrinsicCircleTrim, p.host, l.forward[i]));
            mesh.spatialIndex.update({ id: v.id, position: v.position, type: 'vertex' });
        });
    }
    const walls = new Set<Face>();
    for (const h of loops.flatMap((l) => l.loop)) {
        for (const x of [h, h.twin!]) mesh.spatialIndex.update({ id: x.id, position: x.twin!.vertex.position, type: 'edge', start: x.twin!.vertex.position, end: x.vertex.position });
        if (h.twin?.face) walls.add(h.twin.face);
    }
    for (const w of walls) {
        for (const h of mesh.getFaceHalfEdges(w, 'outer')) {
            if (h.curve.type !== 'line' || !h.twin) continue;
            mesh.spatialIndex.update({ id: h.id, position: h.twin.vertex.position, type: 'edge', start: h.twin.vertex.position, end: h.vertex.position });
        }
        mesh.reindexFace(w);
    }
    mesh.reindexFace(cap);
    return true;
}

/**
 * Push the top of a raised or recessed piece back toward its base by
 * `distance` (the `reoffset` executor for a piece).
 *
 * @throws {DevelopedTrimRejection} as {@link planPieceOffset} refuses.
 * @internal
 */
export function reoffsetPieceCap(mesh: HalfEdgeMesh, cap: Face, distance: number): void {
    const plan = planPieceOffset(mesh, cap, distance);
    if (!plan || plan.kind !== 'reoffset') {
        throw new DevelopedTrimRejection(
            plan?.kind === 'reject' && plan.code === 'offset-past-focal' ? 'offset-past-focal' : 'bump-unsupported',
            plan?.kind === 'reject' ? plan.reason : 'That face is not the top of a raised piece of a circle.',
        );
    }
    const p = circlePieceOf(cap, mesh)!;
    setPieceCapOffset(mesh, cap, p.offset + distance);
}

/**
 * The wall depth under a piece and the inward direction, from its inside point.
 * @internal
 */
export function pieceWallDepth(mesh: HalfEdgeMesh, face: Face): { depth: number; inward: Vector3 } | null {
    const p = circlePieceOf(face, mesh);
    const probe = p ? measure(p).probe : null;
    if (!p || !probe) return null;
    return { depth: wallDepthFrom(mesh, probe, face, p.meshHost.id, -1), inward: probe.front.clone().negate() };
}

/**
 * The bump implementation registered with `DevelopedArcCore`: the disc's
 * ({@link DISC_BUMP_IMPL}), a piece of a split circle taken wherever a
 * disc is.
 * @internal
 */
export const CIRCLE_BUMP_IMPL: DiscBumpImpl = {
    ...DISC_BUMP_IMPL,
    planDisc: (mesh, face, distance) => DISC_BUMP_IMPL.planDisc(mesh, face, distance) ?? planPieceOffset(mesh, face, distance),
    extrudeDisc: (mesh, face, distance, out, scale) => {
        if (!circlePieceOf(face, mesh)) return DISC_BUMP_IMPL.extrudeDisc(mesh, face, distance, out, scale);
        if (scale !== undefined && scale !== 1) {
            throw new DevelopedTrimRejection('bump-unsupported', 'That face cannot be offset this way: a tapered push of a piece of a circle on a curved wall is not supported.');
        }
        return extrudeCirclePiece(mesh, face, distance, out);
    },
    reoffsetCap: (mesh, cap, distance) => (circlePieceOf(cap, mesh) ? reoffsetPieceCap(mesh, cap, distance) : DISC_BUMP_IMPL.reoffsetCap(mesh, cap, distance)),
    setCapOffset: (mesh, cap, offset) => { if (!setPieceCapOffset(mesh, cap, offset)) DISC_BUMP_IMPL.setCapOffset(mesh, cap, offset); },
    dragLimits: (mesh, face) => DISC_BUMP_IMPL.dragLimits(mesh, face) ?? pieceDragLimits(mesh, face),
    wallDepth: (mesh, face) => DISC_BUMP_IMPL.wallDepth(mesh, face) ?? pieceWallDepth(mesh, face),
};
