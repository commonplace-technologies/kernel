/**
 * ADR-110 D2 — where each face of an edge leaves it: the angle of a face
 * about the edge, read at the edge's midpoint in the plane normal to the
 * edge, from the face's tangent `t = n × e` (its front normal crossed
 * with the member's own direction points into the face). Moved out of
 * `RadialEdgeOps.ts`, which reaches it with the rest of the lazy radial
 * chunk.
 *
 * @module
 */
import { Vector3 } from '../math/linear';
import { SurfaceTrimUnresolved } from './EdgeCurve';
import type { Face, HalfEdge, HalfEdgeMesh } from './HalfEdgeMesh';
import { tessellateFaceBoundary, tessellateHalfEdge } from './EdgeTessellation';
import { hasRails, type RuledChainFaceSurface } from './FaceSurface';
import { ruledChainRails, ruledChainStrips } from './RuledChain';
import { normalAt } from './RuledSurface';
import { projectToRailPair, railPairNormal } from '../math/RailPairEval';
import { TOLERANCES } from '../math/KernelTolerances';
import { joinScale } from './TouchBand';
export { joinScale };
import { RADIAL_CROSS_ANGLE, RADIAL_TANGENT_PROBE_REL, RADIAL_TANGENT_TIE } from '../math/tolerances/halfEdge';
import { newellVector as newell } from '../math/PlanarPolygon';
import * as libm from '../math/fdlibm';

/**
 * A point on an edge and the edge's unit tangent there, in `h`'s direction.
 *
 * @internal
 */
export interface EdgeFrame {
    p: Vector3;
    d: Vector3;
    /** The edge's join scale ({@link joinScale} of its length and `p`). */
    scale: number;
    /** The edge's length. */
    length: number;
}

/**
 * The point halfway along `h` (by length) and `h`'s tangent there.
 *
 * @internal
 */
export function edgeFrame(mesh: HalfEdgeMesh, h: HalfEdge): EdgeFrame | null {
    return edgeFrameAt(mesh, h, 0.5);
}

/**
 * The point `fraction` of the way along `h` (by length, `0` at its
 * origin) and `h`'s tangent there. {@link edgeFrame} is the halfway one.
 *
 * @internal
 */
function edgeFrameAt(mesh: HalfEdgeMesh, h: HalfEdge, fraction: number): EdgeFrame | null {
    const pts = tessellateHalfEdge(h, undefined, mesh);
    if (pts.length < 2) return null;
    let total = 0;
    const seg: number[] = [];
    for (let i = 0; i + 1 < pts.length; i++) {
        const l = pts[i].distanceTo(pts[i + 1]);
        seg.push(l);
        total += l;
    }
    if (!(total > 0)) return null;
    const half = total * Math.min(1, Math.max(0, fraction));
    let acc = 0;
    for (let i = 0; i < seg.length; i++) {
        if (seg[i] <= 0) continue;
        if (acc + seg[i] >= half || i === seg.length - 1) {
            const t = Math.min(1, Math.max(0, (half - acc) / seg[i]));
            const p = pts[i].clone().lerp(pts[i + 1], t);
            const d = pts[i + 1].clone().sub(pts[i]).normalize();
            return { p, d, scale: joinScale(total, p), length: total };
        }
        acc += seg[i];
    }
    return null;
}

/**
 * `+1` when `m` (a half of `h`'s edge) runs the way `h` runs at the
 * frame's point, `−1` when it runs the other way. Read off the ends for an
 * edge between two vertices, off the curve's own tessellation for a
 * self-loop (whose ends cannot tell).
 *
 * @internal
 */
