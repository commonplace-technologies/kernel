/**
 * Whether two seam edges, one of each operand, are one seam
 * (`sameSeam`), and the seams dropped where two of one operand's shells
 * touch along a line the other operand has one seam on
 * (`alongOwnPartnered`): `SolidImprint` step 4's pairing, moved out.
 * @internal
 */
import type { Vector3 } from '../math/linear';
import type { Face, HalfEdge, HalfEdgeMesh, Vertex } from './HalfEdgeMesh';
import { sampleHalfEdgeUniform } from './EdgeTessellation';
import { edgeHolds, tubeOf } from './ImprintTubes';
import { frontNormalNear } from './RadialAngles';
import { vertexBand } from './TouchBand';
import { shellClassifier } from './ExactSolidClassify';

const originOf = (h: HalfEdge) => h.twin!.vertex;

/**
 * Whether two faces are of one shell, faces joined across their edges
 * (`twin`), not through a vertex they share: two solids touching along a
 * line, each with its own edge there, are two shells.
 */
function faceShells(mesh: HalfEdgeMesh): ((x: Face, y: Face) => boolean) & { facesOf: (x: Face) => Face[] } {
    const label = new Map<Face, number>();
    let n = 0;
    for (const start of mesh.faces.values()) {
        if (label.has(start)) continue;
        const stack = [start];
        label.set(start, n);
        while (stack.length > 0) {
            const f = stack.pop()!;
            for (const h of mesh.getFaceHalfEdges(f, 'all')) {
                const g = h.twin?.face;
                if (g && !label.has(g)) { label.set(g, n); stack.push(g); }
            }
        }
        n++;
    }
    const same = (x: Face, y: Face): boolean => label.get(x) === label.get(y);
    return Object.assign(same, { facesOf: (x: Face) => [...mesh.faces.values()].filter((g) => same(x, g)) });
}

/**
 * How many of `e`'s two faces lie on the other operand beside it: a point
 * of each face a little in from the edge's midpoint, asked of `onOther`.
 */
function facesOnOther(mesh: HalfEdgeMesh, e: HalfEdge, onOther: (p: Vector3) => boolean, tol: number): number {
    let n = 0;
    for (const x of [e, e.twin]) {
        if (!x?.face) continue;
        const pts = sampleHalfEdgeUniform(x, 3, mesh);
        if (pts.length < 3) continue;
        const p0 = pts[0], mid = pts[Math.floor(pts.length / 2)], p1 = pts[pts.length - 1];
        const t = p1.clone().sub(p0);
        const front = frontNormalNear(mesh, x.face, mid);
        if (!front || !(t.lengthSq() > 0)) continue;
        // A face lies to the left of its loop's half-edges, seen from its front.
        const left = front.clone().cross(t).normalize();
        if (onOther(mid.clone().addScaledVector(left, FACE_PROBE_TOLS * tol))) n++;
    }
    return n;
}

/**
 * Points just inside `e`'s shell beside it: on each of its two faces a
 * little in from the edge's midpoint (as {@link facesOnOther} probes), and
 * half as far again in, behind the face.
 */
function insideBeside(mesh: HalfEdgeMesh, e: HalfEdge, tol: number): Vector3[] {
    const out: Vector3[] = [];
    for (const x of [e, e.twin]) {
        if (!x?.face) continue;
        const pts = sampleHalfEdgeUniform(x, 3, mesh);
        if (pts.length < 3) continue;
        const mid = pts[Math.floor(pts.length / 2)], t = pts[pts.length - 1].clone().sub(pts[0]);
        const front = frontNormalNear(mesh, x.face, mid);
        if (!front || !(t.lengthSq() > 0)) continue;
        const left = front.clone().cross(t).normalize();
        out.push(mid.clone().addScaledVector(left, FACE_PROBE_TOLS * tol).addScaledVector(front, -FACE_PROBE_TOLS * tol / 2));
    }
    return out;
}

/**
 * Whether the shells of `h` and `p` (two edges of `mesh` on one line) share
 * volume beside it: a point just inside either lies inside the other.
 * Shells that only touch along the line do not.
 */
