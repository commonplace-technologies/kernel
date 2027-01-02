/**
 * Plan 202 K7 (§6 rule 4, recognition raises a certificate): two
 * closed-form readings of a rail pair, beside the circular cylinder and
 * cone of `RailPairCircular`.
 *
 * - **A plane.** Both rails lie in one plane, so every ruling does: a
 *   flat face bounded by a curve and stored as a rail pair (a drawn
 *   curve splitting a rectangle) is a plane.
 * - **A general cylinder.** Every ruling `B(t) − A(t)` is parallel to one
 *   direction: the rulings of a cubic crease folded (ADR-123 D10) are.
 *   Its tangent plane is constant along each ruling, so it is
 *   developable.
 * - **A general cone.** Every ruling's line passes through one point, the
 *   apex (an oblique or elliptic cone, a cone over any curve). Developable
 *   for the same reason. The apex is the point nearest every ruling line
 *   (least squares), and every line must pass within the band of it.
 *
 * - **A general developable.** `det[A′, B′, B − A] ≡ 0` (the torsal
 *   identity: every ruling keeps one tangent plane), with no singular
 *   point on any ruling between the rails: along a ruling the normal is
 *   `(1 − v)·(A′ × W) + v·(B′ × W)`, two parallel vectors, so it vanishes
 *   inside the band iff they point opposite ways (the rulings cross: the
 *   edge of regression of a tangent developable lies on the face), or one
 *   vanishes (that edge is a rail). A band of a tangent developable clear
 *   of its edge, skinned between two curves on it, is one. Read only on
 *   rails whose tangent is exact in closed form (lines, arcs, ellipses,
 *   cubic Béziers), at the same 65 parameters the torsal development
 *   (`TorsalDevelopment.developTorsal`) screens, so the two agree: a face
 *   read as one develops exactly.
 *
 * Each is a polynomial identity in the rails' parameter, of degree at
 * most `2·6` for the rails a face carries (rational degree-6 Béziers the
 * highest), so it is checked at `IDENTITY_SAMPLES` parameters, more than
 * that degree: zero there to rounding, zero everywhere. The band is the
 * kernel's resolution (`RESOLUTION_REL`) of the pair's size, not an
 * approximation: a pair near a plane or a cylinder is not read as one.
 * @internal
 */
import { Matrix3, Vector3 } from './linear';
import { railDerivative, type RailCurveValue, type RailPairValue } from './RailPairEval';
import { railPoint } from './RailPairScale';
import { RESOLUTION_REL, TINY } from './tolerances/basis';
import { coordinateFloor, magnitudeFor } from './ScaleRelativeTolerance';

/** Two rows of ruling ends taken about the first (exact: nearby coordinates subtract exactly), the pair's size, and the least band its coordinates' rounding allows. */
interface Rows { a: readonly Vector3[]; b: readonly Vector3[]; size: number; floor: number }

/** More parameters than the degree of the identities checked (see the header). */
const IDENTITY_SAMPLES = 17;

function samples(rails: RailPairValue): Rows {
    const a: Vector3[] = [];
    const b: Vector3[] = [];
    for (let i = 0; i < IDENTITY_SAMPLES; i++) {
        const t = i / (IDENTITY_SAMPLES - 1);
        a.push(railPoint(rails.railA, t));
        b.push(railPoint(rails.railB, t));
    }
    return rows(a, b);
}

/**
 * Two rows of ruling ends, paired by index, taken about `a[0]`, and the
 * size of the pair they span. Far from the origin (a survey site) the
 * points carry their coordinates' rounding, which can pass the kernel's
 * resolution of the pair's size: `floor` is that rounding, and no band
 * below is narrower.
 */
function rows(a: readonly Vector3[], b: readonly Vector3[]): Rows {
    const o = a[0];
    const floor = coordinateFloor(magnitudeFor([...a, ...b]));
    const ca = a.map((p) => new Vector3().subVectors(p, o)), cb = b.map((p) => new Vector3().subVectors(p, o));
    let size = 0;
    for (const p of [...ca, ...cb]) size = Math.max(size, p.length());
    return { a: ca, b: cb, size, floor };
}

