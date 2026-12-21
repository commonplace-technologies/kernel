/**
 * The curve two faces share under a straight edge that lies on neither
 * surface: a chord a Boolean's re-fit leaves between two points of the
 * section of two walls (`bsp/TrimmedRailRefit.ts`), with a flat face or
 * another curved `trimmed-rail` face across it.
 *
 * Each face read such an edge its own way: a `trimmed-rail` face as the
 * curve on its own surface under the line (its area, and its rim in the
 * viewport), a flat face as the line itself. The faces of one shell then
 * did not meet, and the shell's measure left out the strips between the
 * chord and the curves: on a sliver between two nearly tangent walls the
 * strips were 4.5% of its volume (fuzz hunt d51db0e2ea, run 70: a cone
 * frustum intersected with a cylinder lying on its base plane, the BSP
 * result re-fitted, its chords 1.2e-3 off the walls of a sliver 7e-3
 * thick). Every face now reads the edge as the one curve both surfaces
 * hold: where they meet, near the chord. The measure and the viewport read
 * the same curve, and the shell's measure is the solid's.
 * @internal
 */
import { Vector3 } from '../math/linear';
import type { Face, HalfEdge } from './HalfEdgeMesh';
import { sampleHalfEdgeUniform } from './EdgeTessellation';
import { projectToRailPair, railPairPartials, railPairPoint, railPairScale } from '../math/RailPairSurface';
import { RESOLUTION_REL } from '../math/tolerances/basis';
import { SHARED_RIM_TANGENT_SIN } from '../math/tolerances/halfEdge';

/**
 * One face's surface, as {@link sharedRimPoint} reads it.
 * @internal
 */
export interface RimSide {
    /** The point of the surface nearest `p`, and the unit normal there; `null` where it has none. */
    foot(p: Vector3): { at: Vector3; n: Vector3 } | null;
    /** The surface's size, for the solve's bands. */
    readonly scale: number;
}

/**
 * `face`'s surface as a {@link RimSide}: a `planar` face's plane (Newell's
 * normal of its outer loop's corners, through their centroid), a
 * `trimmed-rail` face's rail pair. `null` for any other face.
 * @internal
 */
export function rimSideOf(face: Face): RimSide | null {
    const s = face.surface;
    if (s.kind === 'trimmed-rail') {
        const rails = s.rails;
        return {
            scale: railPairScale(rails),
            foot(p) {
                const r = projectToRailPair(rails, p);
                const { su, sv } = railPairPartials(rails, r.u, r.v);
                const n = su.cross(sv);
                const len = n.length();
                return len > 0 ? { at: railPairPoint(rails, r.u, r.v), n: n.divideScalar(len) } : null;
            },
        };
    }
    return s.kind === 'planar' ? planeSide(face) : null;
}

/** Corners a loop is walked for at most, for a plane. */
const MAX_CORNERS = 1 << 16;

/** Points a curved edge of a flat face adds to its loop, for the plane (ends left out). */
const PLANE_CURVE_SAMPLES = 9;

/**
 * A flat face's plane, from its outer loop with its curves in (Newell's
 * method). The corners alone can enclose next to nothing: a cylinder's cap
 * cut by a box's corner (fuzz hunt d51db0e2ea, run 73) has four corners
 * whose polygon has no area, two arcs between them holding all of it, and
 * one corner 1e-6 off the cap where the box stood. Read from the corners,
 * the cap's normal was that 1e-6 (a radian off), the solve below took
 * the cap and the flat piece across a straight edge as two planes meeting
 * at a slant, and moved the edge's points diagonally across both: the cap
 * lost a triangle of its area, the solid 0.27% of its volume.
 */
