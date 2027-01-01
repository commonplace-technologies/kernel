/**
 * The one straight way the walls round a face run, where most of them do:
 * a screw thread's crest and root run along the screw's axis, a round
 * post's side along the post. A freeform face is pushed along the normal
 * of its outline, and the outline of a thread's side stops partway round a
 * turn, so that normal leans off the axis (1.05° on ABC 0007 00071608,
 * 0.35° on ABC 00067941). Pushed along it, the side walls of the push ran
 * a few microns beside the crest and the root, too near to tell a crossing
 * from a touch, and the cut was refused; pushed along the axis they lie on
 * them (kernel issue (#948)).
 * @module
 */
import { Vector3 } from '../math/linear';
import type { Face, HalfEdgeMesh } from './HalfEdgeMesh';
import { curvedFaceNormalAt } from './CurvedFanSort';
import { edgeDrawPolyline } from './CurvedEdgeGeometry';
import { sampleHalfEdgeAtParameters } from './EdgeTessellation';
import { gridNormal, projectToGrid } from '../math/GridSurface';
import { ANGULAR_RESOLUTION } from '../math/tolerances/basis';
import { STRAIGHT_WALL_LEAN } from '../math/tolerances/halfEdge';

/** Points read along the outline, evenly by length. */
const OUTLINE_POINTS = 64;

/**
 * The unit direction the curved faces across `face`'s outline all run
 * along, for at least half of the outline by length, when it leans from the
 * unit direction `dir` by no more than {@link STRAIGHT_WALL_LEAN}; else
 * `null`. Every two of the walls' normals give one way they both run (their
 * cross product), and the way most of the points read agree on is taken
 * (RANSAC over every pair, not random ones).
 * @internal
 */
export function straightWallDirection(mesh: HalfEdgeMesh, face: Face, dir: Vector3): Vector3 | null {
    const read = wallNormals(mesh);
    const normals = outlinePoints(mesh, face).flatMap(({ point, wall }) => {
        const n = wall && read(wall, point);
        return n && n.lengthSq() > 0 ? [n.normalize()] : [];
    });
    let best: Vector3 | null = null, most = OUTLINE_POINTS / 2 - 1;
    for (let i = 0; i < normals.length; i++) {
        for (let j = i + 1; j < normals.length; j++) {
            const way = normals[i].clone().cross(normals[j]);
            // Two normals nearly one say too little of the way between them.
            if (way.length() < STRAIGHT_WALL_LEAN) continue;
            way.normalize();
            if (way.dot(dir) < 0) way.negate();
            if (way.clone().cross(dir).length() > STRAIGHT_WALL_LEAN) continue;
            const agree = normals.reduce((count, n) => count + (Math.abs(n.dot(way)) <= ANGULAR_RESOLUTION ? 1 : 0), 0);
            if (agree > most) [best, most] = [way, agree];
        }
    }
    return best;
}

/** A curved face's normal at the foot of a point near it; `null` on a flat face, or where the surface has none. */
function wallNormals(mesh: HalfEdgeMesh): (wall: Face, p: Vector3) => Vector3 | null {
    const seeds = new Map<Face, { u: number; v: number }>();
    return (wall, p) => {
        if (wall.surface.kind !== 'trimmed-patch') return curvedFaceNormalAt(mesh, wall, p);
        const { u, v } = projectToGrid(wall.surface.patch, p, seeds.get(wall));
        if (!Number.isFinite(u) || !Number.isFinite(v)) return null;
        seeds.set(wall, { u, v });
        return gridNormal(wall.surface.patch, u, v);
    };
}

/**
 * {@link OUTLINE_POINTS} points on `face`'s outer loop, each with the face
 * across it there: each edge has its share of them by length, evenly along
 * its own parameter.
 */
function outlinePoints(mesh: HalfEdgeMesh, face: Face): { point: Vector3; wall: Face | null }[] {
    const edges = mesh.getFaceHalfEdges(face, 'outer').map((h) => ({ h, length: polylineLength(edgeDrawPolyline(h, mesh)) }));
    const step = edges.reduce((sum, e) => sum + e.length, 0) / OUTLINE_POINTS;
    const out: { point: Vector3; wall: Face | null }[] = [];
    let at = 0, next = 0;
    for (const { h, length } of edges) {
        const params: number[] = [];
        for (; next < OUTLINE_POINTS && (next + 0.5) * step < at + length; next++) params.push(((next + 0.5) * step - at) / length);
        const across = h.twin?.face ?? null, wall = across === face ? null : across;
        if (params.length > 0) for (const point of sampleHalfEdgeAtParameters(h, params)) out.push({ point, wall });
        at += length;
    }
    return out;
}

function polylineLength(line: readonly Vector3[]): number {
    let sum = 0;
    for (let i = 1; i < line.length; i++) sum += line[i].distanceTo(line[i - 1]);
    return sum;
}