/**
 * How many ruling ends a caller reading rows of its own
 * ({@link railRowsArePlane}, {@link railRowsAreCylinder},
 * {@link railRowsAreCone}) samples on each rail: the count the pair
 * readings use.
 * @internal
 */
export const RAIL_ROW_SAMPLES = IDENTITY_SAMPLES;

/**
 * Do both rails lie in one plane (so the face is a plane)?
 * @internal
 */
export function railPairIsPlane(rails: RailPairValue): boolean {
    return planeRows(samples(rails));
}

/**
 * {@link railPairIsPlane} read off two rows of ruling ends (`a[i]` to
 * `b[i]`, the same count, {@link RAIL_ROW_SAMPLES} of each) instead of a
 * rail pair by value.
 * @internal
 */
export function railRowsArePlane(a: readonly Vector3[], b: readonly Vector3[]): boolean {
    return a.length === b.length && a.length > 1 && planeRows(rows(a, b));
}

function planeRows({ a, b, size, floor }: Rows): boolean {
    if (!(size > TINY)) return false;
    // Newell's normal of the outline A then B backwards: well conditioned
    // for any flat outline, whatever its first corners are.
    const loop = [...a, ...b.slice().reverse()];
    const n = new Vector3();
    const c = new Vector3();
    for (let i = 0; i < loop.length; i++) {
        const p = loop[i], q = loop[(i + 1) % loop.length];
        n.x += (p.y - q.y) * (p.z + q.z);
        n.y += (p.z - q.z) * (p.x + q.x);
        n.z += (p.x - q.x) * (p.y + q.y);
        c.add(p);
    }
    const len = n.length();
    if (!(len > TINY)) return false;
    n.divideScalar(len);
    c.divideScalar(loop.length);
    const band = Math.max(RESOLUTION_REL * size, floor);
    return loop.every((p) => Math.abs(n.dot(new Vector3().subVectors(p, c))) <= band);
}

/**
 * Are the rulings all parallel to one direction (a general cylinder)?
 * `rel` is the band as a fraction of the pair's size (see
 * {@link railRowsAreCylinder}).
 * A ruling of zero length is parallel to any: the rails may cross where a
 * wall pinches (a sweep round a corner tighter than the run before it,
 * `Sweep.pinchedMiter.test.ts`), and the identity still holds there. A
 * pair whose rulings all have no length is not read as one.
 * @internal
 */
export function railPairIsCylinder(rails: RailPairValue, rel = RESOLUTION_REL): boolean {
    return cylinderRows(samples(rails), rel);
}

/**
 * {@link railPairIsCylinder} read off two rows of ruling ends (see
 * {@link railRowsArePlane}). `rel` is the band as a fraction of the
 * rows' size: the kernel's resolution unless the caller reads a face to
 * its own band.
 * @internal
 */
export function railRowsAreCylinder(a: readonly Vector3[], b: readonly Vector3[], rel = RESOLUTION_REL): boolean {
    return a.length === b.length && a.length > 1 && cylinderRows(rows(a, b), rel);
}

function cylinderRows({ a, b, size, floor }: Rows, rel = RESOLUTION_REL): boolean {
    if (!(size > TINY)) return false;
    const rulings = a.map((p, i) => new Vector3().subVectors(b[i], p));
    const band = Math.max(rel * size, floor);
    const longest = rulings.reduce((best, r) => (r.length() > best.length() ? r : best));
    if (longest.length() <= band) return false;
    const d = longest.clone().normalize();
    return rulings.every((r) => new Vector3().crossVectors(r, d).length() <= band);
}

/**
 * Do all the rulings' lines pass through one point (a general cone)? A
 * cylinder (rulings parallel) is not one; read it with
 * {@link railPairIsCylinder} first.
 * @internal
 */
export function railPairIsCone(rails: RailPairValue): boolean {
    return coneRows(samples(rails));
}

/**
 * {@link railPairIsCone} read off two rows of ruling ends (see
 * {@link railRowsArePlane}).
 * @internal
 */
export function railRowsAreCone(a: readonly Vector3[], b: readonly Vector3[]): boolean {
    return a.length === b.length && a.length > 1 && coneRows(rows(a, b));
}

