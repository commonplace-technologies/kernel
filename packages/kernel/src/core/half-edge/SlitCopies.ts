/**
 * Where two faces cross, the line they cross along can be kept as two
 * copies:
 *
 * - where it divides one and stops inside the other (decision 2026-11-28,
 *   "share one line, re-split later"; `SharedLines.ts`): an edge between
 *   two pieces of the divided face, and a detached wire lying in the
 *   other face, a slit;
 * - where it divides both but the join would re-pair a closed shell's
 *   faces with a sheet's (`addEdgeUse` refuses to open the shell): two
 *   coincident edges, each between two pieces of one face.
 *
 * Combinatorially the faces of one copy then meet only each other along
 * the line, though the other face passes between them. Validator rule
 * 30's face-side walk reads the line as one there
 * (`RadialEdgeOps.faceSideWalk`), so a sheet that leaves a solid through
 * its faces does not join the solid's inside to its outside.
 * @internal
 */
import type { Face, HalfEdge, HalfEdgeMesh } from './HalfEdgeMesh';
import { faceHoldingWire } from './FaceRegion';
import { isDetachedWire } from './VertexRing';
import { activeWeldTolerance } from './Cutter';
import { edgeFrame, frontNormalNear, memberAngles, memberSign, memberTangent } from './RadialAngles';
import { TOLERANCES } from '../math/KernelTolerances';
import { collectRadialRing } from './RadialRingCore';

/**
 * Every straight edge with one use (a face on each half, no stored radial
 * ring) that runs along a straight detached wire lying in a face and
 * shares an end with it, keyed by both its halves: the face the wire lies
 * in.
 * @internal
 */
function slitHosts(mesh: HalfEdgeMesh): Map<HalfEdge, Face> {
    const out = new Map<HalfEdge, Face>();
    const slits: { w: HalfEdge; host: Face }[] = [];
    for (const h of mesh.halfEdges.values()) {
        if (!h.twin || h.id > h.twin.id || h.curve.type !== 'line' || !isDetachedWire(h)) continue;
        const host = faceHoldingWire(mesh, h);
        if (host) slits.push({ w: h, host });
    }
    if (slits.length === 0) return out;
    const tol = activeWeldTolerance();
    for (const g of mesh.halfEdges.values()) {
        const t = g.twin;
        if (!t || !g.face || !t.face || g.radialNext || t.radialNext || g.curve.type !== 'line') continue;
        const a = t.vertex.position, b = g.vertex.position;
        for (const { w, host } of slits) {
            if (host === g.face || host === t.face) continue;
            const p = w.twin!.vertex.position, q = w.vertex.position;
            const along = a.distanceTo(p) <= tol && b.distanceTo(q) <= tol;
            const against = a.distanceTo(q) <= tol && b.distanceTo(p) <= tol;
            if (!along && !against) continue;
            // The two copies of one crossing meet where it leaves the
            // host's outline; each has its own tip at the other end. Copies
            // that share no end are two lines (a crossing not imprinted).
            const ends = [t.vertex, g.vertex];
            if (!ends.includes(w.vertex) && !ends.includes(w.twin!.vertex)) continue;
            out.set(g, host);
            out.set(t, host);
            break;
        }
    }
    return out;
}

/**
 * Both sides of each face of the one-use edge `ring` join (`join`) the
 * side of `host` (the face a slit along the edge lies in) that the face
 * lies on. `false` when there is no such host in the same component, or a
 * side cannot be read.
 * @internal
 */
function joinAcrossSlit(
    mesh: HalfEdgeMesh,
    ring: readonly HalfEdge[],
    host: Face | undefined,
    join: (f: Face, front: boolean, g: Face, gFront: boolean) => void,
    componentOf: (f: Face) => object,
): boolean {
    if (!host || ring[1] !== ring[0].twin || !ring[0].face || !ring[1].face) return false;
    if (componentOf(host) !== componentOf(ring[0].face) || componentOf(host) !== componentOf(ring[1].face)) return false;
    const frame = edgeFrame(mesh, ring[0]);
    const n = frame ? frontNormalNear(mesh, host, frame.p) : null;
    if (!frame || !n) return false;
    const on: boolean[] = [];
    for (const m of ring) {
        const t = memberTangent(mesh, m, ring[0], frame);
        const s = t ? t.dot(n) : 0;
        if (Math.abs(s) <= TOLERANCES.sinThetaDegeneracy) return false;
        on.push(s > 0);
    }
    ring.forEach((m, i) => {
        join(m.face!, true, host, on[i]);
        join(m.face!, false, host, on[i]);
    });
    return true;
}

