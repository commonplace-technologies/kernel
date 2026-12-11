/**
 * ADR-134 D5 — the right circular cylinder or cone a face was known to lie
 * on when it came in, kept on the face (`Face.recognized`).
 *
 * The kernel holds a cylinder or cone wall as a ruled face, a cut ruled
 * face, or (when neither builds) a trimmed NURBS patch. Reading the
 * cylinder back off those shapes is a recognition with a tolerance
 * (`RailPairCircular`), and it can answer differently on import and on
 * export: a wall whose rails are the ellipses of a mitered corner, or a
 * patch, reads as no cylinder at all, so a file read and written again
 * came back with B-spline surfaces where it had cylinders. A source that
 * names the surface (STEP's `CYLINDRICAL_SURFACE` and `CONICAL_SURFACE`)
 * settles the question once: the answer is cached on the face.
 *
 * A cache is only ever a claim. A reader takes it only after checking the
 * face's own surface still lies on it ({@link recognizedFits}); an edit
 * that reshaped the face leaves a claim that fails the check and is then
 * ignored. A move, rotation, mirror or uniform scale of the whole face
 * carries it ({@link transformRecognized}); any other map clears it.
 * @internal
 */
import { Matrix3, Vector3, type Matrix4 } from '../math/linear';
import { UNIT_ZERO } from '../math/tolerances/basis';
import { hypot3 } from '../math/hypot';

/**
 * A right circular cylinder (`semiAngle` 0) or cone, in the mesh's frame.
 * `origin` is on the axis where the radius is `radius`; `axis` is unit and
 * runs the way the radius grows (either way for a cylinder); `x` is a unit
 * direction square to the axis (where the source put its seam).
 * @internal
 */
export interface RecognizedSurface {
    readonly type: 'cylinder' | 'cone';
    readonly origin: Vector3;
    readonly axis: Vector3;
    readonly x: Vector3;
    readonly radius: number;
    /** 0 for a cylinder; in `(0, π/2)` for a cone. */
    readonly semiAngle: number;
}

/**
 * The JSON shape of a {@link RecognizedSurface}.
 * @internal
 */
export interface RecognizedSurfaceJSON {
    type: 'cylinder' | 'cone';
    origin: [number, number, number];
    axis: [number, number, number];
    x: [number, number, number];
    radius: number;
    semiAngle: number;
}

/** How far a uniform map's three column lengths, and their pairwise dot products, may differ, relative to the scale. */
const SIMILARITY_REL = UNIT_ZERO;

/** How far from 1 a unit vector's squared length can be from rounding alone (a few units in the last place). */
const UNIT_LENGTH_SQ_ROUNDING = 8 * Number.EPSILON;

/**
 * The distance from `p` to the surface: to the cylinder, or to the
 * nappe of the cone that holds `origin`'s circle (in the half-plane
 * through the axis and `p`, the distance to the generator line).
 * @internal
 */
export function recognizedDistance(r: RecognizedSurface, p: Vector3): number {
    const dx = p.x - r.origin.x, dy = p.y - r.origin.y, dz = p.z - r.origin.z;
    const z = dx * r.axis.x + dy * r.axis.y + dz * r.axis.z;
    const rho = hypot3(dx - z * r.axis.x, dy - z * r.axis.y, dz - z * r.axis.z);
    if (r.type === 'cylinder') return Math.abs(rho - r.radius);
    const c = Math.cos(r.semiAngle), s = Math.sin(r.semiAngle);
    return Math.abs((rho - r.radius) * c - z * s);
}

/**
 * Does every point lie on the surface within `tol`? The caller samples
 * the face's own surface (not its loops), so a check passes only when the
 * surface is the recognized one, not merely near it at the boundary.
 * @internal
 */
export function recognizedFits(r: RecognizedSurface, points: Iterable<Vector3>, tol: number): boolean {
    let any = false;
    for (const p of points) {
        any = true;
        if (!(recognizedDistance(r, p) <= tol)) return false;
    }
    return any;
}

/**
 * The surface's outward sense at `at` for a face whose outward normal there
 * is `outward`: `true` when that normal points away from the axis (the
 * analytic surface's own normal, STEP's convention). `null` when the normal
 * runs along the axis there (no sense can be read).
 * @internal
 */