function shellsOverlapAt(mesh: HalfEdgeMesh, h: HalfEdge, p: HalfEdge, shells: ReturnType<typeof faceShells>, tol: number): boolean {
    for (const [x, y] of [[h, p], [p, h]] as const) {
        const f = y.face ?? y.twin?.face;
        if (!f) return true;
        const inY = shellClassifier(mesh, { faces: shells.facesOf(f) });
        for (const q of insideBeside(mesh, x, tol)) {
            const r = inY(q);
            if (r.kind !== 'classified' || r.side !== 'out') return true;
        }
    }
    return false;
}

/** How many imprint tolerances in from an edge {@link facesOnOther} probes a face. */
const FACE_PROBE_TOLS = 10;

/**
 * Seams to drop where two of `mesh`'s seams lie on one line, each an edge
 * of its own shell (two of the operand's solids touching along the line,
 * each with its own edge, ADR-110), and the other operand has one seam
 * there, which pairs only one: `lonely` was left over, `partnered` took
 * it. The one kept is the edge whose faces lie on the other operand
 * beside it (the shell the other meets across the line); the other's
 * shell meets it only along the line, and its pieces there are classified
 * with the rest of that shell (DeepCAD 0048-00482104: a plank touching a
 * board's edge, the board's face pushed). Where both edges' faces lie on
 * the other alike, the one left over is dropped where the two shells
 * only touch along the line (neither holds a point just inside the other
 * beside it): both meet the other only where their faces lie on it, and
 * each one's pieces there are classified with the rest of it (fuzz hunt run 92: two quarter wedges
 * touching along a box's edge, each against one of the box's faces, were
 * refused in one operand order and not the other). One shell pinched
 * along the line (a 270-degree cylinder with a box cut from beside its
 * axis: two edges on the axis, one between the wedge's flat sides and one
 * between the notch's) is read the same way where the two edges' faces
 * lie on the other unalike; a tie there is left to refuse.
 * @internal
 */
export function alongOwnPartnered(
    mesh: HalfEdgeMesh, lonely: readonly HalfEdge[], partnered: readonly HalfEdge[], onOther: (p: Vector3) => boolean, tol: number,
): Set<HalfEdge> {
    const out = new Set<HalfEdge>();
    if (lonely.length === 0 || partnered.length === 0) return out;
    const sameShell = faceShells(mesh);
    for (const h of lonely) {
        const f = h.face ?? h.twin?.face;
        if (!f) continue;
        const along = (apart: boolean) => partnered.find((x) => {
            const g = x.face ?? x.twin?.face;
            return !!g && !out.has(x) && x !== h && x !== h.twin && sameShell(f, g) !== apart && sameSeam(mesh, h, mesh, x, tol);
        });
        const p = along(true) ?? along(false);
        if (!p) continue;
        // Which shell the other meets across the line is read off which edge's faces lie on it; on a tie, the one left over goes where the shells only touch.
        const onH = facesOnOther(mesh, h, onOther, tol), onP = facesOnOther(mesh, p, onOther, tol);
        if (onH !== onP) out.add(onH > onP ? p : h);
        else if (!sameShell(f, p.face ?? p.twin!.face!) && !shellsOverlapAt(mesh, h, p, sameShell, tol)) out.add(h);
    }
    return out;
}

/**
 * Whether `ha` (of `ma`) and `hb` (of `mb`) are one seam: their ends
 * within `band` and their tubes of each other, and each one's interior
 * samples on the other edge.
 * @internal
 */
export function sameSeam(ma: HalfEdgeMesh, ha: HalfEdge, mb: HalfEdgeMesh, hb: HalfEdge, band: number): boolean {
    return seamEndsAt(ma, ha, mb, hb, band) !== null;
}

/**
 * ADR-309 D1: the one decision of which end of `hb` is which end of `ha`
 * on a seam they share, or `null` when they are no seam (`sameSeam`).
 * `straight`: `hb`'s origin is `ha`'s origin. Where only one assignment
 * puts both pairs of ends within the band, that one; where both do (a seam
 * a band or two long), the one whose chords run the same way, then the one
 * with the shorter sum of end gaps. The sew reads it and asks no more.
 * @internal
 */
