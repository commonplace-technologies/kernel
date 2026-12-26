/**
 * Copyright 2026 Commonplace Technologies, LLC
 * SPDX-License-Identifier: Apache-2.0
 */
import { Vector3 } from '../math/linear';
import * as libm from '../math/fdlibm';
import { ANGULAR_RESOLUTION } from '../math/tolerances/basis';
import type { ArcCurve } from './EdgeCurve';
import { outgoingEdgeDirection } from './FanGeometry';
import { pointOnArc } from '../math/ArcMath';
import { densifiedLoop, vectorArea2 } from './FaceRegionLoop';
import { faceRegionWires, flatFaceNormal } from './FaceRegion';
import type { Face, HalfEdge, HalfEdgeMesh, Vertex } from './HalfEdgeMesh';
import { collectVertexRing, isDetachedWire, writeFanOrder } from './VertexRing';

const SITE = 'turnLooseRingsToFace';

/**
 * Before a flat `face` is split by region (along a line between `ends`):
 * where only loose lines meet, their ring has no side of its own, and was
 * sorted about the plane either way. The region is traced from ring to
 * ring, so each such corner of the loose lines lying in `face` is turned to
 * run about the face's normal, as the corners on its outline do. One that
 * ran the other way sent the trace into a part the line closes, and the
 * part was read as a hole.
 * @internal
 */
export function turnLooseRingsToFace(mesh: HalfEdgeMesh, face: Face, ends: readonly Vertex[] = []): void {
    const normal = flatFaceNormal(mesh, face);
    if (!normal) return;
    const seen = new Set<Vertex>(ends);
    for (const w of faceRegionWires(mesh, face)) seen.add(w.vertex);
    // (A set grows as it is walked: every loose line reached from those.)
    for (const v of seen) {
        for (const h of turnLooseRing(mesh, v, normal)) seen.add(h.vertex);
    }
}

/** Turn the ring at `v` to run about `normal`, where only loose lines meet. Returns those lines. */
function turnLooseRing(mesh: HalfEdgeMesh, v: Vertex, normal: Vector3): HalfEdge[] {
    const ring = v.halfEdge ? collectVertexRing(v, mesh.loopWalkBound(), SITE) : [];
    if (ring.some((h) => !isDetachedWire(h))) return [];
    if (runsAgainst(mesh, ring, v, normal)) writeFanOrder(ring, new Set(ring));
    return ring;
}

/**
 * Before the lens between the loose edge `chord` and `curve`, drawn from its
 * start to its end, gets a face by splicing the curve in beside it: the
 * rings at its two ends are turned to run about the face's normal. The
 * curve stood on the wrong side of the edge in a ring that ran the other way.
 * @internal
 */
export function turnLooseRingsToLens(mesh: HalfEdgeMesh, chord: HalfEdge, curve: ArcCurve): void {
    const back = densifiedLoop(mesh, [chord.twin!]);
    const normal = vectorArea2([...[0, 1, 2, 3].map((k) => pointOnArc(curve, k / 4)), ...back]);
    if (normal.lengthSq() === 0) return;
    normal.normalize();
    for (const v of [chord.twin!.vertex, chord.vertex]) turnLooseRing(mesh, v, normal);
}

/** Whether the lines of `ring` lying in the plane square to `normal` at `v` follow each other counterclockwise about it (the ring of a face's corner runs clockwise). */
function runsAgainst(mesh: HalfEdgeMesh, ring: readonly HalfEdge[], v: Vertex, normal: Vector3): boolean {
    let u: Vector3 | null = null;
    const angles: number[] = [];
    for (const h of ring) {
        const t = outgoingEdgeDirection(mesh, v, h);
        if (t.lengthSq() === 0 || Math.abs(t.normalize().dot(normal)) > ANGULAR_RESOLUTION) continue;
        u ??= t;
        angles.push(libm.atan2(new Vector3().crossVectors(u, t).dot(normal), u.dot(t)));
    }
    if (angles.length < 3) return false;
    // Counterclockwise all the way round, the angle falls back once.
    return angles.filter((x, i) => angles[(i + 1) % angles.length] < x).length === 1;
}
