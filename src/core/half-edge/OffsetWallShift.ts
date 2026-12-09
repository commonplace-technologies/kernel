/**
 * Decision 2026-11-19: a wall on a sheet with twisted faces (a hypar
 * roof, several `ruled` / `ruled-chain` faces) is the sheet's SHIFTED
 * copy with straight side walls, as a push of a freeform face is. The plane solve of `OffsetWall.ts` has no plane to hold for a
 * twisted face, so it refuses one; this plans the other reading.
 *
 * Every vertex of the sheet moves by one vector: the sheet's vector area
 * (the sum of its faces' Newell normals over their outlines, exact for a
 * bilinear patch), made unit. A translated bilinear patch, ruled chain or
 * ruled face between curved rails (a Skin of two arcs, a Brush that fell
 * back to a ruled face) is the same surface translated, and a translated
 * arc, ellipse or Bézier is that curve translated (`carryCurve`), so
 * every copy is exact. Each rim is the surface an edge sweeps along the
 * shift: a parallelogram on a straight edge, a general cylinder on a
 * curved one. Both develop, so a rim is paper.
 *
 * The loss is the thickness: it is the distance exactly where a face is
 * square to the shift and thinner where it leans, by the cosine of the
 * lean measured square to the sheet. The plan carries the range of that
 * cosine over the sheet (`lean`), and the wall states it.
 *
 * Taken only when the selection is all of one open sheet (no face of it
 * is left out, nothing stands on its edges), every face is flat, `ruled`
 * or `ruled-chain`, its edges lines or curves with an exact translate (not
 * a full circle), and every face leans less than square to the shift
 * everywhere (else the copy would fold back over the sheet, or a rim
 * would have no width). On straight edges that is checked at the corners,
 * which bound a bilinear patch's normal; on a face with a curved edge,
 * over a grid of its normals.
 */
import { Vector3 } from '../math/linear';
import type { Face, HalfEdge, HalfEdgeMesh, Vertex } from './HalfEdgeMesh';
import type { OffsetWallPlan } from './OffsetWall';
import type { PlaneMoveVertex } from './PlaneResolve';
import { edgeStoresRadialRing, facesAroundEdge } from './RadialRingCore';
import { sampleHalfEdgeUniform } from './EdgeTessellation';
import { normalAt } from './RuledSurface';
import { ruledChainRails, ruledChainStrips } from './RuledChain';
import { DevelopableWallRefusal, planDevelopableSheetWall } from './OffsetWallDevelopable';

const SHIFTABLE = new Set(['planar', 'ruled', 'ruled-chain']);
/** Edge curves whose translate is the same kind of curve (`carryCurve`). */
const CARRIED = new Set(['line', 'arc', 'ellipse', 'bezier-cubic', 'rational-bezier-cubic', 'bezier-general', 'rational-bezier-general']);
/** Points per curved edge in a face's outline. */
const EDGE_SAMPLES = 16;
/** Normals across each direction of a face (or strip) that is sampled. */
const GRID = 9;
/** Finer, where a curved rail lets the normal turn between corners. */
const CURVED_GRID = 17;

/** Newell's vector of a loop: twice its vector area. */
function newell(points: readonly Vector3[], out: Vector3): Vector3 {
    for (let i = 0; i < points.length; i++) {
        const p = points[i], q = points[(i + 1) % points.length];
        out.x += (p.y - q.y) * (p.z + q.z);
        out.y += (p.z - q.z) * (p.x + q.x);
        out.z += (p.x - q.x) * (p.y + q.y);
    }
    return out;
}

const isCurved = (he: HalfEdge): boolean => he.curve.type !== 'line';