export function seamEndsAt(ma: HalfEdgeMesh, ha: HalfEdge, mb: HalfEdgeMesh, hb: HalfEdge, band: number): 'straight' | 'crossed' | null {
    const tol = band + tubeOf(ha) + tubeOf(hb); // ADR-309 D2: the sum, as the seam finder reads an edge on another.
    const a0 = originOf(ha).position, a1 = ha.vertex.position;
    const b0 = originOf(hb).position, b1 = hb.vertex.position;
    // ADR-309 D2: two ends are one point within the band plus both vertices' own, as the sew's record joins them.
    const va0 = originOf(ha), va1 = ha.vertex, vb0 = originOf(hb), vb1 = hb.vertex;
    const end = (x: typeof va0, y: typeof va0): number => Math.max(tol, band + vertexBand(x) + vertexBand(y));
    const straight = a0.distanceTo(b0) <= end(va0, vb0) && a1.distanceTo(b1) <= end(va1, vb1);
    const crossed = a0.distanceTo(b1) <= end(va0, vb1) && a1.distanceTo(b0) <= end(va1, vb0);
    if (!straight && !crossed) return null;
    const pa = sampleHalfEdgeUniform(ha, 5, ma);
    const pb = sampleHalfEdgeUniform(hb, 5, mb);
    // Each side's interior points lie on the other's edge, its ends
    // included: on an edge a few bands long they are within a band of an
    // end, where the interior test refuses them (a seam 3.5 to 6 bands
    // long was left unpartnered).
    if (!(pa.slice(1, -1).every((p) => edgeHolds(mb, hb, p, tol)) && pb.slice(1, -1).every((p) => edgeHolds(ma, ha, p, tol)))) return null;
    if (straight !== crossed) return straight ? 'straight' : 'crossed';
    const way = a1.clone().sub(a0).dot(b1.clone().sub(b0));
    if (way !== 0) return way > 0 ? 'straight' : 'crossed';
    return a0.distanceTo(b0) + a1.distanceTo(b1) <= a0.distanceTo(b1) + a1.distanceTo(b0) ? 'straight' : 'crossed';
}


/**
 * Lonely seams paired with the ends two bands apart: each operand placed
 * its end within a band of the one true point, on opposite sides of it.
 * A cylinder tangent to a box's edge puts the end of the cut along that
 * edge anywhere in the band where the two surfaces stay within it, and
 * each operand solves it on its own (verb soak: a box and an arc wedge
 * whose curved wall grazes the box's top edge, intersected). Read only
 * for seams left lonely after every other pairing, so it turns a refusal
 * into a sew whose result is still validated.
 * @internal
 */
export function pairAcrossTwoBands(ma: HalfEdgeMesh, lonelyA: HalfEdge[], mb: HalfEdgeMesh, lonelyB: HalfEdge[], band: number): Array<{ a: HalfEdge; b: HalfEdge; ends: 'straight' | 'crossed' }> {
    return pairSeams(ma, lonelyA, mb, lonelyB, 2 * band).pairs;
}

/**
 * A pairing of one seam edge of each operand, with the end assignment `seamEndsAt` decided.
 * @internal
 */
export interface SeamPair { a: HalfEdge; b: HalfEdge; ends: 'straight' | 'crossed' }

/**
 * ADR-309 D1, stage 2 (edge with edge): which seam edge of `mb` each seam
 * edge of `ma` is, decided once and in no order. Every pair `seamEndsAt`
 * accepts is a candidate; where an edge has more than one, the pair whose
 * ends lie nearest (the larger end gap, then the sum) is taken first, and
 * an edge taken is out of every other pair. Only an exact tie falls back
 * to the lists' order. A seam took the first candidate in `as` and `bs`
 * order before, so which partner it got depended on how the edges were
 * listed (22 of 389 imprints in the Boolean suites had an edge with two
 * candidates; 16 seams took the farther one).
 *
 * The candidates are found through a grid on `bs`'s ends, cells as wide
 * as the widest band a pair can have, so the pairing costs about the
 * number of edges, not their product.
 * @internal
 */
