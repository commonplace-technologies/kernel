/**
 * Where a joined seam's vertex lies (ADR-118 slice 3, step 3 "Sew"). The
 * sew merges B's end of a seam into A's vertex there, and the result keeps
 * A's position. The two imprints solved that point apart: one side may
 * have it as a corner of its own loops, on the edge it split, and the
 * other as the end of a cut curve that stops inside a face, solved only
 * to the solver's reach. A box's bottom cut across a torus wall near its
 * lowest circle meets the wall at a grazing angle, and the cut curve's end
 * at the wall's patch boundary came out 3e-9 past it: with the box as A,
 * the result's vertex lay off the wall's patch by more than validator
 * rule 27 allows, and the intersection was refused in that order only
 * (fuzz hunt 4293349a53). The vertex now takes whichever of the two
 * positions lies nearer every kept face at it, on both sides.
 * @see ADR-118
 * @internal
 */
import type { Vector3 } from '../math/linear';
import type { Face, HalfEdge, HalfEdgeMesh, Vertex } from '../half-edge/HalfEdgeMesh';
import { hostOf, type Host } from '../half-edge/Imprint';
import { projectToRailPair } from '../math/RailPairEval';
import { projectNearPole } from '../half-edge/TrimmedPatchProjection';
import { SEAM_POINT_NOISE_REL } from '../math/tolerances/halfEdge';
import { originOf } from './ExactBooleanSeams';

/** Distance from `p` to the face's surface (a patch's, in its domain). */
function gapTo(host: Host, p: Vector3): number {
    if (host.kind === 'flat') {
        const pl = host.model!.plane!;
        return Math.abs(pl.n.dot(p) - pl.d);
    }
    if (host.kind === 'grid') return projectNearPole(host.grid!.patch, p, 0).dist;
    return projectToRailPair(host.rails!, p).dist;
}

/**
 * Move each of A's seam vertices that B's ends merge into onto the
 * position, A's own or one of those B ends', that lies nearest the
 * surfaces of every kept face at it (the largest of its distances to
 * them, smallest). A's curves ending there are left to the caller to
 * put back on it. Returns the vertices moved.
 * @internal
 */
export function seamVerticesOntoBothSides(
    vmap: ReadonlyMap<Vertex, Vertex>,
    ca: HalfEdgeMesh,
    cb: HalfEdgeMesh,
    halves: readonly HalfEdge[],
    diagonal: number,
): Set<Vertex> {
    const moved = new Set<Vertex>();
    const noise = SEAM_POINT_NOISE_REL * diagonal;
    const ends = new Map<Vertex, Vertex[]>();
    for (const [vb, va] of vmap) {
        if (vb.position.distanceTo(va.position) <= noise) continue;
        const list = ends.get(va);
        if (list) list.push(vb); else ends.set(va, [vb]);
    }
    if (ends.size === 0) return moved;
    // The kept faces at each vertex, on its own side.
    const facesAt = new Map<Vertex, Set<Face>>();
    const add = (v: Vertex, f: Face | null) => {
        if (!f) return;
        const s = facesAt.get(v);
        if (s) s.add(f); else facesAt.set(v, new Set([f]));
    };
    for (const h of halves) { add(h.vertex, h.face); add(originOf(h), h.face); }
    const hosts = new Map<Face, Host | null>();
    const hostIn = (f: Face): Host | null => {
        if (hosts.has(f)) return hosts.get(f)!;
        const mesh = ca.faces.get(f.id) === f ? ca : cb.faces.get(f.id) === f ? cb : null;
        const h = mesh ? hostOf(mesh, f) : null;
        const out = typeof h === 'string' ? null : h;
        hosts.set(f, out);
        return out;
    };
    for (const [va, vbs] of ends) {
        const faces: Array<Host> = [];
        for (const v of [va, ...vbs]) {
            for (const f of facesAt.get(v) ?? []) {
                const host = hostIn(f);
                if (host) faces.push(host);
            }
        }
        if (faces.length === 0) continue;
        const worst = (p: Vector3): number => {
            let w = 0;
            for (const host of faces) w = Math.max(w, gapTo(host, p));
            return w;
        };
        let best = va.position, bestGap = worst(va.position);
        for (const vb of vbs) {
            const g = worst(vb.position);
            if (g < 0.5 * bestGap) { best = vb.position; bestGap = g; }
        }
        if (best !== va.position) { va.position.copy(best); moved.add(va); }
    }
    return moved;
}
