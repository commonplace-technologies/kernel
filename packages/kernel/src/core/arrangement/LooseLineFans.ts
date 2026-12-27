/**
 * Copyright 2026 Commonplace Technologies, LLC
 * SPDX-License-Identifier: Apache-2.0
 */
import type { Face, HalfEdge, HalfEdgeMesh, Vertex } from '../half-edge/HalfEdgeMesh';
import { clearRingEntries } from '../half-edge/LinkSplice';
import { collectVertexFans, edgeStoresRadialRing } from '../half-edge/RadialRingCore';
import { resortFan } from '../half-edge/VertexFanSort';
import { collectVertexRing, isDetachedWire, removeFromRing, threadVertexFromRing, writeFanOrder } from '../half-edge/VertexRing';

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

/**
 * Before the loop `loop` of a new face is threaded: at a corner where the
 * loop's two edges stand in two fans of the vertex, a loose line of the loop
 * leaves its fan for the other edge's (`resortFan`), so that the loop can
 * run on from one to the other there. A loose line lying in the plane in a
 * sector no face takes stands in the ring of the fan on either side of the
 * plane, and was put in one of them when it was drawn. Call it once the
 * loop's halves have the new face. `ofPlane`: whether a face lies in the
 * new face's plane. Returns what puts the lines back.
 * @internal
 */
export function joinLoopFans(mesh: HalfEdgeMesh, loop: readonly HalfEdge[], loose: ReadonlySet<HalfEdge>, ofPlane: (face: Face) => boolean): () => void {
    const bound = mesh.loopWalkBound();
    const moved: { v: Vertex; from: HalfEdge[]; to: HalfEdge[] }[] = [];
    for (const h of loop) {
        const v = h.vertex;
        const n = loop.find((x) => x.twin!.vertex === v);
        if (!n || n === h.twin) continue;
        const fans = collectVertexFans(v, bound, SITE);
        if (fans.length < 2) continue;
        const a = fans.findIndex((f) => f.includes(h.twin!)), b = fans.findIndex((f) => f.includes(n));
        if (a < 0 || b < 0 || a === b) continue;
        // (A line of one use only, the other edge not loose: it takes that edge's fan.)
        const w = loose.has(n) && !loose.has(h) ? n : loose.has(h) && !loose.has(n) ? h.twin! : null;
        if (!w || edgeStoresRadialRing(w)) continue;
        // (Only where a face of the plane lies across the other edge: the
        // plane's faces go on round the corner in that fan.)
        const across = (w === n ? h : n).twin!.face;
        if (!across || !ofPlane(across)) continue;
        const [from, to] = w === n ? [fans[b], fans[a]] : [fans[a], fans[b]];
        moved.push({ v, from, to });
        removeFromRing(w);
        clearRingEntries(w);
        resortFan(mesh, v, [...to, w]);
    }
    return () => {
        // (Each fan's ring as it was, and the threading through it.)
        for (const { v, from, to } of moved.reverse()) {
            for (const fan of [from, to]) {
                writeFanOrder(fan.slice().reverse(), new Set(fan.filter(isDetachedWire)));
                threadVertexFromRing(v, bound, SITE, fan[0]);
            }
        }
    };
}
