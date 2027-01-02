/**
 * Signed volume pieces for `computeSignedVolume` (`MeshValidator.ts`):
 * the bilinear quad's flux for a straight-edged ruled face, and the
 * moment measure for a shell its corners do not span.
 */
import { Vector3 } from '../math/linear';
import type { Face, HalfEdge, HalfEdgeMesh } from './HalfEdgeMesh';
import { walkLoopStrict } from './DegeneracyErrors';
import { loopSignedVolume6 } from './DegeneracyRules';
import { computeFaceMoments } from './FaceArea';
import { M_AREA, M_Q } from './SurfaceMoments';

/** A `ruled` face bounded by four corners and no hole: with straight
 * rails, the bilinear patch on those corners.
 * @internal
 */
export function isRuledQuad(face: Face): boolean {
    const h = face.outerLoop;
    if (face.surface.kind !== 'ruled' || !h || face.innerLoops.length > 0) return false;
    // A loop that does not close is not a quad: it falls to the strict walk, which throws.
    const c = h.next?.next;
    return !!c && c !== h && c.next?.next === h;
}

/** 6 × the signed volume a bilinear quad contributes: the mean of its
 * two diagonal fans (the flux of `p · n` over the patch is quadratic in
 * the corners and symmetric in the two splits). About `o`, as
 * `loopSignedVolume6` (`DegeneracyRules.ts`) is.
 * @internal
 */
export function quadSignedVolume6(start: HalfEdge, o: Vector3 = ORIGIN): number {
    const [a, b, c, d] = walkLoopStrict(start, 'computeSignedVolume').map((h) => h.vertex.position.clone().sub(o));
    // a·(b×c) + a·(c×d) + b·(c×d) + b·(d×a), halved.
    return (triple(a, b, c) + triple(a, c, d) + triple(b, c, d) + triple(b, d, a)) / 2;
}

function triple(p: Vector3, q: Vector3, r: Vector3): number {
    return p.x * (q.y * r.z - q.z * r.y) + p.y * (q.z * r.x - q.x * r.z) + p.z * (q.x * r.y - q.y * r.x);
}

/**
 * The signed volume (as {@link momentSignedVolume}) and the area of a
 * shell's faces, from one pass of their moments: twice the one over the
 * other is the shell's mean thickness.
 * @internal
 */
export function momentVolumeAndArea(mesh: HalfEdgeMesh): { volume: number; area: number } {
    const o = cornerBoxCenter(mesh);
    let q = 0, a = 0;
    for (const face of mesh.faces.values()) { const m = computeFaceMoments(mesh, face, o); q += m[M_Q]; a += m[M_AREA]; }
    return { volume: q / 3, area: a };
}

/** Signed volume of a closed shell from its faces' moments
 * (`FaceArea.computeFaceMoments`), about the center of its corners' box.
 * A closed shell's volume does not depend on the origin; about a point
 * inside, the sums stay at the solid's own scale.
 * @internal
 */
export function momentSignedVolume(mesh: HalfEdgeMesh): number {
    const o = cornerBoxCenter(mesh);
    let q = 0;
    for (const face of mesh.faces.values()) q += computeFaceMoments(mesh, face, o)[M_Q];
    return q / 3;
}

const ORIGIN = new Vector3();

/** The center of the box around `mesh`'s vertices; the origin when it
 * has none. The point a shell's volume is summed about, so the sum stays
 * at the shell's own scale wherever the shell is.
 * @internal
 */
export function cornerBoxCenter(mesh: HalfEdgeMesh): Vector3 {
    let lx = Infinity, ly = Infinity, lz = Infinity, hx = -Infinity, hy = -Infinity, hz = -Infinity;
    for (const v of mesh.vertices.values()) {
        const p = v.position;
        if (p.x < lx) lx = p.x; if (p.x > hx) hx = p.x;
        if (p.y < ly) ly = p.y; if (p.y > hy) hy = p.y;
        if (p.z < lz) lz = p.z; if (p.z > hz) hz = p.z;
    }
    return lx <= hx ? new Vector3((lx + hx) / 2, (ly + hy) / 2, (lz + hz) / 2) : new Vector3();
}

/** The half-edges of every loop of `faces`, in loop order.
 * @internal
 */
export function* loopHalfEdges(faces: Iterable<Face>): Generator<HalfEdge> {
    for (const face of faces) {
        for (const loop of [face.outerLoop, ...face.innerLoops]) {
            if (!loop) continue;
            let h: HalfEdge | null = loop;
            let steps = 0;
            do {
                yield h;
                h = h.next;
            } while (h && h !== loop && ++steps <= LOOP_WALK_BOUND);
        }
    }
}

/** The most steps {@link loopHalfEdges} walks a loop that does not close. */
const LOOP_WALK_BOUND = 1 << 20;

/** {@link cornerBoxCenter} of a mesh holding `faces` alone: the center
 * of the box around the corners of their loops.
 * @internal
 */
export function faceCornerBoxCenter(faces: Iterable<Face>): Vector3 {
    let lx = Infinity, ly = Infinity, lz = Infinity, hx = -Infinity, hy = -Infinity, hz = -Infinity;
    for (const h of loopHalfEdges(faces)) {
        const p = h.vertex.position;
        if (p.x < lx) lx = p.x; if (p.x > hx) hx = p.x;
        if (p.y < ly) ly = p.y; if (p.y > hy) hy = p.y;
        if (p.z < lz) lz = p.z; if (p.z > hz) hz = p.z;
    }
    return lx <= hx ? new Vector3((lx + hx) / 2, (ly + hy) / 2, (lz + hz) / 2) : new Vector3();
}

/**
 * The signed volume the corner fans of `faces` enclose, summed about `o`
 * (`computeSignedVolume`, `MeshValidator.ts`): about the center of the
 * shell's box, not the world origin, since far from the origin the fan's
 * terms are of size |p|³ and their rounding swamps a small shell's volume.
 * @internal
 */
export function fanSignedVolume(faces: Iterable<Face>, o: Vector3): number {
    let v6 = 0; // accumulator for 6 × signed volume
    for (const face of faces) {
        if (!face.outerLoop) continue;
        if (isRuledQuad(face)) {
            // A twisted ruled quad is a bilinear patch: its flux is the
            // mean of the two diagonal fans, not either one.
            v6 += quadSignedVolume6(face.outerLoop, o);
            continue;
        }
        v6 += loopSignedVolume6(face.outerLoop, o);
        // Inner loops walk CW relative to the face normal (ADR-006): their
        // fan subtracts, the cross product negated by the winding flip.
        for (const inner of face.innerLoops) v6 += loopSignedVolume6(inner, o);
    }
    return v6 / 6;
}