export function memberSign(mesh: HalfEdgeMesh, m: HalfEdge, h: HalfEdge, frame: EdgeFrame): 1 | -1 {
    if (m === h) return 1;
    if (m === h.twin) return -1;
    const selfLoop = h.vertex === h.twin?.vertex;
    if (!selfLoop) {
        if (m.vertex === h.vertex) return 1;
        if (m.vertex === h.twin?.vertex) return -1;
        // A use not yet joined (its own copies of the ends): by position.
        const B = h.vertex.position, A = h.twin?.vertex.position;
        return !A || m.vertex.position.distanceToSquared(B) <= m.vertex.position.distanceToSquared(A) ? 1 : -1;
    }
    const pts = tessellateHalfEdge(m, undefined, mesh);
    let best = Infinity;
    let dir: Vector3 | null = null;
    const q = new Vector3();
    for (let i = 0; i + 1 < pts.length; i++) {
        const a = pts[i], b = pts[i + 1];
        const ab = b.clone().sub(a);
        const l2 = ab.lengthSq();
        if (!(l2 > 0)) continue;
        const t = Math.min(1, Math.max(0, frame.p.clone().sub(a).dot(ab) / l2));
        q.copy(a).addScaledVector(ab, t);
        const dist = q.distanceToSquared(frame.p);
        if (dist < best) { best = dist; dir = ab; }
    }
    return dir && dir.dot(frame.d) < 0 ? -1 : 1;
}

/**
 * The front normal of a twisted `ruled-chain` face at its point nearest
 * `p`. Its loop runs up `rulingA`, out along `B`, down `rulingB` and back
 * along `A`, so its front is `S_v × S_u` everywhere. The Newell normal is
 * its average only: near one corner of a strongly twisted face it is on the
 * other side, and the face read as leaving its edge the opposite way.
 * `null` when the rulings do not fit the loop or the surface is singular there.
 */
function ruledChainNormalNear(mesh: HalfEdgeMesh, face: Face, s: RuledChainFaceSurface, p: Vector3): Vector3 | null {
    const rails = ruledChainRails(mesh, face, s);
    if (!rails) return null;
    let best: Vector3 | null = null;
    let least = Infinity;
    for (const strip of ruledChainStrips(rails)) {
        const at = projectToRailPair(strip.rails, p);
        if (!(at.dist < least)) continue;
        const n = railPairNormal(strip.rails, at.u, at.v);
        if (!(n.lengthSq() > 0)) continue;
        least = at.dist;
        best = n.negate();
    }
    return best;
}

/**
 * The front normal of `face` near `p` (the side its loops wind about,
 * counter-clockwise): the Newell normal of its densified outline when the
 * outline lies in one plane, else the rail surface's normal at `p`
 * (`RuledSurface.normalAt`; a trimmed rail face's `S_u × S_v`, ADR-108
 * K4; a ruled chain's, {@link ruledChainNormalNear}), else the Newell normal. `null` when none has a length.
 *
 * @internal
 */
export function frontNormalNear(mesh: HalfEdgeMesh, face: Face, p: Vector3): Vector3 | null {
    let pts: Vector3[] = [];
    try {
        pts = tessellateFaceBoundary(mesh, face).points;
    } catch {
        pts = [];
    }
    const nw = pts.length >= 3 ? newell(pts) : new Vector3();
    const len = nw.length();
    let flat = false;
    if (len > 0) {
        const n = nw.clone().divideScalar(len);
        const c = new Vector3();
        for (const q of pts) c.add(q);
        c.divideScalar(pts.length);
        let extent = 0;
        for (const q of pts) extent = Math.max(extent, q.distanceTo(c));
        const band = TOLERANCES.facePlanarity * Math.max(1, extent, c.length());
        flat = pts.every((q) => Math.abs(q.clone().sub(c).dot(n)) <= band);
        if (flat) return n;
    }
    if (face.surface.kind === 'trimmed-rail') {
        // A cylinder's wall cut along a ruling: its outline is not flat,
        // and the Newell normal of a curved outline is not the surface's.
        try {
            const pr = projectToRailPair(face.surface.rails, p);
            const n = railPairNormal(face.surface.rails, pr.u, pr.v);
            if (n.lengthSq() > 0) return n;
        } catch (err) {
            // A trim rim whose evaluator has not loaded: the Newell normal.
            if (!(err instanceof SurfaceTrimUnresolved)) throw err;
        }
    } else if (face.surface.kind === 'ruled-chain') {
        const n = ruledChainNormalNear(mesh, face, face.surface, p);
        if (n) return n;
    } else if (hasRails(face.surface)) {
        const uv = mesh.projectPointToRuledUV(p, face);
        if (uv) {
            const n = normalAt(mesh, face, uv.u, Math.min(1, Math.max(0, uv.v)));
            if (n.lengthSq() > 0) return n.normalize();
        }
    }
    return len > 0 ? nw.divideScalar(len) : null;
}

