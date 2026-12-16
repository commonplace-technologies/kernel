/**
 * ADR-026 4c-X — the side wall of a raised or recessed circle (an Offset
 * bump, ADR-026 4c-7) cut along a ruling where one of its rims was split.
 *
 * A bump wall is a `ruled` face whose two rails are the same ring at two
 * offsets (validator rule 7d). When an edit splits one rim (a circle drawn
 * on the wall crosses the foot), the wall's loop has five edges and no
 * longer names its two rails. Rather than give the wall up to a carried
 * surface (whose triangles would not share the rims' samples), the wall
 * is cut along the ruling there: the other rim is split at the same ring
 * angle, at its own offset, and the normal segment between the two points
 * becomes an edge. Each piece is again a ruled wall, its rails one stretch
 * of the ring at the two offsets, so it is triangulated as the whole wall
 * was, on the same rim samples as the host, the cap and anything drawn
 * there.
 *
 * Both rims of a piece always span the same developed angles: the other
 * rim's two new pieces take the split rim's spans, number for number, at
 * their own offset.
 *
 * In the developed-arc chunk (reached through `DISC_BUMP_IMPL.cutWallAt`).
 * @internal
 */
import type { Vector3 } from '../math/linear';
import type { Face, HalfEdge, HalfEdgeMesh, Vertex } from './HalfEdgeMesh';
import { bindSurfaceTrimHost, isIntrinsicCircleTrim, surfaceTrimHostCache, type IntrinsicCircleTrim } from './EdgeCurve';
import { developedArcImplOrNull } from './DevelopedArcCore';
import { railHostOf } from './RailHostView';
import { newFace, newHalfEdge } from './KernelJournal';
import { newEntityId } from './EntityId';
import { writeRingFromThreading } from './VertexRing';
import { markCarried, markSplitFrom } from './CreationTags';
import { linkNext, linkTwins, retargetEnd, setHalfEdgeFace, setOuterLoop, setOutgoing } from './LinkSplice';
import { PARAM_RESOLUTION } from '../math/tolerances/basis';

const TAU = 2 * Math.PI;

/** The face whose rails give `trim`'s surface (a `trimmed-rail` host's rail view). */
function railHostOfTrim(trim: IntrinsicCircleTrim, mesh?: HalfEdgeMesh): Face | null {
    const face = mesh?.faces.get(trim.hostFaceId) ?? surfaceTrimHostCache(trim);
    if (!face) return null;
    return face.surface.kind === 'trimmed-rail' ? railHostOf(face) ?? face : face;
}

/** `trim`'s points at curve parameters `ts`, or `null`. */
function pointsOf(trim: IntrinsicCircleTrim, ts: readonly number[], mesh?: HalfEdgeMesh): Vector3[] | null {
    const impl = developedArcImplOrNull();
    const host = railHostOfTrim(trim, mesh);
    if (!impl || !host) return null;
    try {
        return impl.developedArcPoints(trim, host, ts);
    } catch {
        return null;
    }
}

/**
 * Does `he` walk its (open) ring piece forward, from curve parameter 0 to
 * 1? Read off which end of the curve its origin is. `null` for a
 * self-loop (the side rule decides those) or a curve that cannot be
 * evaluated.
 * @internal
 */
export function ringPieceWalksForward(he: HalfEdge, mesh?: HalfEdgeMesh): boolean | null {
    const c = he.curve;
    if (!isIntrinsicCircleTrim(c) || !he.twin || he.twin.vertex === he.vertex) return null;
    const ends = pointsOf(c, [0, 1], mesh);
    if (!ends) return null;
    const from = he.twin.vertex.position;
    return ends[0].distanceToSquared(from) <= ends[1].distanceToSquared(from);
}

/** `x` measured from `start` the way `sweep` runs, in `[0, 2π)`. */
function angleAlong(x: number, start: number, sweep: number): number {
    const d = sweep >= 0 ? x - start : start - x;
    const t = d % TAU;
    return t < 0 ? t + TAU : t;
}

/** The same ring stretch as `span`, at `like`'s offset and on its host. */
function stretchAt(span: IntrinsicCircleTrim, like: IntrinsicCircleTrim): IntrinsicCircleTrim {
    const c = span.uvCurve;
    const piece = {
        type: 'surface-trim',
        hostFaceId: like.hostFaceId,
        uvCurve: { type: c.type, center: [c.center[0], c.center[1]], radius: c.radius, startAngle: c.startAngle, sweepAngle: c.sweepAngle },
        ...(like.offset !== undefined ? { offset: like.offset } : {}),
    } as IntrinsicCircleTrim;
    const host = surfaceTrimHostCache(like);
    if (host) bindSurfaceTrimHost(piece, host);
    return piece;
}

const offsetOf = (h: HalfEdge): number => (h.curve.type === 'surface-trim' ? h.curve.offset ?? 0 : 0);

/**
 * Cut the bump wall `wall`, one of whose rims was just split at `m`, along
 * the ruling through `m` (see the module header). Returns the new piece,
 * or `null` with the mesh untouched when `wall` is not such a wall or the
 * cut cannot be made (the caller then treats the wall as any other face
 * whose rail was split).
 * @internal
 */
