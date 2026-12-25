/**
 * Copyright 2026 Commonplace Technologies, LLC
 * SPDX-License-Identifier: Apache-2.0
 */
import { Vector3 } from '../math/linear';
import * as libm from '../math/fdlibm';
import { ANGULAR_RESOLUTION } from '../math/tolerances/basis';
import { curveTangentLeaving } from './CurvedEdgeGeometry';
import { faceRegionWires, flatFaceNormal } from './FaceRegion';
import type { Face, HalfEdge, HalfEdgeMesh, Vertex } from './HalfEdgeMesh';
import { collectVertexRing, isDetachedWire, writeFanOrder } from './VertexRing';

const SITE = 'turnLooseRingsToFace';

/**
 * Before a flat `face` is split by region along a line from `a` to `b`:
 * where only loose lines meet, their ring has no side of its own, and was
 * sorted about the plane either way. The region is traced from ring to
 * ring, so each such corner of the loose lines lying in `face` is turned to
 * run about the face's normal, as the corners on its outline do. One that
 * ran the other way sent the trace into a part the line closes, and the
 * part was read as a hole.
 * @internal
 */
export function turnLooseRingsToFace(mesh: HalfEdgeMesh, face: Face, a: Vertex, b: Vertex): void {
    const normal = flatFaceNormal(mesh, face);
    if (!normal) return;
    const seen = new Set<Vertex>([a, b]);
    for (const w of faceRegionWires(mesh, face)) seen.add(w.vertex);
    // (A set grows as it is walked: every loose line reached from those.)
    for (const v of seen) {
        const ring = v.halfEdge ? collectVertexRing(v, mesh.loopWalkBound(), SITE) : [];
        if (ring.some((h) => !isDetachedWire(h))) continue;
        for (const h of ring) seen.add(h.vertex);
        if (runsAgainst(mesh, ring, v, normal)) writeFanOrder(ring, new Set(ring));
    }
}

/** Whether the lines of `ring` lying in the plane square to `normal` at `v` follow each other counterclockwise about it (the ring of a face's corner runs clockwise). */
function runsAgainst(mesh: HalfEdgeMesh, ring: readonly HalfEdge[], v: Vertex, normal: Vector3): boolean {
    let u: Vector3 | null = null;
    const angles: number[] = [];
    for (const h of ring) {
        const t = h.curve.type === 'line' ? h.vertex.position.clone().sub(v.position) : curveTangentLeaving(h.curve, v.position, mesh);
        if (!t || t.lengthSq() === 0 || Math.abs(t.normalize().dot(normal)) > ANGULAR_RESOLUTION) continue;
        u ??= t;
        angles.push(libm.atan2(new Vector3().crossVectors(u, t).dot(normal), u.dot(t)));
    }
    if (angles.length < 3) return false;
    // Counterclockwise all the way round, the angle falls back once.
    return angles.filter((x, i) => angles[(i + 1) % angles.length] < x).length === 1;
}