/** A face's outer outline, each curved edge by samples along it. */
function outline(mesh: HalfEdgeMesh, face: Face): Vector3[] {
    const out: Vector3[] = [];
    for (const he of mesh.getFaceHalfEdges(face, 'outer')) {
        if (!isCurved(he)) { out.push(he.twin!.vertex.position); continue; }
        const pts = sampleHalfEdgeUniform(he, EDGE_SAMPLES, mesh);
        for (let i = 0; i < pts.length - 1; i++) out.push(pts[i]);
    }
    return out;
}

/**
 * Unit normals across `face`, turned to its front (`own`, its Newell
 * vector): the plane's on a flat face, a grid of the patch's on a ruled
 * face, and of each bilinear strip on a ruled chain.
 */
function sampledNormals(mesh: HalfEdgeMesh, face: Face, own: Vector3): Vector3[] {
    const s = face.surface;
    const out: Vector3[] = [];
    const turned = (n: Vector3): void => {
        if (!(n.lengthSq() > 0)) return;
        n.normalize();
        out.push(n.dot(own) < 0 ? n.negate() : n);
    };
    if (s.kind === 'ruled') {
        const k = mesh.getFaceHalfEdges(face, 'outer').some(isCurved) ? CURVED_GRID : GRID;
        for (let i = 0; i < k; i++) for (let j = 0; j < k; j++) turned(normalAt(mesh, face, i / (k - 1), j / (k - 1)));
    } else if (s.kind === 'ruled-chain') {
        const rails = ruledChainRails(mesh, face, s);
        for (const { rails: { railA: a, railB: b } } of rails ? ruledChainStrips(rails) : []) {
            // S(u, v) = (1 − v)·A(u) + v·B(u) over straight A and B.
            const da = b.a.clone().sub(a.a), db = b.b.clone().sub(a.b);
            const ea = a.b.clone().sub(a.a), eb = b.b.clone().sub(b.a);
            for (let i = 0; i < GRID; i++) {
                for (let j = 0; j < GRID; j++) {
                    const u = i / (GRID - 1), v = j / (GRID - 1);
                    const su = ea.clone().multiplyScalar(1 - v).addScaledVector(eb, v);
                    const sv = da.clone().multiplyScalar(1 - u).addScaledVector(db, u);
                    turned(su.cross(sv));
                }
            }
        }
    }
    if (out.length === 0) turned(own.clone());
    return out;
}

/**
 * The shifted-copy wall plan of `faces`, or `null` when it does not apply
 * (the caller keeps its own refusal).
 * @internal
 */