function planeSide(face: Face): RimSide | null {
    const corners: Vector3[] = [];
    const head = face.outerLoop;
    for (let h = head; h && corners.length < MAX_CORNERS; h = h.next) {
        if (h.curve.type !== 'line' && h.twin) corners.push(...sampleHalfEdgeUniform(h, PLANE_CURVE_SAMPLES + 2).slice(1, -1));
        corners.push(h.vertex.position);
        if (h.next === head) break;
    }
    if (corners.length < 3) return null;
    const n = new Vector3();
    const c = new Vector3();
    let lo = corners[0].clone(), hi = corners[0].clone();
    for (let i = 0; i < corners.length; i++) {
        const a = corners[i], b = corners[(i + 1) % corners.length];
        n.x += (a.y - b.y) * (a.z + b.z);
        n.y += (a.z - b.z) * (a.x + b.x);
        n.z += (a.x - b.x) * (a.y + b.y);
        c.add(a);
        lo = lo.min(a);
        hi = hi.max(a);
    }
    const len = n.length();
    if (!(len > 0)) return null;
    n.divideScalar(len);
    c.divideScalar(corners.length);
    return {
        scale: hi.distanceTo(lo),
        foot: (p) => ({ at: p.clone().addScaledVector(n, -n.dot(p.clone().sub(c))), n: n.clone() }),
    };
}

/**
 * The two sides of the straight edge `he` when it is a chord between a
 * curved `trimmed-rail` face and a face of another surface (flat, or
 * curved): its own face's and the face's across. `null` otherwise, and
 * where either face has no {@link RimSide}.
 * @internal
 */
export function rimSidesOf(he: HalfEdge): { own: RimSide; other: RimSide } | null {
    const face = he.face, across = he.twin?.face;
    if (he.curve.type !== 'line' || !face || !across || across === face) return null;
    if (face.surface.kind !== 'trimmed-rail' && across.surface.kind !== 'trimmed-rail') return null;
    if (face.surface.kind === 'trimmed-rail' && across.surface.kind === 'trimmed-rail' && face.surface.rails === across.surface.rails) return null;
    const own = rimSideOf(face), other = rimSideOf(across);
    if (!own || !other) return null;
    const q0 = he.twin?.vertex.position, q1 = he.vertex.position;
    if (q0 && (lineOnRails(face, q0, q1, own) || lineOnRails(across, q0, q1, other))) return null;
    return { own, other };
}

/**
 * Whether the line `q0 q1` lies on `face`'s rail pair (`side`): a ruling
 * of its surface, not a chord across it. Its midpoint is then no farther
 * off the surface than its ends are, to resolution; a chord's midpoint
 * stands off by its sag. Such a line is the curve both faces hold, and
 * {@link sharedRimPoint} is not asked for it: where the face across is
 * about tangent to the wall along the ruling (a box side tangent to a
 * cylinder wall), the two tangent planes meet too obliquely for the solve,
 * and a millionth off in the flat face's plane moved the ruling's points
 * hundreds of millionths round the axis, cutting a fifth off a thin
 * strip of the wall.
 */
function lineOnRails(face: Face, q0: Vector3, q1: Vector3, side: RimSide): boolean {
    if (face.surface.kind !== 'trimmed-rail') return false;
    const off = (p: Vector3): number => {
        const f = side.foot(p);
        return f ? f.at.distanceTo(p) : Infinity;
    };
    const mid = q0.clone().add(q1).multiplyScalar(0.5);
    return off(mid) <= Math.max(off(q0), off(q1)) + RESOLUTION_REL * side.scale;
}

/** Newton–Raphson steps the solves below take at most. */
const MAX_STEPS = 12;

/**
 * The point on both `a` and `b` in the plane through `p` square to `t` (a
 * unit vector along a chord `L` long): Newton–Raphson, each step the
 * meeting point of the two surfaces' tangent planes at the current point's
 * feet with that plane. `null` where the surfaces are about tangent, the
 * solve leaves the chord by more than half its length, or does not
 * settle. The same whichever side is `a`.
 * @internal
 */
export function sharedRimPoint(p: Vector3, t: Vector3, L: number, a: RimSide, b: RimSide): Vector3 | null {
    const settled = RESOLUTION_REL * Math.max(a.scale, b.scale);
    let x = p;
    for (let k = 0; k < MAX_STEPS; k++) {
        const fa = a.foot(x), fb = b.foot(x);
        if (!fa || !fb) return null;
        const next = meetOfPlanes(fa.n, fa.n.dot(fa.at), fb.n, fb.n.dot(fb.at), t, t.dot(p));
        if (!next || next.distanceTo(p) > L / 2) return null;
        const step = next.distanceTo(x);
        x = next;
        if (step <= settled) return x;
    }
    return null;
}