export function recognizedSense(r: RecognizedSurface, at: Vector3, outward: Vector3): boolean | null {
    const rel = at.clone().sub(r.origin);
    const radial = rel.addScaledVector(r.axis, -rel.dot(r.axis));
    const along = outward.dot(radial);
    return Math.abs(along) > 0 ? along > 0 : null;
}

/**
 * The surface under `m` when `m` is a similarity (a move, a rotation, a
 * mirror, a uniform scale, or any product of them); `null` otherwise, when
 * the image is no longer a circular cylinder or cone.
 * @internal
 */
export function transformRecognized(r: RecognizedSurface, m: Matrix4): RecognizedSurface | null {
    const l = new Matrix3().setFromMatrix4(m);
    const e = l.elements;
    const c0 = new Vector3(e[0], e[1], e[2]), c1 = new Vector3(e[3], e[4], e[5]), c2 = new Vector3(e[6], e[7], e[8]);
    const k = c0.length();
    const band = SIMILARITY_REL * k * k;
    if (!(k > 0)
        || Math.abs(c1.lengthSq() - k * k) > band || Math.abs(c2.lengthSq() - k * k) > band
        || Math.abs(c0.dot(c1)) > band || Math.abs(c0.dot(c2)) > band || Math.abs(c1.dot(c2)) > band) return null;
    const axis = r.axis.clone().applyMatrix3(l).normalize();
    const x = r.x.clone().applyMatrix3(l).normalize();
    return { type: r.type, origin: r.origin.clone().applyMatrix4(m), axis, x, radius: r.radius * k, semiAngle: r.semiAngle };
}

/**
 * A copy sharing no vector with `r`.
 * @internal
 */
export function cloneRecognized(r: RecognizedSurface): RecognizedSurface {
    return { type: r.type, origin: r.origin.clone(), axis: r.axis.clone(), x: r.x.clone(), radius: r.radius, semiAngle: r.semiAngle };
}

/**
 * The saved form of a {@link RecognizedSurface}.
 * @internal
 */
export function recognizedToJSON(r: RecognizedSurface): RecognizedSurfaceJSON {
    const t = (v: Vector3): [number, number, number] => [v.x, v.y, v.z];
    return { type: r.type, origin: t(r.origin), axis: t(r.axis), x: t(r.x), radius: r.radius, semiAngle: r.semiAngle };
}

/**
 * A saved {@link RecognizedSurface}, or `undefined` for anything malformed (the field is then left off).
 * @internal
 */
export function parseRecognized(raw: unknown): RecognizedSurface | undefined {
    if (!raw || typeof raw !== 'object') return undefined;
    const o = raw as Record<string, unknown>;
    const vec = (a: unknown): Vector3 | null => (Array.isArray(a) && a.length === 3 && a.every((n) => typeof n === 'number' && Number.isFinite(n))
        ? new Vector3(a[0] as number, a[1] as number, a[2] as number) : null);
    const origin = vec(o.origin), axis = vec(o.axis), x = vec(o.x);
    const radius = o.radius, semiAngle = o.semiAngle;
    if ((o.type !== 'cylinder' && o.type !== 'cone') || !origin || !axis || !x) return undefined;
    if (typeof radius !== 'number' || !(radius >= 0) || !Number.isFinite(radius)) return undefined;
    if (typeof semiAngle !== 'number' || !(semiAngle >= 0 && semiAngle < Math.PI / 2)) return undefined;
    if (o.type === 'cylinder' ? semiAngle !== 0 : !(semiAngle > 0)) return undefined;
    if (!(axis.lengthSq() > 0) || !(x.lengthSq() > 0)) return undefined;
    return { type: o.type, origin, axis: unitAsSaved(axis), x: unitAsSaved(x), radius, semiAngle };
}

/**
 * `v` made unit, kept as saved when it already is to the last bits:
 * normalizing a vector that is unit only to rounding can move its last
 * digit, and then a load would not read back what was saved (a state
 * written in place must read as its load, `LoadEquivalence.ts`).
 */
function unitAsSaved(v: Vector3): Vector3 {
    return Math.abs(v.lengthSq() - 1) <= UNIT_LENGTH_SQ_ROUNDING ? v : v.normalize();
}