/**
 * The unit direction in which `m`'s face leaves the edge at the frame's
 * point, normal to the edge: `n × e` for the member's own direction `e`
 * (a face's interior is to the left of each of its loops). `null` for a
 * free half, or a face with no normal there. The normal is read near
 * `at`, the frame's point by default.
 *
 * @internal
 */
export function memberTangent(mesh: HalfEdgeMesh, m: HalfEdge, h: HalfEdge, frame: EdgeFrame, at: Vector3 = frame.p): Vector3 | null {
    if (!m.face) return null;
    const n = frontNormalNear(mesh, m.face, at);
    if (!n) return null;
    const e = frame.d.clone().multiplyScalar(memberSign(mesh, m, h, frame));
    const t = n.clone().cross(e);
    t.addScaledVector(frame.d, -t.dot(frame.d));
    const l = t.length();
    return l > TOLERANCES.zeroVectorLength ? t.divideScalar(l) : null;
}

/**
 * The angle of each member of `members` (face-bearing halves of one edge)
 * about the edge, measured right-handed about the direction of
 * `members[0]` from its own tangent, in `[0, 2π)`. `null` when a tangent
 * is missing.
 *
 * @internal
 */
export function memberAngles(mesh: HalfEdgeMesh, members: readonly HalfEdge[]): number[] | null {
    const h = members[0];
    const frame = edgeFrame(mesh, h);
    if (!frame) return null;
    const ts: Vector3[] = [];
    for (const m of members) {
        const t = memberTangent(mesh, m, h, frame);
        if (!t) return null;
        ts.push(t);
    }
    const u0 = ts[0];
    const w = frame.d.clone().cross(u0);
    const angles = ts.map((t) => libm.atan2(t.dot(w), t.dot(u0)));
    // ADR-110 D2: faces tangent along the edge (a box's side and the wall
    // of a cylinder inscribed in it) leave it at one angle; they are
    // ordered by how each turns away from that tangent a short step either
    // side of the edge (a probe past the end of a face's parameter range
    // reads the edge's own normal, so the two are averaged). Faces that
    // turn alike (an overlap) stay tied. Tangent is read to
    // `RADIAL_TANGENT_TIE`: a weld's rounding tilts one by more than the tie.
    const step = RADIAL_TANGENT_PROBE_REL * frame.length;
    const turnAt = (t: Vector3, i: number, s: number): number => {
        const tq = memberTangent(mesh, members[i], h, frame, frame.p.clone().addScaledVector(t, s));
        return tq ? libm.atan2(t.clone().cross(tq).dot(frame.d), t.dot(tq)) : 0;
    };
    const turn = ts.map((t, i) => {
        const tied = angles.some((a, j) => {
            const gap = Math.abs(a - angles[i]) % (2 * Math.PI);
            return j !== i && Math.min(gap, 2 * Math.PI - gap) <= RADIAL_TANGENT_TIE;
        });
        if (!tied) return 0;
        return (turnAt(t, i, step) - turnAt(t, i, -step)) / 2;
    });
    return angles.map((a, i) => {
        if (i === 0) return 0; // (its own tangent, whatever the rounding)
        const b = a + turn[i] - turn[0];
        return b < 0 ? b + 2 * Math.PI : b;
    });
}

/**
 * The sense of a stored ring: `+1` when its members are met in order
 * turning right-handed about the direction of `members[0]`, `−1` when
 * left-handed, `0` when the order is neither (or two members tie, or an
 * angle cannot be read). A ring of one or two members has `+1`: any order
 * of two is both.
 *
 * @internal
 */