export function cutBumpWallAt(mesh: HalfEdgeMesh, wall: Face, m: Vertex): Face | null {
    const s = wall.surface;
    if (s.kind !== 'ruled' || !isIntrinsicCircleTrim(s.railA.curve) || !isIntrinsicCircleTrim(s.railB.curve)) return null;
    const offA = offsetOf(s.railA);
    const loop = mesh.getFaceHalfEdges(wall, 'outer');
    if (loop.length !== 5) return null;
    const at = loop.findIndex((h) => h.vertex === m);
    if (at < 0) return null;
    const hin = loop[at], hout = loop[(at + 1) % loop.length];
    const ci = hin.curve, co = hout.curve;
    if (!isIntrinsicCircleTrim(ci) || !isIntrinsicCircleTrim(co) || offsetOf(hin) !== offsetOf(hout)) return null;
    const forward = ringPieceWalksForward(hin, mesh);
    if (forward === null) return null;
    // The ring angle at `m`, and the other rim's edge over it.
    const phi = forward ? ci.uvCurve.startAngle + ci.uvCurve.sweepAngle : ci.uvCurve.startAngle;
    const y = loop.find((h) => {
        const c = h.curve;
        if (h === hin || h === hout || !isIntrinsicCircleTrim(c) || offsetOf(h) === offsetOf(hin)) return false;
        const a = angleAlong(phi, c.uvCurve.startAngle, c.uvCurve.sweepAngle);
        const slack = PARAM_RESOLUTION * TAU;
        return a > slack && a < Math.abs(c.uvCurve.sweepAngle) - slack;
    });
    const yT = y?.twin;
    if (!y || !yT || !isIntrinsicCircleTrim(y.curve) || y.radialNext || yT.radialNext || !y.next || !yT.next) return null;
    // The other rim's two pieces take the split rim's two stretches.
    const yOutCurve = stretchAt(ci, y.curve); // pairs with `hin`
    const yInCurve = stretchAt(co, y.curve); // pairs with `hout`
    const q = pointsOf(yOutCurve, [forward ? 1 : 0], mesh)?.[0];
    if (!q) return null;
    const selfLoop = y.twin?.vertex === y.vertex;

    // Split the other rim at Q, as `splitEdge` splits an edge: Yo → Q → Yd.
    const Q = mesh.addVertex(q);
    const yNext = y.next, yTNext = yT.next;
    const yOut: HalfEdge = newHalfEdge({
        id: newEntityId(), vertex: y.vertex, twin: null, next: null, prev: null, rotationNext: null, radialNext: null,
        face: y.face, curve: yOutCurve,
        ...(y.tags ? { tags: y.tags } : {}), ...(y.hidden ? { hidden: true as const } : {}),
    });
    const yTOut: HalfEdge = newHalfEdge({
        id: newEntityId(), vertex: yT.vertex, twin: null, next: null, prev: null, rotationNext: null, radialNext: null,
        face: yT.face, curve: yInCurve,
        ...(yT.tags ? { tags: yT.tags } : {}), ...(yT.hidden ? { hidden: true as const } : {}),
    });
    for (const h of [yOut, yTOut]) {
        mesh.halfEdges.set(h.id, h);
        markCarried(h);
    }
    retargetEnd(y, Q);
    retargetEnd(yT, Q);
    linkTwins(y, yTOut);
    linkTwins(yT, yOut);
    y.curve = yInCurve;
    yT.curve = yOutCurve;
    // (On a self-loop the cap's ring is its own successor: Q → Yo then runs into Yd → Q.)
    linkNext(yT, yTOut);
    linkNext(yTOut, yTNext === yT ? yT : yTNext);
    if (selfLoop) y.curveForward = yT.curveForward = undefined;
    setOutgoing(Q, yOut);

    // The ruling M → Q, and the wall's loop cut along it.
    const { h1: up, h2: down } = mesh.createHalfEdgePair(m, Q);
    linkNext(hin, up);
    linkNext(up, yOut);
    linkNext(yOut, yNext);
    linkNext(y, down);
    linkNext(down, hout);
    const xIsA = offsetOf(hin) === offA;
    const piece = newFace({
        id: newEntityId(),
        outerLoop: down,
        innerLoops: [],
        surface: { kind: 'ruled', railA: xIsA ? hout : y, railB: xIsA ? y : hout },
        ...(wall.tags ? { tags: wall.tags } : {}),
        ...(wall.hidden ? { hidden: true as const } : {}),
        ...(wall.color ? { color: wall.color } : {}),
        ...(wall.semanticType ? { semanticType: wall.semanticType } : {}),
    });
    mesh.faces.set(piece.id, piece);
    markSplitFrom(piece, wall);
    const pieceLoop: HalfEdge[] = [];
    for (let h: HalfEdge | null = down; h && pieceLoop.length < 8; h = h.next) {
        pieceLoop.push(h);
        if (h.next === down) break;
    }
    setHalfEdgeFace(pieceLoop, piece);
    setHalfEdgeFace([up], wall);
    setOuterLoop(wall, hin);
    wall.surface = { kind: 'ruled', railA: xIsA ? hin : yOut, railB: xIsA ? yOut : hin };
    writeRingFromThreading([hin, hout, up, y, yOut, yT, yTOut]);

    for (const [h, a, b] of [[y, y.twin!.vertex, Q], [yT, yT.twin!.vertex, Q], [yOut, Q, yOut.vertex], [yTOut, Q, yTOut.vertex]] as const) {
        mesh.spatialIndex.remove(h.id);
        mesh.spatialIndex.insert({ id: h.id, position: a.position, type: 'edge', start: a.position, end: b.position });
    }
    mesh.reindexFace(wall);
    mesh.reindexFace(piece);
    if (yT.face) mesh.reindexFace(yT.face);
    return piece;
}
