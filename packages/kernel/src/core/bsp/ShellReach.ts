/**
 * Whether two closed shells come near enough for one Boolean band to
 * reach across, read from the shells themselves rather than from their
 * axis-aligned boxes, so the answer is the same in every frame.
 *
 * `BooleanGroups.ts` cuts shells apart, each cluster at its own weld, when
 * no band of the whole Boolean reaches from one to the other. Its boxes
 * are a quick test that never parts shells a band could join, but a box
 * grows as a shell turns: a cylinder a quarter of its radius from a box
 * was cut apart from it in one frame and with it in another, at another
 * weld, and a slab one micron thick survived the subtraction in the first
 * frame only (fuzz hunt run 81, frame case k3). Where two boxes meet,
 * this reads the shells: their triangle soups at the render sag
 * (`emitCoreSoup`), the least distance between two triangles (Christer
 * Ericson's closest-point routines, *Real-Time Collision Detection*,
 * 5.1.5 and 5.1.9), and, where no two triangles are that close, whether
 * one shell lies inside the other (a void in the shell it hollows, a
 * small solid inside a large one), by casting rays from one of its points
 * (`shellClassifier`).
 * @internal
 */
import { Line3, Vector3 } from '../math/linear';
import type { Face, HalfEdgeMesh } from '../half-edge/HalfEdgeMesh';
import { emitCoreSoup, type CoreSoup } from '../half-edge/MeshGLEmit';
import { OWN_SIZE_DEVIATION } from '../half-edge/RenderDeviation';
import { shellClassifier } from '../half-edge/ExactSolidClassify';
import { overlappingBoxPairs } from '../math/BoxPairs';
import type { Box3 as PairBox } from '../math/CurveSurfaceSolve';

/**
 * One closed shell of an operand: the mesh and the ids of its faces.
 * @internal
 */
export interface ShellRef {
    mesh: HalfEdgeMesh;
    faces: ReadonlySet<string>;
}

/** A shell's triangles, read once for every pair it is in. */
interface ShellSoup {
    tris: Vector3[][];
    boxes: PairBox[];
}

/**
 * A reader of {@link shellsReach} that keeps each shell's soup across the
 * pairs it is asked about.
 * @internal
 */
export function shellReachReader(distance: number): (p: ShellRef, q: ShellRef) => boolean {
    const soups = new Map<ShellRef, ShellSoup>();
    const soupOf = (s: ShellRef): ShellSoup => {
        let soup = soups.get(s);
        if (!soup) soups.set(s, soup = readSoup(emitCoreSoup(s.mesh, OWN_SIZE_DEVIATION, s.faces), distance / 2));
        return soup;
    };
    return (p, q) => shellsReach(p, q, distance, soupOf(p), soupOf(q));
}

function readSoup(soup: CoreSoup, pad: number): ShellSoup {
    const at = (i: number) => new Vector3(soup.positions[3 * i], soup.positions[3 * i + 1], soup.positions[3 * i + 2]);
    const tris: Vector3[][] = [];
    const boxes: PairBox[] = [];
    for (let t = 0; t < soup.tris.length; t += 3) {
        const tri = [at(soup.tris[t]), at(soup.tris[t + 1]), at(soup.tris[t + 2])];
        tris.push(tri);
        const lo = [0, 1, 2].map((k) => Math.min(...tri.map((v) => v.getComponent(k))) - pad);
        const hi = [0, 1, 2].map((k) => Math.max(...tri.map((v) => v.getComponent(k))) + pad);
        boxes.push({ lo, hi } as PairBox);
    }
    return { tris, boxes };
}

/**
 * Whether shells `p` and `q` come within `distance` of each other, or one
 * lies inside the other. A shell whose soup is empty, or whose inside
 * cannot be read, reaches every shell: the Boolean then runs it with them,
 * as it would have whole.
 */
function shellsReach(p: ShellRef, q: ShellRef, distance: number, sp: ShellSoup, sq: ShellSoup): boolean {
    if (sp.tris.length === 0 || sq.tris.length === 0) return true;
    const near = overlappingBoxPairs(sp.boxes, sq.boxes, 0);
    const d2 = distance * distance;
    for (let i = 0; i < near.length; i++) {
        for (const j of near[i]) if (trianglesWithin(sp.tris[i], sq.tris[j], d2)) return true;
    }
    return inside(p, sq.tris[0][0]) || inside(q, sp.tris[0][0]);
}

