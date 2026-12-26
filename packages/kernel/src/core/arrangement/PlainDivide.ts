/**
 * The check on a plain line that divides a flat face (`drawPlainLine`).
 *
 * Nearly every line across a flat face is divided by a route of the
 * arrangement. A few reach the plain edge, whose split is the kernel's own
 * (`splitFaceAlong`: the face's arrangement, else its region): the face has
 * a loose line ending where another sheet passes through it, which no route
 * may rewrite. Whichever divides it, the parts are the face: the test
 * runner compares their areas with the area the face had.
 * @internal
 */
import type { Face, HalfEdge, HalfEdgeMesh, Vertex } from '../half-edge/HalfEdgeMesh';
import { flatFaceNormal } from '../half-edge/FaceRegion';
import { densifiedLoop, vectorArea2 } from '../half-edge/FaceRegionLoop';
import { TOLERANCES } from '../math/KernelTolerances';
import { tallyEngine } from './EngineTally';

/**
 * What {@link checkPlainDivide} compares with: the area of each shared flat face by id, and how many faces the mesh had.
 * @internal
 */
export interface SharedFaceAreas { areas: ReadonlyMap<string, number>; faces: number }

/**
 * The area of the flat faces `v1` and `v2` share, by face id. Read before the line is added.
 * @internal
 */
export function sharedFlatFaceAreas(mesh: HalfEdgeMesh, v1: Vertex, v2: Vertex): SharedFaceAreas {
    const areas = new Map<string, number>();
    for (const f of mesh.facesContainingBoth(v1, v2)) if (flatFaceNormal(mesh, f) !== null) areas.set(f.id, flatArea(mesh, f));
    return { areas, faces: mesh.faces.size };
}

/**
 * Throws if the edge of `he` divided a flat face into parts that are not that face.
 * @internal
 */
export function checkPlainDivide(mesh: HalfEdgeMesh, he: HalfEdge, before: SharedFaceAreas): void {
    const a = he.face, b = he.twin!.face;
    if (a === null || b === null || a === b || flatFaceNormal(mesh, a) === null || flatFaceNormal(mesh, b) === null) return;
    tallyEngine('divide:plain');
    // (A line drawn along an edge between two faces is that edge: it divides neither.)
    // (So neither is new: every face made since is one of the map's last.)
    const made = [...mesh.faces.values()].slice(before.faces);
    if (!made.includes(a) && !made.includes(b)) return;
    const was = before.areas.get(a.id) ?? before.areas.get(b.id);
    if (was === undefined) return;
    // (Loose lines of the face can close more than two parts with the new
    // one: the face that kept its id, and every face made since.)
    const now = [...new Set([a, b, ...made])].reduce((sum, f) => sum + flatArea(mesh, f), 0);
    if (Math.abs(now - was) > TOLERANCES.facePlanarity * Math.max(was, now)) {
        throw new Error(`drawPlainLine: the line divided a flat face of area ${was} into parts of area ${now}`);
    }
}

/** The area of a flat face, its holes taken out. */
function flatArea(mesh: HalfEdgeMesh, face: Face): number {
    const area = (loop: readonly HalfEdge[]) => vectorArea2(densifiedLoop(mesh, loop)).length() / 2;
    const holes = face.innerLoops.map((_, i) => area(mesh.getFaceHalfEdges(face, i)));
    return area(mesh.getFaceHalfEdges(face, 'outer')) - holes.reduce((s, x) => s + x, 0);
}