export function radialSense(mesh: HalfEdgeMesh, members: readonly HalfEdge[]): 1 | -1 | 0 {
    if (members.length <= 2) return 1;
    const angles = memberAngles(mesh, members);
    if (!angles) return 0;
    const tie = TOLERANCES.radialAngleTie;
    let up = true, down = true;
    for (let i = 1; i < angles.length; i++) {
        if (angles[i] <= tie || angles[i] >= 2 * Math.PI - tie) return 0;
        if (i > 1) {
            if (!(angles[i] > angles[i - 1] + tie)) up = false;
            if (!(angles[i] < angles[i - 1] - tie)) down = false;
        }
    }
    return up ? 1 : down ? -1 : 0;
}

/** Where along an edge {@link crossesAlongEdge} reads the two faces: both ends' neighborhoods and between. */
const CROSS_SAMPLES = [0.02, 0.1, 0.25, 0.5, 0.75, 0.9, 0.98] as const;

/**
 * ADR-110 D2 — does the face of `x` cross the face of `m` along the edge
 * of `h` (`x` and `m` face-bearing halves on it)? The radial ring holds
 * one order of the faces about the edge, read at its midpoint
 * ({@link memberAngles}); that is the order everywhere only while no face
 * passes through another along the edge. A twisted face (a skin between
 * skew edges, which takes a use of an edge of a solid) can leave the edge
 * on one side of a flat face near one end and on the other side near the
 * other: it then cuts through that face, which no order of the ring
 * describes. Read at points along the edge, the angle from `m` to `x`
 * changes sign by more than `RADIAL_CROSS_ANGLE`: faces tangent
 * along the whole edge (a cylinder inscribed in a box) stay tied, and two
 * flat faces on a straight edge keep one angle.
 *
 * @internal
 */
function crossesAlongEdge(mesh: HalfEdgeMesh, h: HalfEdge, x: HalfEdge, m: HalfEdge): 'crosses' | 'folds' | null {
    if (!x.face || !m.face) return null;
    const eps = RADIAL_CROSS_ANGLE;
    // The signed angle from `m`'s face to `x`'s about the edge at `f`, in
    // (−π, π]; `null` where a tangent is missing.
    const angleAt = (f: number): number | null => {
        const frame = edgeFrameAt(mesh, h, f);
        if (!frame) return null;
        const tx = memberTangent(mesh, x, h, frame);
        const tm = memberTangent(mesh, m, h, frame);
        if (!tx || !tm) return null;
        return libm.atan2(tm.clone().cross(tx).dot(frame.d), tm.dot(tx));
    };
    let prev: number | null = null;
    let prevF = 0;
    let lo = Infinity, hi = -Infinity;
    for (const f of CROSS_SAMPLES) {
        if (!edgeFrameAt(mesh, h, f)) return null;
        const raw = angleAt(f);
        if (raw === null) continue;
        // A face that folds over along the edge (a skin whose rulings
        // turn tangent to it there, fuzz hunt 13ba2c012f) leaves it on
        // the other side past the fold: its angle jumps by about π, at
        // any spacing of the readings. No order of the ring holds on
        // both sides of the fold.
        if (prev !== null && foldsBetween(angleAt, prevF, prev, f, raw)) return 'folds';
        // Unwrapped against the last reading so a face swinging
        // past the far side of `m` (π away) is not taken for a crossing.
        let d = raw;
        if (prev !== null) {
            while (d - prev > Math.PI) d -= 2 * Math.PI;
            while (d - prev < -Math.PI) d += 2 * Math.PI;
        }
        prev = d;
        prevF = f;
        lo = Math.min(lo, d);
        hi = Math.max(hi, d);
    }
    if (!(hi >= lo)) return null;
    // A crossing: the readings straddle a whole turn (0 mod 2π).
    for (let k = Math.ceil((lo - eps) / (2 * Math.PI)); k * 2 * Math.PI <= hi + eps; k++) {
        const c = k * 2 * Math.PI;
        if (lo < c - eps && hi > c + eps) return 'crosses';
    }
    return null;
}

