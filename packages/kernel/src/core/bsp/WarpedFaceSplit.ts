/**
 * A flat face whose corners stand off one plane by more than the
 * containment band, split into triangles before the exact engine is asked
 * again. Such a face (an imported facet of a bent sweep, IFC
 * bsplinepathextrusion-facet: quads 1e-6 to 1e-5 off flat on 3 cm faces,
 * flat to the file's precision) reads every point as outside it
 * (`PointLocation`'s planar test refuses a loop off its plane), so a cut
 * across it is never made, and the pieces either side of the other solid
 * stay joined (`classify:seams-do-not-divide`). Each of its triangles is
 * flat exactly, and is cut.
 *
 * Only faces that may meet the other operand (their boxes meet) are split,
 * and only after the exact engine has refused the operands as they are:
 * the triangles stay in the answer, as the BSP engine's polygons would.
 * @internal
 */
import { earcut } from '../math/earcut';
import { Box3, Vector3 } from '../math/linear';
import type { Face, HalfEdgeMesh, Vertex } from '../half-edge/HalfEdgeMesh';
import { isFaceOuterLoopPlanar } from '../half-edge/PointLocation';
import { FACE_PLANARITY } from '../math/tolerances/halfEdge';

const boxOf = (ps: readonly Vector3[]): Box3 => new Box3().setFromPoints([...ps]);

/**
 * The triangles of a straight-edged flat face's outer loop, as corner
 * index triples, or `null`: of the fans from each corner that cover the
 * loop (every triangle turned the loop's way, seen along its Newell
 * normal) and the ear clipping (`earcut`), the one whose thinnest triangle
 * is fattest. A sliver (a corner between two edges nearly in line, cut
 * off by a diagonal along them) is a diagonal `splitFace` cannot place.
 */
function trianglesOf(corners: readonly Vector3[]): number[] | null {
    const n = new Vector3();
    for (let i = 0; i < corners.length; i++) {
        const p = corners[i], q = corners[(i + 1) % corners.length];
        n.x += (p.y - q.y) * (p.z + q.z); n.y += (p.z - q.z) * (p.x + q.x); n.z += (p.x - q.x) * (p.y + q.y);
    }
    if (!(n.lengthSq() > 0)) return null;
    n.normalize();
    const u = Math.abs(n.x) < 0.9 ? new Vector3(1, 0, 0) : new Vector3(0, 1, 0);
    u.sub(n.clone().multiplyScalar(u.dot(n))).normalize();
    const v = n.clone().cross(u);
    const xy = corners.map((p) => [p.dot(u), p.dot(v)] as const);
    // Twice the area over the longest side squared; negative when turned against the loop.
    const fatness = (a: number, b: number, c: number): number => {
        const [p, q, r] = [xy[a], xy[b], xy[c]];
        const area2 = (q[0] - p[0]) * (r[1] - p[1]) - (q[1] - p[1]) * (r[0] - p[0]);
        const long = Math.max((q[0] - p[0]) ** 2 + (q[1] - p[1]) ** 2, (r[0] - q[0]) ** 2 + (r[1] - q[1]) ** 2, (p[0] - r[0]) ** 2 + (p[1] - r[1]) ** 2);
        return long > 0 ? area2 / long : -1;
    };
    const k = corners.length;
    const thinnest = (tris: readonly number[]): number => {
        let m = Infinity;
        for (let t = 0; t < tris.length; t += 3) m = Math.min(m, fatness(tris[t], tris[t + 1], tris[t + 2]));
        return m;
    };
    const ears = earcut(xy.flat());
    const candidates: number[][] = ears.length === 3 * (k - 2) ? [ears] : [];
    for (let s = 0; s < k; s++) {
        const fan: number[] = [];
        for (let i = 1; i < k - 1; i++) fan.push(s, (s + i) % k, (s + i + 1) % k);
        candidates.push(fan);
    }
    let best: number[] | null = null, bestFat = 0;
    for (const c of candidates) { const f = thinnest(c); if (f > bestFat) { best = c; bestFat = f; } }
    return best;
}

/**
 * Split `face` into triangles along the diagonals `tris` holds, each made
 * by `splitFace`; the number made. A diagonal that does not divide its
 * piece (one along a sliver, beside two edges nearly in line) is taken
 * out again, and the face is left in the pieces made so far.
 */
function splitIntoTriangles(mesh: HalfEdgeMesh, face: Face, verts: readonly Vertex[], tris: readonly number[]): number {
    const k = verts.length;
    const diagonals = new Set<string>();
    for (let t = 0; t < tris.length; t += 3) {
        for (const [i, j] of [[tris[t], tris[t + 1]], [tris[t + 1], tris[t + 2]], [tris[t + 2], tris[t]]]) {
            if ((i + 1) % k === j || (j + 1) % k === i) continue;
            diagonals.add(i < j ? `${i},${j}` : `${j},${i}`);
        }
    }
    let pieces: Face[] = [face], made = 0;
    for (const d of diagonals) {
        const [i, j] = d.split(',').map(Number);
        const piece = pieces.find((p) => { const vs = mesh.getFaceVertices(p, 'outer'); return vs.includes(verts[i]) && vs.includes(verts[j]); });
        if (!piece) break;
        const h = mesh.splitFace(piece, verts[i], verts[j]);
        if (!h.face || !h.twin?.face || h.face === h.twin.face) { mesh.killEdge(h); break; }
        pieces = [...pieces.filter((p) => mesh.faces.get(p.id) === p), ...[h.face, h.twin.face].filter((p) => !pieces.includes(p))];
        made++;
    }
    return made;
}

/**
 * A copy of `mesh` with each flat face that is off flat past the
 * containment band, has straight edges and no holes, and whose box meets
 * `near`, split into triangles; `null` when none is split.
 * @internal
 */
export function splitWarpedFlatFaces(mesh: HalfEdgeMesh, near: Box3): HalfEdgeMesh | null {
    const warped = [...mesh.faces.values()].filter((f) => f.surface.kind === 'planar' && f.innerLoops.length === 0
        && mesh.getFaceHalfEdges(f, 'outer').every((h) => h.curve.type === 'line')
        && mesh.getFaceVertices(f, 'outer').length > 3
        && boxOf(mesh.getFaceVertices(f, 'outer').map((v) => v.position)).intersectsBox(near)
        && !isFaceOuterLoopPlanar(mesh, f, FACE_PLANARITY));
    if (warped.length === 0) return null;
    const copy = mesh.clone();
    let made = 0;
    for (const w of warped) {
        const f = copy.faces.get(w.id);
        if (!f) return null;
        const verts = copy.getFaceVertices(f, 'outer');
        const tris = trianglesOf(verts.map((v) => v.position));
        if (tris) made += splitIntoTriangles(copy, f, verts, tris);
    }
    return made > 0 ? copy : null;
}
