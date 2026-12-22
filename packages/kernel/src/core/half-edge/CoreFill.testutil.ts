/**
 * Test helpers for a curved face kind's drawing by the tessellation core.
 */
import { Vector3 } from '../math/linear';
import type { Face, HalfEdgeMesh } from './HalfEdgeMesh';
import { coreFaceTriangles } from './CoreFaceTriangles';
import { gridSurfaceOfFace } from './TrimmedPatch';
import { projectToGrid } from '../math/GridSurface';

/**
 * One face's triangles as the tessellation core draws them
 * (`CoreFaceTriangles`): the points, and the largest distance of any of
 * them from the face's grid surface.
 * @internal
 */
export function coreFill(mesh: HalfEdgeMesh, face: Face): { positions: number[]; points: Vector3[]; offSurface: number } {
    const fill = coreFaceTriangles(mesh, face);
    if (!fill) throw new Error('the core drew nothing for the face');
    const points: Vector3[] = [];
    for (let i = 0; i < fill.positions.length; i += 3) points.push(new Vector3(fill.positions[i], fill.positions[i + 1], fill.positions[i + 2]));
    const g = gridSurfaceOfFace(face);
    const offSurface = g ? Math.max(...points.map((p) => projectToGrid(g, p).dist)) : NaN;
    return { positions: fill.positions, points, offSurface };
}

/**
 * The distance from `p` to the nearest point of the triangles `positions`.
 * @internal
 */
export function distanceToFill(positions: readonly number[], p: Vector3): number {
    let best = Infinity;
    const a = new Vector3(), b = new Vector3(), c = new Vector3(), q = new Vector3();
    for (let i = 0; i + 8 < positions.length; i += 9) {
        a.set(positions[i], positions[i + 1], positions[i + 2]);
        b.set(positions[i + 3], positions[i + 4], positions[i + 5]);
        c.set(positions[i + 6], positions[i + 7], positions[i + 8]);
        best = Math.min(best, closestOnTriangle(p, a, b, c, q).distanceTo(p));
    }
    return best;
}

/** The point of triangle `abc` nearest `p` (Ericson, Real-Time Collision Detection §5.1.5). */
function closestOnTriangle(p: Vector3, a: Vector3, b: Vector3, c: Vector3, out: Vector3): Vector3 {
    const ab = b.clone().sub(a), ac = c.clone().sub(a), ap = p.clone().sub(a);
    const d1 = ab.dot(ap), d2 = ac.dot(ap);
    if (d1 <= 0 && d2 <= 0) return out.copy(a);
    const bp = p.clone().sub(b), d3 = ab.dot(bp), d4 = ac.dot(bp);
    if (d3 >= 0 && d4 <= d3) return out.copy(b);
    const vc = d1 * d4 - d3 * d2;
    if (vc <= 0 && d1 >= 0 && d3 <= 0) return out.copy(a).addScaledVector(ab, d1 / (d1 - d3));
    const cp = p.clone().sub(c), d5 = ab.dot(cp), d6 = ac.dot(cp);
    if (d6 >= 0 && d5 <= d6) return out.copy(c);
    const vb = d5 * d2 - d1 * d6;
    if (vb <= 0 && d2 >= 0 && d6 <= 0) return out.copy(a).addScaledVector(ac, d2 / (d2 - d6));
    const va = d3 * d6 - d5 * d4;
    if (va <= 0 && d4 - d3 >= 0 && d5 - d6 >= 0) return out.copy(b).addScaledVector(c.clone().sub(b), (d4 - d3) / ((d4 - d3) + (d5 - d6)));
    const denom = 1 / (va + vb + vc);
    return out.copy(a).addScaledVector(ab, vb * denom).addScaledVector(ac, vc * denom);
}

/**
 * The total area of the triangles `positions`.
 * @internal
 */
export function fillArea(positions: readonly number[]): number {
    let area = 0;
    for (let i = 0; i + 8 < positions.length; i += 9) {
        const a = new Vector3(positions[i], positions[i + 1], positions[i + 2]);
        const b = new Vector3(positions[i + 3], positions[i + 4], positions[i + 5]);
        const c = new Vector3(positions[i + 6], positions[i + 7], positions[i + 8]);
        area += b.sub(a).cross(c.sub(a)).length() / 2;
    }
    return area;
}