function coneRows({ a, b, size, floor }: Rows): boolean {
    if (!(size > TINY)) return false;
    const band = Math.max(RESOLUTION_REL * size, floor);
    const lines = a.map((p, i) => ({ p, d: new Vector3().subVectors(b[i], p) }));
    if (lines.some((l) => l.d.length() <= band)) return false;
    for (const l of lines) l.d.normalize();
    // Σ (I − d dᵀ) x = Σ (I − d dᵀ) p: the point nearest every line.
    const m = [0, 0, 0, 0, 0, 0, 0, 0, 0];
    const rhs = new Vector3();
    for (const { p, d } of lines) {
        const q = [1 - d.x * d.x, -d.x * d.y, -d.x * d.z, -d.y * d.x, 1 - d.y * d.y, -d.y * d.z, -d.z * d.x, -d.z * d.y, 1 - d.z * d.z];
        for (let k = 0; k < 9; k++) m[k] += q[k];
        rhs.x += q[0] * p.x + q[1] * p.y + q[2] * p.z;
        rhs.y += q[3] * p.x + q[4] * p.y + q[5] * p.z;
        rhs.z += q[6] * p.x + q[7] * p.y + q[8] * p.z;
    }
    const mat = new Matrix3().set(m[0], m[1], m[2], m[3], m[4], m[5], m[6], m[7], m[8]);
    // Rulings (nearly) parallel leave the system singular: no finite apex.
    if (Math.abs(mat.determinant()) <= RESOLUTION_REL * lines.length ** 3) return false;
    const apex = rhs.applyMatrix3(mat.invert());
    // An apex far beyond the face is a cylinder read through rounding.
    if (apex.distanceTo(a[0]) > size / RESOLUTION_REL) return false;
    const off = new Vector3();
    return lines.every(({ p, d }) => {
        off.subVectors(apex, p);
        return off.addScaledVector(d, -off.dot(d)).length() <= band * Math.max(1, apex.distanceTo(p) / size);
    });
}

/** The parameters the torsal development screens (`developTorsal`): `i / 64`. */
const TORSAL_SAMPLES = 65;

/** A rail whose tangent {@link railDerivative} gives in closed form, with no lazy chunk. */
function exactTangent(c: RailCurveValue): boolean {
    return c.type === 'arc' || c.type === 'ellipse' || c.type === 'bezier-cubic' || c.type === 'segment';
}

/**
 * Is the pair a developable surface with no singular point on the face
 * (a general developable: a band of a tangent developable clear of its
 * edge of regression, a cylinder or cone over any curve)? See the
 * header. Read only on rails with a closed-form tangent.
 * @internal
 */
export function railPairIsTorsal(rails: RailPairValue): boolean {
    if (!exactTangent(rails.railA) || !exactTangent(rails.railB)) return false;
    const { size, floor } = samples(rails);
    if (!(size > TINY)) return false;
    const band = Math.max(RESOLUTION_REL * size, floor);
    const n0 = new Vector3();
    const n1 = new Vector3();
    for (let i = 0; i < TORSAL_SAMPLES; i++) {
        const t = i / (TORSAL_SAMPLES - 1);
        const w = new Vector3().subVectors(railPoint(rails.railB, t), railPoint(rails.railA, t));
        const lw = w.length();
        if (!(lw > band)) return false;
        const a1 = railDerivative(rails.railA, t);
        const b1 = railDerivative(rails.railB, t);
        const la = a1.length();
        const lb = b1.length();
        if (!(la > 0) || !(lb > 0)) return false;
        n0.crossVectors(a1, w);
        n1.crossVectors(b1, w);
        // The torsal identity, as a volume sine (scale and speed free); the ruling turns by its ends' rounding over its length.
        if (Math.abs(a1.dot(n1)) / (la * lb * lw) > Math.max(RESOLUTION_REL, floor / lw)) return false;
        // A tangent plane at both ends of the ruling, the same way round.
        if (!(n0.length() > RESOLUTION_REL * la * lw) || !(n1.length() > RESOLUTION_REL * lb * lw)) return false;
        if (!(n0.dot(n1) > 0)) return false;
    }
    return true;
}
