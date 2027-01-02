/**
 * A `SURFACE_OF_REVOLUTION` whose profile is a whole circle in a plane
 * through the axis, off it: a whole torus, closed both ways, recognized
 * as the one it is (ADR-134, "recognize, don't add"), so its faces are
 * read as a `TOROIDAL_SURFACE`'s are, in `(θ, m)`, with the reader's own
 * seams. ABC 00069314: a quarter of a
 * ring's tube, written as a `FACE_SURFACE` with no pcurves, whose loop runs
 * along the profile's seam (the ring's outer equator) and across the
 * turn's: read as the revolution's NURBS form, closed both ways, no seam
 * crossing could be fitted, and the body was left out.
 *
 * The profile must be a whole circle within `tol` (a B-spline one: through
 * three of its points, then checked along it), and its plane must hold the
 * axis. A revolution of an arc is open one way and its NURBS form is read
 * as it is.
 * @internal
 */
import type { ImportNurbsCurve } from '../importNurbs';
import { nurbsCurveDomain, nurbsCurvePoint } from '../importNurbs';
import type { Vec3 } from '../ImportIR';
import { pointsDiagonal, vec, type StepGeometry } from './stepGeometry';
import type { StepEntity } from '../../StepFile';
import { STEP_FIT_REL } from '../../../math/tolerances/io';
import { RevolvedSurface } from './stepSurface';

/** Points along the profile it is held to its circle at. */
const SAMPLES = 32;

const dist = (a: Vec3, b: Vec3) => Math.hypot(...vec.sub(a, b));

/**
 * The torus that `c` turned about the axis through `o` along `z`
 * is, within `tol`, and whether the revolution's own normal (`σ_u × σ_v`,
 * ISO 10303-42) points out of it, as the analytic surface's does; null for
 * another profile.
 * @internal
 */
export function revolvedCircle(c: ImportNurbsCurve, o: Vec3, z: Vec3, tol: number): { surface: RevolvedSurface; outward: boolean } | null {
    const [t0, t1] = nurbsCurveDomain(c);
    if (!(t1 > t0)) return null;
    const at = (f: number) => nurbsCurvePoint(c, t0 + f * (t1 - t0));
    // A whole circle only: an arc's revolution is open one way, and its NURBS form reads as it is.
    if (dist(at(0), at(1)) > tol) return null;
    const p = at(0), q = at(1 / 3), s = at(2 / 3);
    // A straight profile (a cone's or a cylinder's) is no circle, however large.
    const chord = vec.sub(at(1), p), cc = vec.dot(chord, chord);
    const offChord = (x: Vec3) => { const w = vec.sub(x, p); return cc > 0 ? Math.hypot(...vec.sub(w, vec.mul(chord, vec.dot(w, chord) / cc))) : Math.hypot(...w); };
    if (Array.from({ length: SAMPLES + 1 }, (_, k) => at(k / SAMPLES)).every((x) => offChord(x) <= tol)) return null;
    const a = vec.sub(q, p), b = vec.sub(s, p), axb = vec.cross(a, b), d = vec.dot(axb, axb);
    if (!(d > 0)) return null;
    // The center from p: ((|a|² b − |b|² a) × (a × b)) / (2 |a × b|²).
    const center = vec.add(p, vec.mul(vec.cross(vec.sub(vec.mul(b, vec.dot(a, a)), vec.mul(a, vec.dot(b, b))), axb), 1 / (2 * d)));
    const n = vec.unit(axb), r = dist(center, p);
    for (let k = 0; k <= SAMPLES; k++) {
        const x = at(k / SAMPLES);
        if (Math.abs(dist(x, center) - r) > tol || Math.abs(vec.dot(vec.sub(x, center), n)) > tol) return null;
    }
    const zz = vec.unit(z);
    // The plane holds the axis: its normal square to it, the axis's point in it.
    if (Math.abs(vec.dot(n, zz)) * r > tol || Math.abs(vec.dot(vec.sub(o, center), n)) > tol) return null;
    const foot = vec.add(o, vec.mul(zz, vec.dot(vec.sub(center, o), zz)));
    const out = vec.sub(center, foot), rc = Math.hypot(...out);
    // A sphere's revolution (its circle's center on the axis) is read as its NURBS form already, poles and all.
    if (!(rc > tol)) return null;
    const x = vec.unit(out);
    const surface = new RevolvedSurface('TOROIDAL_SURFACE', { o: foot, x, y: vec.cross(zz, x), z: zz }, { kind: 'circle', rc, a: r });
    // σ_u turns the point about the axis; σ_v runs along the profile. Taken where the profile is farthest from the axis.
    let best = 0, far = -1;
    for (let k = 0; k < SAMPLES; k++) {
        const y = at((k + 1 / 2) / SAMPLES), rho = Math.hypot(...vec.cross(vec.sub(y, o), zz));
        if (rho > far) { far = rho; best = (k + 1 / 2) / SAMPLES; }
    }
    const h = 1 / (4 * SAMPLES), pt = at(best);
    const su = vec.cross(zz, vec.sub(pt, o)), sv = vec.sub(at(best + h), at(best - h));
    return { surface, outward: vec.dot(vec.cross(su, sv), vec.sub(pt, center)) > 0 };
}

/**
 * {@link revolvedCircle} of a `SURFACE_OF_REVOLUTION` entity, within the
 * reader's fit tolerance `fitTol` (or the import's fit of the profile's
 * size, if larger).
 * @internal
 */
export function revolvedCircleOf(g: StepGeometry, e: StepEntity, fitTol: number): ReturnType<typeof revolvedCircle> {
    const { nurbs: c } = g.curve(e.args[1]);
    if (!c) return null;
    const ax = g.entity(e.args[2], 'AXIS1_PLACEMENT');
    const z: Vec3 = ax.args[2]?.k === 'ref' ? g.direction(ax.args[2]) : [0, 0, 1];
    return revolvedCircle(c, g.point(ax.args[1]), z, Math.max(fitTol, STEP_FIT_REL * pointsDiagonal(c.controls)));
}
