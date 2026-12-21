/**
 * A needle triangle, its apex on its long side within the linear
 * tolerance, taken out by an edge flip before the exact engine is asked
 * again. A triangle mesh with a T-junction filled by such a needle (an
 * STL whose corner lies on a neighbor's edge, the gap closed by a
 * triangle 1e-6 to 3e-5 wide: Thingi10K 103283) passes the validator,
 * but where the other solid crosses the needle the cut cannot be made
 * across a face narrower than the tolerance, so the pieces either side
 * of the other solid stay joined round it (`classify:seams-do-not-divide`).
 *
 * The needle `a m b` and the triangle `b a x` across its long side `a b`
 * become `m b x` and `x a m` (the long side flipped to `m x`, the
 * Lawson flip of Delaunay triangulation): no point moves, and the surface
 * moves by no more than the needle's width, which is within the
 * tolerance the engines run at. Only needles that may meet the other
 * operand (their boxes meet) are flipped, and only after the exact engine
 * has refused the operands as they are.
 * @internal
 */
import { Box3, Vector3 } from '../math/linear';
import type { Face, HalfEdge, HalfEdgeMesh, Vertex } from '../half-edge/HalfEdgeMesh';

/** The half-edges of a three-sided face with straight sides and no holes, or `null`. */
function straightTriangle(mesh: HalfEdgeMesh, f: Face): HalfEdge[] | null {
    if (f.surface.kind !== 'planar' || f.innerLoops.length > 0) return null;
    const hs = mesh.getFaceHalfEdges(f, 'outer');
    return hs.length === 3 && hs.every((h) => h.curve.type === 'line') ? hs : null;
}

/** The corner of the straight triangle `f` that is not an end of `h`, its side. */
function cornerOff(mesh: HalfEdgeMesh, f: Face, h: HalfEdge): Vertex | null {
    const ends = [h.vertex, h.twin?.vertex];
    return mesh.getFaceVertices(f, 'outer').find((v) => !ends.includes(v)) ?? null;
}

/** The distance from `p` to the line through `a` and `b`, and where along `a b` its foot lies (0 at `a`, 1 at `b`). */
function offLine(p: Vector3, a: Vector3, b: Vector3): { d: number; t: number } {
    const ab = b.clone().sub(a);
    const len2 = ab.lengthSq();
    const t = len2 > 0 ? p.clone().sub(a).dot(ab) / len2 : 0;
    return { d: p.distanceTo(a.clone().add(ab.multiplyScalar(t))), t };
}

/**
 * The needles of `mesh` to flip: for each, its long side (a half-edge of
 * the needle) whose twin's face is a straight triangle, where the needle's
 * apex lies within `width` of that side, inside it, and the two triangles
 * the flip makes are each wider than `width`.
 */
function needlesToFlip(mesh: HalfEdgeMesh, near: Box3, width: number): HalfEdge[] {
    const found: HalfEdge[] = [];
    const taken = new Set<Face>();
    for (const f of mesh.faces.values()) {
        if (taken.has(f)) continue;
        const hs = straightTriangle(mesh, f);
        if (!hs) continue;
        const ps = hs.map((h) => h.vertex.position);
        if (!new Box3().setFromPoints(ps).intersectsBox(near)) continue;
        for (const long of hs) {
            const apexV = cornerOff(mesh, f, long);
            if (!apexV || !long.twin) continue;
            const a = long.twin.vertex.position, b = long.vertex.position;
            const apex = apexV.position;
            const { d, t } = offLine(apex, a, b);
            if (!(d <= width) || t <= 0 || t >= 1) continue;
            const across = long.twin?.face ?? null;
            if (!across || across === f || taken.has(across)) continue;
            const other = straightTriangle(mesh, across);
            if (!other) continue;
            const xV = cornerOff(mesh, across, long);
            if (!xV) continue;
            const x = xV.position;
            // The flip's triangles `m b x` and `x a m`: each must stand clear of a needle itself.
            if (!(offLine(x, apex, b).d > width && offLine(x, a, apex).d > width && offLine(apex, a, x).d > width && offLine(apex, b, x).d > width)) continue;
            found.push(long);
            taken.add(f);
            taken.add(across);
            break;
        }
    }
    return found;
}

/**
 * A copy of `mesh` with each needle triangle narrower than `width` whose
 * box meets `near` flipped out against the triangle across its long side;
 * `null` when none is.
 * @internal
 */
export function flipNeedleTriangles(mesh: HalfEdgeMesh, near: Box3, width: number): HalfEdgeMesh | null {
    let copy: HalfEdgeMesh | null = null;
    // Passes until no needle is left that a flip can take out: a fan of
    // needles round one apex (an STL's slit filled by triangles 7e-7 to
    // 3e-5 wide, Thingi10K 1505036) has a needle across each one's long
    // side, so only its outermost flips in a pass. Each flip makes two
    // triangles wider than `width`, so the needles only fall in number.
    for (;;) {
        const needles = needlesToFlip(copy ?? mesh, near, width);
        if (needles.length === 0) return copy;
        // A pass that will not flip keeps the passes before it.
        const next = flipAll((copy ?? mesh).clone(), needles);
        if (!next) return copy;
        copy = next;
    }
}

/** `copy` with each of `needles` (found on the mesh it was cloned from, read by id) flipped; `null` when one will not flip. */
function flipAll(copy: HalfEdgeMesh, needles: readonly HalfEdge[]): HalfEdgeMesh | null {
    let made = 0;
    for (const n of needles) {
        const long = copy.halfEdges.get(n.id);
        if (!long?.twin?.face || !long.face) return null;
        const apex = cornerOff(copy, long.face, long), x = cornerOff(copy, long.twin.face, long);
        if (!apex || !x) return null;
        const sides = [long.face, long.twin.face];
        if (!copy.killEdge(long)) return null;
        // The quad `a m b x` the two triangles leave, under whichever id the kill kept.
        const face = sides.map((f) => copy.faces.get(f.id)).find((f) => {
            const vs = f ? copy.getFaceVertices(f, 'outer') : [];
            return vs.length === 4 && vs.includes(apex) && vs.includes(x);
        });
        if (!face) return null;
        const h = copy.splitFace(face, apex, x);
        if (!h.face || !h.twin?.face || h.face === h.twin.face) return null;
        made++;
    }
    return made > 0 ? copy : null;
}
