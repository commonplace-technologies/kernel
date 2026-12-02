/**
 * How far a closed band can slide (DeepCAD 0092-00926715, corpus).
 *
 * A band closed round its axis by its own seam (a hole's wall, a boss)
 * has one way to be pushed: its slide (`slideFace`), the rims growing
 * or shrinking with it. It has no carve to fall back on, since its
 * outline runs up the seam and back and so bounds no area to sweep.
 * When the slide comes out invalid, the band's rim has run into another
 * loop of a face it bounds (a hole grown through the side of its plate,
 * or into a pocket beside it). That is a distance too far, as an edge
 * shrinking to nothing is, and this finds how far the slide can go.
 */

import type { Face, HalfEdge, HalfEdgeMesh, Vertex } from './HalfEdgeMesh';
import { applyPlaneMove, type PlaneMovePlan } from './PlaneResolve';
import { openEditCheck, validateScope, type ValidationScope } from './ScopedValidation';

/** Halvings {@link closedBandReach} takes: the reach to 2⁻²⁰ of the distance asked for. */
const REACH_HALVINGS = 20;

/** A face whose own seam runs through it: a band closed round its axis. */
function isClosedBand(mesh: HalfEdgeMesh, face: Face): boolean {
    return mesh.getFaceHalfEdges(face).some((h) => h.twin?.face === face);
}

/**
 * How far along `distance` the slide `plan` keeps the mesh valid, when
 * `face` is a closed band: found by halving, to {@link REACH_HALVINGS}
 * steps. 0 when `face` is not a closed band, or no part of the slide is
 * valid. The mesh is left as it was.
 *
 * The halving asks only the rules about what the slide moves
 * ({@link moveScope}): the slide keeps the topology, so the rules over
 * the whole solid (the Euler–Poincaré count, the signed volume) are not
 * what it runs into, and they cost a tessellation of the whole solid
 * each time. The reach found is then checked once as the slide itself is
 * (`openEditCheck`). Should that check refuse it, the halving runs again
 * with the whole check at every step, as it always did.
 * @internal
 */
export function closedBandReach(
    mesh: HalfEdgeMesh,
    face: Face,
    plan: PlaneMovePlan,
    distance: number,
    expectClosed: boolean,
): number {
    if (!isClosedBand(mesh, face)) return 0;
    const scope = moveScope(mesh, plan);
    const near = halve(distance, (t) => validAt(plan, t, () => validateScope(mesh, scope)));
    // Every step refused by the moved part alone is refused by the whole check too.
    if (near === 0) return 0;
    const whole = (t: number): boolean => {
        const check = openEditCheck(mesh);
        return validAt(plan, t, () => check.validate('+1', expectClosed ? { expectClosed: true } : undefined));
    };
    return whole(near) ? near : halve(distance, whole);
}

/** The largest `t` in (0, `distance`) that `valid` accepts, by {@link REACH_HALVINGS} halvings; 0 for none. */
function halve(distance: number, valid: (t: number) => boolean): number {
    let ok = 0;
    let bad = distance;
    for (let i = 0; i < REACH_HALVINGS; i++) {
        const t = (ok + bad) / 2;
        if (valid(t)) ok = t;
        else bad = t;
    }
    return ok;
}

/** Whether the mesh, with `plan` applied at `t`, has no `violations`; the slide is undone after. */
function validAt(plan: PlaneMovePlan, t: number, violations: () => string[]): boolean {
    applyPlaneMove(plan, t);
    try {
        return violations().length === 0;
    } finally {
        applyPlaneMove(plan, 0);
    }
}

/**
 * What a plane move writes, and its neighbors, as `scopeOf` closes an
 * edit's writes: each moved vertex and the half-edges of its ring (and
 * their twins), each arc it carries, each face it touches or re-derives
 * the surface of, and every loop of each of those faces.
 */
function moveScope(mesh: HalfEdgeMesh, plan: PlaneMovePlan): ValidationScope {
    const vertices = new Set<Vertex>();
    const halfEdges = new Set<HalfEdge>();
    const faces = new Set<Face>(plan.touchedFaces);
    const addEdge = (h: HalfEdge | null | undefined): void => {
        if (!h || halfEdges.has(h)) return;
        halfEdges.add(h);
        vertices.add(h.vertex);
        if (h.face) faces.add(h.face);
    };
    const bound = mesh.halfEdges.size + 1;
    for (const { vertex } of plan.vertices) {
        vertices.add(vertex);
        const first = vertex.halfEdge;
        let r: HalfEdge | null = first;
        let steps = 0;
        while (r && steps++ < bound) {
            addEdge(r);
            addEdge(r.twin);
            r = r.rotationNext;
            if (r === first) break;
        }
    }
    for (const arc of plan.arcs) {
        addEdge(arc.halfEdge);
        addEdge(arc.halfEdge.twin);
    }
    for (const s of plan.surfaces ?? []) faces.add(s.face);
    for (const f of faces) {
        for (const root of [f.outerLoop, ...f.innerLoops]) {
            let h: HalfEdge | null = root;
            let steps = 0;
            while (h && steps++ < bound) {
                halfEdges.add(h);
                vertices.add(h.vertex);
                h = h.next;
                if (h === root) break;
            }
        }
    }
    return { vertices, halfEdges, faces };
}
