/**
 * A point where two shells of a result touch, and nothing else, is kept
 * as two points (ADR-034 property 4 as decided 2026-12-09: a point touch
 * is kept and never shared between solids).
 *
 * A Boolean whose solids are tangent at a point (a rod lying inside a
 * post and grazing its wall, less the post: OpenCASCADE's `boptuc`
 * ZE7–ZF1) imprints that point on both, and the sew leaves one vertex
 * there with a fan of faces from each piece. Two boxes united corner to
 * corner never reach that state: their corners are two vertices from the
 * start, and the result is two solids touching at a point. This gives the
 * tangent result the same form: each shell at the vertex gets a vertex of
 * its own, at the same position, so every shell is a 2-manifold again.
 *
 * A vertex whose fans all lie in ONE shell (a tunnel grazing the wall it
 * runs through) is left as it is: a solid touching itself at a point is
 * kept pinched (rule 14 counts it on its cover).
 *
 * Shells are the connected components of the half-edges under `next`,
 * `twin` and `radialNext` (a union-find, Tarjan's disjoint-set forest with
 * path compression): two shells joined on an edge (ADR-110) are one
 * component, and their pinches stay. O(H α(H)).
 */

import type { HalfEdge, HalfEdgeMesh, Vertex } from './HalfEdgeMesh';
import { pinchedVertices } from './PinchedVertices';
import { retargetEnd, setOutgoing } from './LinkSplice';

/** The component of every half-edge of `mesh`. */
function componentsOf(mesh: HalfEdgeMesh): Map<HalfEdge, HalfEdge> {
    const parent = new Map<HalfEdge, HalfEdge>();
    const find = (h: HalfEdge): HalfEdge => {
        let r = h;
        while (parent.get(r) !== r) r = parent.get(r)!;
        let x = h;
        while (x !== r) { const n = parent.get(x)!; parent.set(x, r); x = n; }
        return r;
    };
    const join = (x: HalfEdge, y: HalfEdge | null | undefined): void => {
        if (!y || !parent.has(y)) return;
        const rx = find(x), ry = find(y);
        if (rx !== ry) parent.set(rx, ry);
    };
    for (const h of mesh.halfEdges.values()) parent.set(h, h);
    for (const h of mesh.halfEdges.values()) { join(h, h.next); join(h, h.twin); join(h, h.radialNext); }
    const out = new Map<HalfEdge, HalfEdge>();
    for (const h of mesh.halfEdges.values()) out.set(h, find(h));
    return out;
}

/**
 * Split every pinched vertex of `mesh` whose fans lie in more than one
 * shell: the shell of `v.halfEdge` keeps `v`, each other shell gets a new
 * vertex at the same position (with `v`'s own tolerance). Returns the
 * number of vertices added. Mutates `mesh`; never throws.
 * @internal
 */
export function splitPinchBetweenShells(mesh: HalfEdgeMesh): number {
    const pinched = pinchedVertices(mesh);
    if (pinched.length === 0) return 0;
    const comp = componentsOf(mesh);
    const outgoing = new Map<Vertex, HalfEdge[]>();
    const at = new Set<Vertex>(pinched);
    for (const h of mesh.halfEdges.values()) {
        const from = h.twin?.vertex;
        if (from && at.has(from)) {
            const list = outgoing.get(from);
            if (list) list.push(h); else outgoing.set(from, [h]);
        }
    }
    let added = 0;
    for (const v of pinched) {
        const keep = v.halfEdge ? comp.get(v.halfEdge) : undefined;
        const byShell = new Map<HalfEdge, HalfEdge[]>();
        for (const h of outgoing.get(v) ?? []) {
            const c = comp.get(h)!;
            if (c === keep) continue;
            const list = byShell.get(c);
            if (list) list.push(h); else byShell.set(c, [h]);
        }
        for (const halves of byShell.values()) {
            const w = mesh.addVertex(v.position);
            if (v.tol !== undefined) w.tol = v.tol;
            for (const h of halves) retargetEnd(h.twin!, w);
            setOutgoing(w, halves[0]);
            added++;
        }
    }
    return added;
}

/**
 * The shell each vertex of the sewn halves lies in: halves joined by their
 * loops and their twins, as an index per vertex (the exact Boolean's sew).
 * @internal
 */
export function shellOfVertex(halves: readonly HalfEdge[]): Map<Vertex, number> {
    const parent = new Map<HalfEdge, HalfEdge>();
    const find = (h: HalfEdge): HalfEdge => {
        let r = h;
        while (parent.get(r) !== r) r = parent.get(r)!;
        let x = h;
        while (x !== r) { const n = parent.get(x)!; parent.set(x, r); x = n; }
        return r;
    };
    const join = (x: HalfEdge, y: HalfEdge | null): void => {
        if (!y || !parent.has(y)) return;
        const rx = find(x), ry = find(y);
        if (rx !== ry) parent.set(rx, ry);
    };
    for (const h of halves) parent.set(h, h);
    for (const h of halves) { join(h, h.next); join(h, h.twin); }
    const roots = new Map<HalfEdge, number>();
    const out = new Map<Vertex, number>();
    for (const h of halves) {
        const r = find(h);
        if (!roots.has(r)) roots.set(r, roots.size);
        out.set(h.vertex, roots.get(r)!);
    }
    return out;
}