/** The turn from angle `a` to `b`, in (−π, π]. */
function turnBetween(a: number, b: number): number {
    let d = (b - a) % (2 * Math.PI);
    if (d > Math.PI) d -= 2 * Math.PI;
    if (d <= -Math.PI) d += 2 * Math.PI;
    return d;
}

/** Halvings {@link foldsBetween} reads a jump down to: an interval 2⁻²⁴ of the edge. */
const FOLD_HALVINGS = 24;

/**
 * Whether the angle `angleAt` reads jumps by more than a quarter turn
 * between `f0` (angle `a0`) and `f1` (angle `a1`) however finely it is
 * read: the interval is halved, keeping the half with the larger turn,
 * until it is 2⁻²⁴ of the edge. A face turning smoothly about the edge
 * turns less and less over each half; a fold keeps its jump.
 */
function foldsBetween(angleAt: (f: number) => number | null, f0: number, a0: number, f1: number, a1: number): boolean {
    if (Math.abs(turnBetween(a0, a1)) <= Math.PI / 2) return false;
    for (let i = 0; i < FOLD_HALVINGS; i++) {
        const fm = (f0 + f1) / 2;
        const am = angleAt(fm);
        if (am === null) return false;
        if (Math.abs(turnBetween(a0, am)) >= Math.abs(turnBetween(am, a1))) { f1 = fm; a1 = am; } else { f0 = fm; a0 = am; }
        if (Math.abs(turnBetween(a0, a1)) <= Math.PI / 2) return false;
    }
    return true;
}

/**
 * The first pair (`x` of `added`, `m` of `ring`) whose faces cross along
 * the edge of `h` ({@link crossesAlongEdge}), and whether `x` crosses `m`
 * or folds over along the edge; or `null`.
 *
 * @internal
 */
export function firstCrossingAlongEdge(
    mesh: HalfEdgeMesh, h: HalfEdge, added: readonly HalfEdge[], ring: readonly HalfEdge[],
): [HalfEdge, HalfEdge, 'crosses' | 'folds'] | null {
    for (const x of added) {
        for (const m of ring) {
            const how = crossesAlongEdge(mesh, h, x, m);
            if (how) return [x, m, how];
        }
    }
    return null;
}

/**
 * Counter-clockwise angle from `a` to `b` about `n`, in `[0, 2π)`.
 *
 * @internal
 */
export function ccw(a: Vector3, b: Vector3, n: Vector3): number {
    const x = a.dot(b);
    const y = n.dot(a.clone().cross(b));
    const t = libm.atan2(y, x);
    return t < 0 ? t + 2 * Math.PI : t;
}

/**
 * The joins of `RadialEdgeOps`' face-side walk at one edge with two or more faces:
 * each region between two of `members` (in radial order) met one after the
 * other touches one side of each.
 * @internal
 */
export function joinSidesAt(mesh: HalfEdgeMesh, members: readonly HalfEdge[], join: (f: Face, front: boolean, g: Face, gFront: boolean) => void): void {
    let sense: 1 | -1 | 0 = 1;
    let signs: number[] = members.map(() => 1);
    if (members.length === 2 && members[1] === members[0].twin) {
        signs = [1, -1]; // one use: its halves run opposite ways
    } else {
        const frame = edgeFrame(mesh, members[0]);
        if (frame) signs = members.map((m) => memberSign(mesh, m, members[0], frame));
        if (members.length > 2) sense = radialSense(mesh, members);
        if (sense === 0) sense = 1;
    }
    // Whether the side of member i facing increasing angle about
    // members[0]'s direction is its front: when it runs that way.
    const front = (i: number, dir: 1 | -1): boolean => (signs[i] === 1) === (dir === 1);
    const k = members.length;
    for (let i = 0; i < k; i++) {
        const j = (i + 1) % k;
        join(members[i].face!, front(i, sense), members[j].face!, front(j, sense === 1 ? -1 : 1));
    }
}
