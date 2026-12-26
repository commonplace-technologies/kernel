/**
 * Copyright 2026 Commonplace Technologies, LLC
 * SPDX-License-Identifier: Apache-2.0
 */
import type { HalfEdge, HalfEdgeMesh } from '../half-edge/HalfEdgeMesh';
import { clearRingEntries } from '../half-edge/LinkSplice';
import { collectVertexFans } from '../half-edge/RadialRingCore';
import { collectVertexRing, isDetachedWire, removeFromRing } from '../half-edge/VertexRing';

const SITE = 'arrangementFaceSync/reconcile';

/**
 * Before the loops `cycles` of a plane are threaded: a loose line of the
 * plane standing in the ring of another fan of its corner than the one it is
 * threaded into (among the edges of a sheet there, or of another of the
 * plane's faces that shares the corner) leaves that ring. Threaded from
 * there, the two rings would run into each other. `planeIds`: the plane's
 * half-edges as they were. `keeps`: a half whose corner the plan writes whole.
 * @internal
 */
export function leaveOtherFans(
    mesh: HalfEdgeMesh, cycles: readonly (readonly HalfEdge[])[], planeIds: { has(id: string): boolean }, keeps: (h: HalfEdge) => boolean,
): void {
    const bound = mesh.loopWalkBound();
    for (const cycle of cycles) {
        cycle.forEach((h, i) => {
            if (!isDetachedWire(h) || !h.rotationNext || keeps(h)) return;
            const ring = collectVertexRing(h.twin!.vertex, bound, SITE, h);
            const fan = ring.filter((x) => !isDetachedWire(x));
            if (fan.length === 0) return;
            // The edge it is threaded after: in its own ring, it stays.
            const before = cycle[(i + cycle.length - 1) % cycle.length].twin!;
            if (fan.some((x) => planeIds.has(x.id)) && (isDetachedWire(before) || !before.rotationNext || ring.includes(before))) return;
            // (Only where the plane has a fan there that the other is linked to.)
            if (!collectVertexFans(h.twin!.vertex, bound, SITE).flat().some((x) => !isDetachedWire(x) && planeIds.has(x.id))) return;
            removeFromRing(h);
            clearRingEntries(h);
        });
    }
}
