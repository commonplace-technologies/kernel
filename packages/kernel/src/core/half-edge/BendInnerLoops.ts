/**
 * ADR-100 (amendment of 2026-10-19, A1) — a face with a hole, a boss or a
 * line drawn on it whose rim is curved has no plane with straight edges
 * (`planarStraightNormal`), so the bend solve never tests it: it is not
 * twisted, kept flat or folded. The plain transform then moved its
 * outline and left the circle where it was, off the face, and nothing
 * said so (a drilled box's top corner lifted, 2026-11-19). This finds
 * such a face, for the solve to refuse (`holed-face`).
 *
 * A face holds its inner loops when they lie in the plane of its flat
 * outline; it keeps holding them through a move that leaves the outline
 * in the plane it started in (a corner slid in the face's own plane). A
 * face whose outline is not flat (a twisted quad already carrying a hole)
 * holds them on a surface no move of its corners keeps.
 * @internal
 */
import { Vector3 } from '../math/linear';
import type { Face, HalfEdgeMesh, Vertex } from './HalfEdgeMesh';
import { TOLERANCES } from '../math/KernelTolerances';
import { facePlanarityBand, scaleFor } from '../math/ScaleRelativeTolerance';
import { isFaceOuterLoopPlanar } from './PointLocation';
import { cornersAt, type CornerPositions } from './CornerPositions';

/**
 * Why the solve refuses such a face (`holed-face`).
 * @internal
 */
export const STRANDED_HOLE = 'A face with a round hole, a boss or a curved line on it cannot change shape: the hole would stay where it is.';

/**
 * True when the face has holes or embedded wires: it has no twist kind.
 * @internal
 */
export function hasHolesOrWires(mesh: HalfEdgeMesh, face: Face): boolean {
    if (face.innerLoops.length > 0) return true;
    return mesh.getFaceHalfEdges(face, 'all').length !== mesh.getFaceVertices(face, 'outer').length;
}

/**
 * Does a flat face (its outline in one plane) hold its holes and wires:
 * every vertex on them in the outline's plane, within the kernel's
 * planarity band? `false` for a face whose outline is not flat, whose
 * holes then lie on a surface no move of its corners keeps.
 */
function holdsItsInnerLoops(mesh: HalfEdgeMesh, face: Face, at?: CornerPositions): boolean {
    if (face.surface.kind !== 'planar' && face.surface.kind !== 'ruled') return false;
    if (!isFaceOuterLoopPlanar(mesh, face, TOLERANCES.facePlanarity, at)) return false;
    const outer = cornersAt(mesh.getFaceVertices(face, 'outer'), at);
    const n = mesh.computePathNormal(outer);
    if (!(n.lengthSq() > 0)) return false;
    n.normalize();
    const pts = mesh.getFaceHalfEdges(face, 'all').map((h) => at?.(h.vertex) ?? h.vertex.position);
    const band = facePlanarityBand(scaleFor(pts), TOLERANCES.facePlanarity, TOLERANCES.facePlanarity);
    const c = n.dot(outer[0].position);
    return pts.every((p) => Math.abs(n.dot(p) - c) <= band);
}

/**
 * With the move applied (`at` says where it puts the moved corners): is
 * the face's outline still in the plane it started in? A
 * corner slid in the face's own plane keeps its holes on it.
 */
function sameSurfaceAfter(mesh: HalfEdgeMesh, face: Face, at: CornerPositions): boolean {
    const outer = mesh.getFaceVertices(face, 'outer');
    const start = outer.map((v) => v.position);
    const after = outer.map((v) => at(v) ?? v.position);
    const n0 = new Vector3();
    for (let i = 0; i < start.length; i++) {
        const p = start[i], q = start[(i + 1) % start.length];
        n0.x += (p.y - q.y) * (p.z + q.z);
        n0.y += (p.z - q.z) * (p.x + q.x);
        n0.z += (p.x - q.x) * (p.y + q.y);
    }
    if (!(n0.lengthSq() > 0)) return false;
    n0.normalize();
    const band = facePlanarityBand(scaleFor([...start, ...after]), TOLERANCES.facePlanarity, TOLERANCES.facePlanarity);
    const c = n0.dot(start[0]);
    return after.every((p) => Math.abs(n0.dot(p) - c) <= band);
}

/**
 * The ids of those of `faces` (straddling a move of each vertex of
 * `moved` to its target, with holes or wires, and no plane with straight
 * edges) whose holes or wires the plain transform would leave off them.
 * Reads the mesh at the moved corners; writes nothing.
 * @internal
 */
export function strandedInnerLoops(mesh: HalfEdgeMesh, faces: readonly Face[], moved: ReadonlyMap<Vertex, Vector3>): string[] {
    // Only a flat or ruled face whose outline is straight reads its surface
    // off its corners; a curved wall is the face-kind policies' (ADR-043).
    const read = faces
        .filter((f) => (f.surface.kind === 'planar' || f.surface.kind === 'ruled')
            && mesh.getFaceHalfEdges(f, 'outer').every((h) => h.curve.type === 'line')
            && mesh.getFaceVertices(f, 'outer').some((v) => moved.has(v)))
        .map((face) => ({ face, held: holdsItsInnerLoops(mesh, face) }));
    if (read.length === 0) return [];
    const at = (v: Vertex): Vector3 | undefined => moved.get(v);
    return read
        .filter(({ face, held }) => !held || !holdsItsInnerLoops(mesh, face, at) || !sameSurfaceAfter(mesh, face, at))
        .map(({ face }) => face.id);
}

/**
 * ADR-100 D5, Phase 2 extended (2026-11-28): what rides with a face's
 * holes when the face changes plane. From the corners `seed` (its holes'
 * and wires' corners), every face met that is not `face` joins, and so do
 * its corners, until nothing new is met: an island in a hole, and the
 * walls, floor or top of a pocket or boss that stands in it. It rides
 * rigidly only when it is held by nothing else: a corner that `stops`
 * (on the face's outline, moved by the gesture, or placed by the solve)
 * or a face that `fixed` says has its own plane ends the walk, and the
 * face it was met on is returned instead (a hole through the solid, a
 * boss joined to another face).
 * @internal
 */
export function ridingComponent(
    face: Face,
    seed: ReadonlySet<Vertex>,
    around: (v: Vertex) => Iterable<Face>,
    boundary: (f: Face) => Iterable<Vertex>,
    stops: (v: Vertex) => boolean,
    fixed: (f: Face) => boolean,
): { vertices: Set<Vertex>; faces: Set<Face> } | { blockedBy: Face; at: Vertex } {
    const vertices = new Set(seed);
    const faces = new Set<Face>();
    const queue = [...seed];
    while (queue.length > 0) {
        const v = queue.pop()!;
        for (const other of around(v)) {
            if (other === face || faces.has(other)) continue;
            if (fixed(other)) return { blockedBy: other, at: v };
            faces.add(other);
            for (const u of boundary(other)) {
                if (vertices.has(u)) continue;
                if (stops(u)) return { blockedBy: other, at: u };
                vertices.add(u);
                queue.push(u);
            }
        }
    }
    return { vertices, faces };
}
