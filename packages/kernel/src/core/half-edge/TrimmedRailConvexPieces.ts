/**
 * ADR-026 §G slice 4 — a flat group beside a `trimmed-rail` wall that is
 * not convex (an L-shaped, stepped, T- or U-shaped notch or boss) as
 * convex pieces, for the Offset sweep's protected regions.
 * @internal
 */
import { Vector3 } from '../math/linear';
import type { Face, HalfEdge, HalfEdgeMesh } from './HalfEdgeMesh';
import { tessellateHalfEdge } from './EdgeTessellation';
import { deviationOf } from './RenderDeviation';

/** A plane; `normal` points into the region it bounds. */
interface Plane { normal: Vector3; point: Vector3 }

/** At most this many inner corners split a group. */
const MAX_INNER_CORNERS = 3;

/**
 * The group's region as convex pieces. At each edge where the solid is
 * convex between two of its faces (an inner corner of the notch), a piece
 * leaves out one of the two planes there, or both. Each choice of planes
 * to leave out is a candidate piece; a piece is kept when no face of the
 * group passes through its inside (it lies in the group's region), and
 * the pieces kept are the region's union. `null` with no inner corner, a
 * corner between faces whose planes are not read, or more than
 * {@link MAX_INNER_CORNERS} corners.
 * @internal
 */
export function convexPieces(
    mesh: HalfEdgeMesh,
    group: Face[],
    planes: Plane[],
    flat: (f: Face) => Plane | null,
    turn: (h: HalfEdge, normal: Vector3) => number,
    wanted: number,
    into: number,
    band: number,
    samePlane: number,
): Plane[][] | null {
    const indexOf = (f: Face): number => {
        const p = flat(f);
        if (!p) return -1;
        const normal = p.normal.clone().multiplyScalar(into);
        return planes.findIndex((q) => q.normal.dot(normal) > 1 - samePlane
            && Math.abs(q.normal.dot(new Vector3().subVectors(p.point, q.point))) < band);
    };
    const pairs: Array<[number, number]> = [];
    for (const f of group) {
        const p = flat(f);
        if (!p) return null;
        for (const h of mesh.getFaceHalfEdges(f, 'all')) {
            const g = h.twin?.face;
            if (!g || !group.includes(g) || turn(h, p.normal) !== wanted) continue;
            const a = indexOf(f), b = indexOf(g);
            if (a < 0 || b < 0 || a === b) return null;
            const key: [number, number] = a < b ? [a, b] : [b, a];
            if (!pairs.some((q) => q[0] === key[0] && q[1] === key[1])) pairs.push(key);
        }
    }
    if (pairs.length === 0 || pairs.length > MAX_INNER_CORNERS) return null;
    const involved = [...new Set(pairs.flat())];
    // Each face's samples: a piece with one strictly inside cuts across the group's solid.
    const samples = group.flatMap((f) => mesh.getFaceHalfEdges(f, 'all').flatMap((h) => {
        const s = tessellateHalfEdge(h, deviationOf(h), mesh);
        return s.slice(0, -1).flatMap((q, i) => [q, q.clone().add(s[i + 1]).multiplyScalar(0.5)]);
    }));
    const strictlyIn = (piece: Plane[], q: Vector3): boolean => piece.every((pl) => pl.normal.dot(new Vector3().subVectors(q, pl.point)) > band);
    const pieces: Plane[][] = [];
    for (let choice = 1; choice < 1 << involved.length; choice++) {
        const drops = new Set(involved.filter((_, i) => (choice >> i) & 1));
        if (!pairs.every((q) => drops.has(q[0]) || drops.has(q[1]))) continue;
        const piece = planes.filter((_, i) => !drops.has(i));
        // (Not empty: the group's faces bound it, so some of their points lie on it.)
        if (samples.some((q) => strictlyIn(piece, q)) || !samples.some((q) => piece.every((pl) => pl.normal.dot(new Vector3().subVectors(q, pl.point)) >= -band))) continue;
        pieces.push(piece);
    }
    return pieces.length > 0 ? pieces : null;
}
