/**
 * Whether a point lies inside a curved ruled or patch face's outer loop,
 * read in the face's own `(u, v)` (validator rule 8d). A curved wall's
 * corners can lie in one plane while the wall bulges off them; projected
 * onto that plane, a hole near a side of a narrow wall can read as outside
 * (ABC 00068452: a window 1.4° in from the side of an 84° sector of a ring
 * 1.6 thick, whose corner plane leans 2° off the ring's axis). The corners
 * of a patch of a surface of revolution always do (two profile stations at
 * two turns: an isosceles trapezoid), and a box corner's island in the
 * bulge read as outside (fuzz hunt fb9ff3ce53).
 * @internal
 */
import type { Vector3 } from '../math/linear';
import type { Face, HalfEdge, HalfEdgeMesh } from './HalfEdgeMesh';
import { tessellateHalfEdge } from './EdgeTessellation';
import { deviationOf } from './RenderDeviation';
import { projectPointToRuledUV } from './RuledUVInversion';
import { bounds2D, pointInBoundedLoop2D, type Point2D } from './PointInLoop2D';
import { gridSurfaceEval, isGridSurface } from '../math/GridSurface';
import { projectNearPole } from './TrimmedPatchProjection';

/**
 * The test, or `null` when the face is not a ruled face with rails, has no
 * curved outer edge, or some point of its outline does not invert.
 * @internal
 */
export function ruledOuterLoopTest(mesh: HalfEdgeMesh, face: Face, outerEdges: readonly HalfEdge[]): ((p: Vector3) => boolean) | null {
    const k = face.surface.kind;
    if (!outerEdges.some((e) => e.curve && e.curve.type !== 'line')) return null;
    if (isGridSurface(face.surface)) return patchOuterLoopTest(mesh, face.surface, outerEdges);
    if (k !== 'ruled' && k !== 'developable-bezier') return null;
    const ring: Point2D[] = [];
    for (const h of outerEdges) {
        const pts = tessellateHalfEdge(h, deviationOf(h), mesh);
        for (let i = 0; i + 1 < pts.length; i++) {
            const q = projectPointToRuledUV(pts[i], face);
            if (!q) return null;
            // `u` read continuously round the loop: a closed band's seam is crossed, not jumped.
            const u = ring.length > 0 ? q.u + Math.round(ring[ring.length - 1][0] - q.u) : q.u;
            ring.push([u, q.v]);
        }
    }
    if (ring.length < 3) return null;
    const box = bounds2D(ring);
    return (p) => {
        const q = projectPointToRuledUV(p, face);
        if (!q) return false;
        return [0, -1, 1].some((turn) => pointInBoundedLoop2D(q.u + turn, q.v, ring, box));
    };
}

/** {@link ruledOuterLoopTest} on a patch: its `(u, v)` does not wrap. */
function patchOuterLoopTest(mesh: HalfEdgeMesh, g: Parameters<typeof gridSurfaceEval>[0], outerEdges: readonly HalfEdge[]): ((p: Vector3) => boolean) | null {
    const s = gridSurfaceEval(g);
    const uv = (p: Vector3): Point2D => {
        const q = projectNearPole(g, p, 0, s);
        return [q.u, q.v];
    };
    const ring: Point2D[] = [];
    for (const h of outerEdges) {
        const pts = tessellateHalfEdge(h, deviationOf(h), mesh);
        for (let i = 0; i + 1 < pts.length; i++) ring.push(uv(pts[i]));
    }
    if (ring.length < 3) return null;
    const box = bounds2D(ring);
    return (p) => {
        const [u, v] = uv(p);
        return pointInBoundedLoop2D(u, v, ring, box);
    };
}