/** Whether `point` (on another shell, apart from this one) lies inside shell `s`. */
function inside(s: ShellRef, point: Vector3): boolean {
    const faces: Face[] = [];
    for (const id of s.faces) {
        const f = s.mesh.faces.get(id);
        if (f) faces.push(f);
    }
    const r = shellClassifier(s.mesh, { faces })(point);
    return r.kind !== 'classified' || r.side !== 'out';
}

/** Whether triangles `a` and `b` come within √`d2`: each edge of one against the other. */
function trianglesWithin(a: readonly Vector3[], b: readonly Vector3[], d2: number): boolean {
    for (let k = 0; k < 3; k++) {
        if (segmentTriangleSq(a[k], a[(k + 1) % 3], b) <= d2) return true;
        if (segmentTriangleSq(b[k], b[(k + 1) % 3], a) <= d2) return true;
    }
    return false;
}

const seg = new Line3(), edge = new Line3();
const cross = new Vector3();

/**
 * The squared least distance from segment `p0 p1` to triangle `t`: at an
 * end of the segment, where the segment crosses the triangle's plane, or
 * between the segment and an edge of the triangle.
 */
function segmentTriangleSq(p0: Vector3, p1: Vector3, t: readonly Vector3[]): number {
    let best = Math.min(pointTriangleSq(p0, t), pointTriangleSq(p1, t));
    const n = new Vector3().subVectors(t[1], t[0]).cross(new Vector3().subVectors(t[2], t[0]));
    const s0 = n.dot(cross.subVectors(p0, t[0])), s1 = n.dot(cross.subVectors(p1, t[0]));
    if ((s0 < 0 && s1 > 0) || (s0 > 0 && s1 < 0)) {
        cross.copy(p0).lerp(p1, s0 / (s0 - s1));
        best = Math.min(best, pointTriangleSq(cross, t));
    }
    seg.set(p0, p1);
    for (let k = 0; k < 3; k++) best = Math.min(best, seg.distanceSqToLine3(edge.set(t[k], t[(k + 1) % 3])));
    return best;
}

const ab = new Vector3(), ac = new Vector3(), ap = new Vector3(), bp = new Vector3(), cp = new Vector3(), bc = new Vector3(), foot = new Vector3();

/** The squared distance from `p` to triangle `t` (Ericson's closest point on a triangle, 5.1.5). */
function pointTriangleSq(p: Vector3, t: readonly Vector3[]): number {
    const [a, b, c] = t;
    ab.subVectors(b, a); ac.subVectors(c, a); ap.subVectors(p, a);
    const d1 = ab.dot(ap), d2 = ac.dot(ap);
    if (d1 <= 0 && d2 <= 0) return p.distanceToSquared(a);
    bp.subVectors(p, b);
    const d3 = ab.dot(bp), d4 = ac.dot(bp);
    if (d3 >= 0 && d4 <= d3) return p.distanceToSquared(b);
    const vc = d1 * d4 - d3 * d2;
    if (vc <= 0 && d1 >= 0 && d3 <= 0) return p.distanceToSquared(foot.copy(a).addScaledVector(ab, d1 / (d1 - d3)));
    cp.subVectors(p, c);
    const d5 = ab.dot(cp), d6 = ac.dot(cp);
    if (d6 >= 0 && d5 <= d6) return p.distanceToSquared(c);
    const vb = d5 * d2 - d1 * d6;
    if (vb <= 0 && d2 >= 0 && d6 <= 0) return p.distanceToSquared(foot.copy(a).addScaledVector(ac, d2 / (d2 - d6)));
    const va = d3 * d6 - d5 * d4;
    if (va <= 0 && d4 - d3 >= 0 && d5 - d6 >= 0) {
        return p.distanceToSquared(foot.copy(b).addScaledVector(bc.subVectors(c, b), (d4 - d3) / ((d4 - d3) + (d5 - d6))));
    }
    const denom = va + vb + vc;
    if (!(denom !== 0)) return Math.min(p.distanceToSquared(a), p.distanceToSquared(b), p.distanceToSquared(c));
    return p.distanceToSquared(foot.copy(a).addScaledVector(ab, vb / denom).addScaledVector(ac, vc / denom));
}