export function pairSeams(ma: HalfEdgeMesh, as: readonly HalfEdge[], mb: HalfEdgeMesh, bs: readonly HalfEdge[], band: number): { pairs: SeamPair[]; lonelyA: HalfEdge[]; lonelyB: HalfEdge[] } {
    let tubeA = 0, tubeB = 0;
    for (const h of as) tubeA = Math.max(tubeA, tubeOf(h));
    for (const h of bs) tubeB = Math.max(tubeB, tubeOf(h));
    const cell = band + tubeA + tubeB;
    const cands: Array<SeamPair & { far: number; sum: number; i: number; j: number }> = [];
    if (as.length > 0 && bs.length > 0 && cell > 0 && Number.isFinite(cell)) {
        // Cells keyed by a hash of their integer coordinates: a collision only adds a candidate seamEndsAt turns down.
        const cellOf = (x: number): number => Math.floor(x / cell);
        const hash = (ix: number, iy: number, iz: number): number => (Math.imul(ix, 73856093) ^ Math.imul(iy, 19349663) ^ Math.imul(iz, 83492791)) | 0;
        const grid = new Map<number, number[]>();
        bs.forEach((hb, j) => {
            const o = originOf(hb).position, e = hb.vertex.position;
            const k0 = hash(cellOf(o.x), cellOf(o.y), cellOf(o.z)), k1 = hash(cellOf(e.x), cellOf(e.y), cellOf(e.z));
            for (const k of k0 === k1 ? [k0] : [k0, k1]) {
                const list = grid.get(k);
                if (list) list.push(j); else grid.set(k, [j]);
            }
        });
        const near: number[] = [];
        as.forEach((ha, i) => {
            const p = originOf(ha).position;
            const ix = cellOf(p.x), iy = cellOf(p.y), iz = cellOf(p.z);
            near.length = 0;
            for (let dx = -1; dx <= 1; dx++) for (let dy = -1; dy <= 1; dy++) for (let dz = -1; dz <= 1; dz++) {
                const list = grid.get(hash(ix + dx, iy + dy, iz + dz));
                if (list) for (const j of list) near.push(j);
            }
            near.sort((x, y) => x - y);
            for (let n = 0; n < near.length; n++) {
                const j = near[n];
                if (n > 0 && near[n - 1] === j) continue;
                const hb = bs[j];
                const ends = seamEndsAt(ma, ha, mb, hb, band);
                if (!ends) continue;
                const a0 = originOf(ha).position, a1 = ha.vertex.position, b0 = originOf(hb).position, b1 = hb.vertex.position;
                const [g0, g1] = ends === 'straight' ? [a0.distanceTo(b0), a1.distanceTo(b1)] : [a0.distanceTo(b1), a1.distanceTo(b0)];
                cands.push({ a: ha, b: hb, ends, far: Math.max(g0, g1), sum: g0 + g1, i, j });
            }
        });
    } else if (as.length > 0 && bs.length > 0) {
        // No band to grid by (a zero band and no tubes): every pair is read.
        as.forEach((ha, i) => bs.forEach((hb, j) => {
            const ends = seamEndsAt(ma, ha, mb, hb, band);
            if (ends) cands.push({ a: ha, b: hb, ends, far: 0, sum: 0, i, j });
        }));
    }
    cands.sort((x, y) => x.far - y.far || x.sum - y.sum || x.i - y.i || x.j - y.j);
    const usedA = new Set<HalfEdge>(), usedB = new Set<HalfEdge>();
    const taken: Array<SeamPair & { i: number }> = [];
    for (const c of cands) {
        if (usedA.has(c.a) || usedB.has(c.b)) continue;
        usedA.add(c.a); usedB.add(c.b);
        taken.push({ a: c.a, b: c.b, ends: c.ends, i: c.i });
    }
    // Listed in `as` order, as the pairs were before: later steps read them in that order.
    taken.sort((x, y) => x.i - y.i);
    return {
        pairs: taken.map(({ a, b, ends }) => ({ a, b, ends })),
        lonelyA: as.filter((h) => !usedA.has(h)),
        lonelyB: bs.filter((h) => !usedB.has(h)),
    };
}