/**
 * The face-bearing halves of straight edges that run between the same two
 * points, in groups of two edges or more: both halves of an edge with one
 * use (a face on each half, no stored radial ring), and every member of an
 * edge's stored ring (a sheet joined to one copy of a line a solid touches
 * itself along: fuzz hunt 2f572970a6).
 * @internal
 */
function coincidentCopyGroups(mesh: HalfEdgeMesh): HalfEdge[][] {
    const q = 4 * activeWeldTolerance();
    const cell = (x: number) => Math.round(x / q);
    const key = (h: HalfEdge): string => {
        const a = h.twin!.vertex.position, b = h.vertex.position;
        const ka = `${cell(a.x)},${cell(a.y)},${cell(a.z)}`, kb = `${cell(b.x)},${cell(b.y)},${cell(b.z)}`;
        return ka < kb ? `${ka}|${kb}` : `${kb}|${ka}`;
    };
    const byKey = new Map<string, HalfEdge[][]>();
    const seen = new Set<HalfEdge>();
    const bound = mesh.loopWalkBound();
    for (const h of mesh.halfEdges.values()) {
        const t = h.twin;
        if (!t || seen.has(h) || h.curve.type !== 'line') continue;
        let members: HalfEdge[];
        if (h.radialNext || t.radialNext) {
            try {
                members = collectRadialRing(h, bound, 'coincidentCopyGroups').filter((m) => m.face);
            } catch {
                continue;
            }
            for (const m of members) { seen.add(m); if (m.twin) seen.add(m.twin); }
        } else {
            seen.add(h).add(t);
            if (!h.face || !t.face) continue;
            members = [h, t];
        }
        if (members.length === 0) continue;
        const k = key(h);
        const list = byKey.get(k);
        if (list) list.push(members); else byKey.set(k, [members]);
    }
    const out: HalfEdge[][] = [];
    for (const edges of byKey.values()) if (edges.length >= 2) out.push(edges.flat());
    return out;
}

/**
 * Join (`join`) the sides of the faces of one group of
 * {@link coincidentCopyGroups} that face each other round the line: in
 * order of angle about the first member (`memberAngles`), the side of each
 * member facing increasing angle with the side of the next facing back.
 * `false` when an angle cannot be read.
 * @internal
 */
function joinCoincidentCopies(
    mesh: HalfEdgeMesh, members: readonly HalfEdge[], join: (f: Face, front: boolean, g: Face, gFront: boolean) => void,
): boolean {
    // Angles, signs and the turn sense all about `members[0]`'s direction.
    const frame = edgeFrame(mesh, members[0]);
    const angles = frame ? memberAngles(mesh, members) : null;
    if (!frame || !angles) return false;
    const order = members.map((_, i) => i).sort((i, j) => angles[i] - angles[j]);
    const signs = members.map((m) => memberSign(mesh, m, members[0], frame));
    const k = order.length;
    for (let i = 0; i < k; i++) {
        const a = order[i], b = order[(i + 1) % k];
        join(members[a].face!, signs[a] === 1, members[b].face!, signs[b] !== 1);
    }
    return true;
}

/**
 * Join (`join`) the face sides that meet across each line kept as two
 * copies: the members of each group of {@link coincidentCopyGroups} in
 * one component (`componentOf`), and each one-use edge along a slit of
 * {@link slitHosts} in the same component. `ringOf` maps a half-edge to
 * its edge's face-bearing members; returns the rings so read, which the
 * caller's walk skips.
 * @internal
 */
export function joinLineCopies(
    mesh: HalfEdgeMesh,
    ringOf: ReadonlyMap<HalfEdge, HalfEdge[]>,
    componentOf: (f: Face) => object,
    join: (f: Face, front: boolean, g: Face, gFront: boolean) => void,
): Set<HalfEdge[]> {
    const done = new Set<HalfEdge[]>();
    // Copies count only within one component (a copy laid exactly on a
    // model is a model of its own).
    const byComponent = coincidentCopyGroups(mesh).flatMap((g) => {
        const parts = new Map<object, HalfEdge[]>();
        for (const m of g) {
            const r = componentOf(m.face!);
            const part = parts.get(r);
            if (part) part.push(m); else parts.set(r, [m]);
        }
        return [...parts.values()].filter((p) => p.length >= 4);
    });
    for (const group of byComponent) {
        if (!joinCoincidentCopies(mesh, group, join)) continue;
        for (const m of group) {
            const r = ringOf.get(m);
            if (r) done.add(r);
        }
    }
    const slits = slitHosts(mesh);
    for (const [h, host] of slits) {
        const ring = ringOf.get(h);
        if (!ring || done.has(ring) || ring.length !== 2) continue;
        if (joinAcrossSlit(mesh, ring, host, join, componentOf)) done.add(ring);
    }
    return done;
}