export function planShiftedSheetWall(mesh: HalfEdgeMesh, faces: readonly Face[]): OffsetWallPlan | null {
    if (faces.length === 0) return null;
    const selected = new Set(faces);
    const boundary: HalfEdge[] = [];
    const vertices = new Set<Vertex>();
    const shift = new Vector3();
    const own = new Map<Face, Vector3>();
    for (const face of faces) {
        if (mesh.faces.get(face.id) !== face || !SHIFTABLE.has(face.surface.kind)) return null;
        for (const he of mesh.getFaceHalfEdges(face, 'all')) {
            if (!he.twin || !CARRIED.has(he.curve.type)) return null;
            // A full circle has one vertex: its rim would be no quad.
            if (he.twin.vertex === he.vertex) return null;
            const other = he.twin.face;
            if (other && !selected.has(other)) return null;
            if (edgeStoresRadialRing(he) && facesAroundEdge(he).some((g) => !selected.has(g))) return null;
            if (!other) boundary.push(he);
            vertices.add(he.vertex);
        }
        const n = newell(outline(mesh, face), new Vector3());
        own.set(face, n);
        shift.add(n);
    }
    if (boundary.length === 0 || !(shift.lengthSq() > 0)) return null;
    // One sheet: every face reachable from the first across an edge.
    const seen = new Set<Face>([faces[0]]);
    const stack = [faces[0]];
    while (stack.length > 0) {
        for (const he of mesh.getFaceHalfEdges(stack.pop()!, 'all')) {
            const other = he.twin!.face;
            if (other && !seen.has(other)) { seen.add(other); stack.push(other); }
        }
    }
    if (seen.size !== selected.size) return null;
    shift.normalize();
    // Every corner of every straight-edged face leans less than square to
    // the shift. A corner's normal is the cross of its two edges, turned
    // to the face's own side at a reflex corner (an L); a corner where the
    // two edges run on in one line has none and says nothing.
    const e1 = new Vector3(), e2 = new Vector3(), n = new Vector3();
    let min = Infinity, max = -Infinity;
    for (const face of faces) {
        const front = own.get(face)!;
        const loop = mesh.getFaceHalfEdges(face, 'all');
        const curved = loop.some(isCurved);
        if (!curved) {
            for (const he of loop) {
                const at = he.vertex.position;
                e1.subVectors(at, he.twin!.vertex.position);
                e2.subVectors(he.next!.vertex.position, at);
                n.crossVectors(e1, e2);
                if (n.dot(front) < 0) n.negate();
                if (n.lengthSq() > 0 && !(n.dot(shift) > 0)) return null;
            }
        }
        // The lean everywhere: certified above on straight edges (the
        // corners bound a bilinear normal), sampled on a curved face.
        for (const m of sampledNormals(mesh, face, front)) {
            const c = m.dot(shift);
            if (curved && !(c > 0)) return null;
            min = Math.min(min, c);
            max = Math.max(max, c);
        }
    }
    // A corner the boundary passes more than once would pinch.
    const leaves = new Map<Vertex, number>();
    for (const he of boundary) {
        const a = he.twin!.vertex;
        leaves.set(a, (leaves.get(a) ?? 0) + 1);
        if (leaves.get(a)! > 1) return null;
    }
    const moves: PlaneMoveVertex[] = [...vertices].map((vertex) => ({
        vertex, origin: vertex.position.clone(), rate: shift.clone(),
    }));
    return {
        faces: [...faces], vertices: moves, arcs: [], rings: [], halved: [], splits: [],
        boundary, removed: [], min: null, max: null,
        shift: shift.clone(), lean: { min: Math.max(0, min), max: Math.min(1, max) },
    };
}

/**
 * A push of one open twisted face (a sheet on its own) moves
 * its copy by one vector too, so its slab loses the same thickness: the
 * range over the face of the cosine of its lean to its unit vector area,
 * or `null` when the face is not such a face or does not lean anywhere.
 * @internal
 */
export function loneSheetLean(mesh: HalfEdgeMesh, face: Face): { min: number; max: number } | null {
    if (face.surface.kind !== 'ruled' && face.surface.kind !== 'ruled-chain') return null;
    if (mesh.getFaceHalfEdges(face, 'all').some((he) => !he.twin || he.twin.face)) return null;
    const own = newell(outline(mesh, face), new Vector3());
    if (!(own.lengthSq() > 0)) return null;
    const shift = own.clone().normalize();
    let min = Infinity, max = -Infinity;
    for (const m of sampledNormals(mesh, face, own)) {
        const c = m.dot(shift);
        min = Math.min(min, c);
        max = Math.max(max, c);
    }
    return min < max ? { min: Math.max(0, min), max: Math.min(1, max) } : null;
}


/**
 * An open sheet's wall: paper pieces their exact slab
 * (`OffsetWallDevelopable`); a sheet that is not paper (that planner's
 * refusal says so) is twisted, and takes its shifted copy. `null` when
 * neither applies (the caller keeps its own refusal).
 * @internal
 */
export function developableOrShifted(mesh: HalfEdgeMesh, faces: readonly Face[]): OffsetWallPlan | null {
    try {
        return planDevelopableSheetWall(mesh, faces) ?? planShiftedSheetWall(mesh, faces);
    } catch (err) {
        if (!(err instanceof DevelopableWallRefusal)) throw err;
        const shifted = planShiftedSheetWall(mesh, faces);
        if (!shifted) throw err;
        return shifted;
    }
}