/**
 * Split a flat face of `mesh` along each straight seam of the other
 * operand left without a partner whose two ends are corners of that face
 * a few bands apart along its loop, with no edge between them. Where a
 * sliver a few bands wide ends across the other solid's face, one operand
 * cuts the sliver's end along the face's edge and the other reads that cut
 * as lying on its own boundary, within the band of a corner the sliver
 * pokes past the face by (verb soak: a curved wall pushed 1.5e-6 at a
 * tolerance of 3.75e-7). The chord makes the partner. Returns how many
 * faces were split.
 * @internal
 */
export function splitAtLonelyChords(mesh: HalfEdgeMesh, lonely: readonly HalfEdge[], band: number): number {
    const reach = 8 * band;
    const vertexAt = (p: Vector3): Vertex | null => {
        let best: Vertex | null = null, d = band;
        for (const v of mesh.vertices.values()) { const e = v.position.distanceTo(p); if (e <= d) { d = e; best = v; } }
        return best;
    };
    let n = 0;
    for (const h of lonely) {
        if (h.curve.type !== 'line' || !h.twin) continue;
        const p0 = h.twin.vertex.position, p1 = h.vertex.position;
        if (p0.distanceTo(p1) > reach) continue;
        const v0 = vertexAt(p0), v1 = vertexAt(p1);
        if (!v0 || !v1 || v0 === v1) continue;
        for (const f of mesh.faces.values()) {
            if (f.surface.kind !== 'planar' || !f.outerLoop) continue;
            const loop: HalfEdge[] = [];
            let e: HalfEdge = f.outerLoop;
            do { loop.push(e); e = e.next!; } while (e !== f.outerLoop && loop.length <= mesh.halfEdges.size);
            const i0 = loop.findIndex((x) => x.vertex === v0), i1 = loop.findIndex((x) => x.vertex === v1);
            if (i0 < 0 || i1 < 0) continue;
            // The shorter way round the loop between the two corners: a short path of two edges or more.
            const path = (from: number, to: number): number => { let len = 0, k = 0; for (let i = from; i !== to; i = (i + 1) % loop.length, k++) { const x = loop[(i + 1) % loop.length]; len += x.twin!.vertex.position.distanceTo(x.vertex.position); } return k >= 2 && k <= 3 ? len : Infinity; };
            if (Math.min(path(i0, i1), path(i1, i0)) > reach) continue;
            mesh.splitFace(f, v0, v1);
            n++;
            break;
        }
    }
    return n;
}

/**
 * Whether the pairs hold a corner of A and one of B as two points: each is an
 * end the pairs match with other corners only. A cut made at a point near
 * that corner (the wall of a cutter 1.6e-6 wide beside its tip: ABC 0007
 * 00072399) is no word against that; nor is one made on an edge that turned
 * out to be no seam, past `tol` and both points' bands from every end the
 * corner is matched with (ABC 00065233).
 * @internal
 */
export function endsMatchedApart(pairs: readonly SeamPair[], tol = Infinity): (va: Vertex, vb: Vertex) => boolean {
    const withB = new Map<Vertex, Set<Vertex>>(), taken = new Set<Vertex>();
    for (const { a, b, ends } of pairs) {
        const [b0, b1] = ends === 'straight' ? [originOf(b), b.vertex] : [b.vertex, originOf(b)];
        for (const [va, vb] of [[originOf(a), b0], [a.vertex, b1]] as const) {
            withB.set(va, (withB.get(va) ?? new Set<Vertex>()).add(vb));
            taken.add(vb);
        }
    }
    const past = (x: Vertex, y: Vertex): boolean => x.position.distanceTo(y.position) > tol + vertexBand(x) + vertexBand(y);
    return (va, vb) => {
        const ends = withB.get(va);
        return ends !== undefined && !ends.has(vb) && (taken.has(vb) || [...ends].every((w) => past(w, vb)));
    };
}