/** The point on the three planes `n_i · x = d_i` (Cramer's rule); `null` where the first two are about parallel. */
function meetOfPlanes(n1: Vector3, d1: number, n2: Vector3, d2: number, n3: Vector3, d3: number): Vector3 | null {
    const c12 = new Vector3().crossVectors(n1, n2);
    if (c12.length() <= SHARED_RIM_TANGENT_SIN) return null;
    const c23 = new Vector3().crossVectors(n2, n3);
    const c31 = new Vector3().crossVectors(n3, n1);
    const det = n1.dot(c23);
    if (det === 0) return null;
    return c23.multiplyScalar(d1).add(c31.multiplyScalar(d2)).add(c12.multiplyScalar(d3)).divideScalar(det);
}

/**
 * The straight edge `he` of a flat face, read as the curve it shares with
 * the curved face across ({@link rimSidesOf}): points and derivatives in
 * the line's own parameter at `xs`. `null` when there is no such curve or
 * any point of it is not found: the edge is then read as the line.
 * @internal
 */
export function sharedRimAlong(he: HalfEdge, xs: readonly number[], step: number): { p: Vector3[]; d: Vector3[] } | null {
    const sides = rimSidesOf(he);
    const q0 = he.twin?.vertex.position;
    if (!sides || !q0) return null;
    const q1 = he.vertex.position;
    const chord = q1.clone().sub(q0);
    const L = chord.length();
    if (!(L > 0)) return null;
    const t = chord.clone().divideScalar(L);
    const at = (x: number): Vector3 | null => {
        if (x <= 0) return q0.clone();
        if (x >= 1) return q1.clone();
        return sharedRimPoint(q0.clone().addScaledVector(chord, x), t, L, sides.own, sides.other);
    };
    const p: Vector3[] = [], d: Vector3[] = [];
    for (const x of xs) {
        const lo = Math.max(0, x - step), hi = Math.min(1, x + step);
        const px = at(x), pl = at(lo), ph = at(hi);
        if (!px || !pl || !ph) return null;
        p.push(px);
        d.push(ph.sub(pl).divideScalar(hi - lo));
    }
    return { p, d };
}

/**
 * The points of `pts`, along the straight edge `he` of a curved face
 * (first and last its ends), moved onto the curve it shares with the face
 * across ({@link rimSidesOf}). `pts` itself when there is no such curve or
 * any point of it is not found.
 * @internal
 */
export function sharedRimPoints(he: HalfEdge, pts: Vector3[]): Vector3[] {
    const sides = rimSidesOf(he);
    if (!sides || pts.length < 3) return pts;
    const chord = pts[pts.length - 1].clone().sub(pts[0]);
    const L = chord.length();
    if (!(L > 0)) return pts;
    const t = chord.divideScalar(L);
    const out = [pts[0]];
    for (let i = 1; i < pts.length - 1; i++) {
        const x = sharedRimPoint(pts[i], t, L, sides.own, sides.other);
        if (!x) return pts;
        out.push(x);
    }
    out.push(pts[pts.length - 1]);
    return out;
}

/**
 * Where the ruling at `u` of a curved face's rail pair (`at`) meets the
 * curve its straight edge `he` shares with the face across: from `v` (the
 * ruling's nearest point to the line), Newton–Raphson along the ruling onto
 * the other surface. `v` itself when there is no such curve or the ruling
 * runs along the other surface there.
 * @internal
 */
export function rulingMeetsSharedRim(at: (u: number, v: number) => Vector3, u: number, v: number, he: HalfEdge): number {
    const sides = rimSidesOf(he);
    if (!sides || he.face?.surface.kind !== 'trimmed-rail') return v;
    const A = at(u, 0), d = at(u, 1).sub(A);
    const len = d.length();
    if (!(len > 0)) return v;
    const settled = RESOLUTION_REL * sides.other.scale / len;
    let w = v;
    for (let k = 0; k < MAX_STEPS; k++) {
        const x = A.clone().addScaledVector(d, w);
        const f = sides.other.foot(x);
        if (!f) return v;
        const slope = f.n.dot(d);
        if (Math.abs(slope) <= SHARED_RIM_TANGENT_SIN * len) return v;
        const next = w - f.n.dot(x.sub(f.at)) / slope;
        if (!(next >= 0 && next <= 1)) return v;
        const stepped = Math.abs(next - w);
        w = next;
        if (stepped <= settled) return w;
    }
    return v;
}
