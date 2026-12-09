/**
 * A tangent developable laid flat through its development, edge by edge.
 *
 * The development (`tangentDevelopmentMap`) is integrated to high order
 * from the directrix, and is a map: any point of the surface has its
 * page point. So the face goes onto the page as every other exact piece
 * does: each boundary half-edge sampled within the pattern's chord
 * budget, each sample read back to its `(t, s)` on the surface and mapped
 * to the page. The piece then has its edges' runs (a net hinges on them)
 * and its holes, and its outline is the face's to the chord budget, not a
 * fixed handful of rail samples.
 * @module
 */
import { Vector2, type Vector3 } from '../math/linear';
import type { Face, HalfEdge, HalfEdgeMesh } from '../half-edge/HalfEdgeMesh';
import { faceSurfaceToMathSurface, isTangentDevelopable } from '../half-edge/FaceSurface';
import { tessellateHalfEdge } from '../half-edge/EdgeTessellation';
import { MAX_BOUNDARY_WALK_STEPS } from '../half-edge/FaceBounds';
import { RESIDUAL_REL } from '../math/ScaleRelativeTolerance';
import { tangentDevelopmentMap, type TangentDevelopmentMap } from '../math/TangentDevelopableUnfold';

/** Rulings drawn across the piece, as guides. */
const GUIDE_RULINGS = 17;

/**
 * A tangent developable's piece: its loops, edge runs, corner anchors
 * and guide rulings on the page.
 * @internal
 */
export interface TangentDevelopablePage {
    loops: Vector2[][];
    edgePaths: Map<string, Vector2[]>;
    anchors: Map<string, Vector2>;
    rulings: [Vector2, Vector2][];
}

/**
 * Lay `face` (a tangent developable) onto the page through its
 * development, its boundary sampled within `deviation`. `null` when the
 * face is not one, its directrix is degenerate, or a boundary sample is
 * off the surface by more than `deviation` (no `(t, s)` to put it at).
 *
 * The page is turned so the face reads from its front: its outer loop
 * runs counter-clockwise, as a planar piece's does.
 * @internal
 */
export function developTangentDevelopableFace(
    mesh: HalfEdgeMesh,
    face: Face,
    deviation: number,
): TangentDevelopablePage | null {
    if (!isTangentDevelopable(face.surface) || !face.outerLoop) return null;
    const surface = faceSurfaceToMathSurface(face.surface);
    let map: TangentDevelopmentMap;
    try {
        map = tangentDevelopmentMap(surface);
    } catch {
        return null;
    }
    const toPage = (p: Vector3): Vector2 | null => {
        const r = map.paramOf(p);
        return r && r.dist <= deviation ? map.at(r.t, r.s) : null;
    };

    const edgePaths = new Map<string, Vector2[]>();
    const loops: Vector2[][] = [];
    for (const start of [face.outerLoop, ...(face.innerLoops ?? [])]) {
        const loop: Vector2[] = [];
        let h: HalfEdge = start;
        let steps = 0;
        do {
            const path: Vector2[] = [];
            for (const p of tessellateHalfEdge(h, deviation, mesh)) {
                const q = toPage(p);
                if (!q) return null;
                path.push(q);
            }
            if (path.length === 0) return null;
            edgePaths.set(h.id, path);
            // Each run's first point is the previous run's last.
            loop.push(...path.slice(path.length > 1 ? 1 : 0).map((q) => q.clone()));
            if (!h.next || ++steps > MAX_BOUNDARY_WALK_STEPS) return null;
            h = h.next;
        } while (h !== start);
        if (loop.length >= 3) loops.push(loop);
    }
    if (loops.length === 0) return null;

    const [sMin, sMax] = surface.sRange;
    const rulings: [Vector2, Vector2][] = [];
    for (let i = 0; i < GUIDE_RULINGS; i++) {
        const t = i / (GUIDE_RULINGS - 1);
        rulings.push([map.at(t, sMin), map.at(t, sMax)]);
    }

    // The development's own sense depends on the side of the directrix
    // the strip lies on; read the face from its front.
    if (signedArea(loops[0]) < 0) {
        const mirror = (p: Vector2) => { p.x = -p.x; };
        for (const path of edgePaths.values()) path.forEach(mirror);
        for (const loop of loops) loop.forEach(mirror);
        for (const [a, b] of rulings) { mirror(a); mirror(b); }
    }

    // Corners: where each run ends. A vertex met at two places (a loop of
    // one self-closed edge) anchors nothing.
    let extent = 0;
    for (const p of loops[0]) extent = Math.max(extent, p.distanceTo(loops[0][0]));
    const tol = Math.max(extent, 1) * RESIDUAL_REL;
    const anchors = new Map<string, Vector2>();
    const ambiguous = new Set<string>();
    for (const [id, path] of edgePaths) {
        const he = mesh.halfEdges.get(id);
        if (!he?.twin) continue;
        for (const [vid, at] of [[he.twin.vertex.id, path[0]], [he.vertex.id, path[path.length - 1]]] as const) {
            if (ambiguous.has(vid)) continue;
            const prev = anchors.get(vid);
            if (!prev) anchors.set(vid, at.clone());
            else if (prev.distanceTo(at) > tol) { anchors.delete(vid); ambiguous.add(vid); }
        }
    }
    return { loops, edgePaths, anchors, rulings };
}

function signedArea(loop: readonly Vector2[]): number {
    let a = 0;
    for (let i = 0; i < loop.length; i++) {
        const p = loop[i], q = loop[(i + 1) % loop.length];
        a += p.x * q.y - q.x * p.y;
    }
    return a / 2;
}
