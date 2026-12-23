/**
 * Where a run of chords along a re-fitted wall turns from a ruling onto a
 * section across the rulings: a corner of the face, not a bend of a curve
 * the soup chorded.
 *
 * The re-fit (`TrimmedRailRefit.restoreCurves`) reads a run of chords
 * between two vertices that nothing else is attached to as one curve. A
 * plane through a ruling of a hyperbolic paraboloid meets it in that
 * ruling and a line of the other family (the section is a degenerate
 * conic): the wall and the flat face across share a ruling and a section
 * meeting at a corner, which has nothing else attached. Read as one run,
 * the corner became a node of a single `surface-intersection` edge that
 * turns sharply there, and the faces' triangulation cut across it (fuzz
 * hunt bucket d288001ffe: a push of a flat face by two micrometers
 * rebuilt the solid). Each piece alone is what `fitRun` reads (a ruling,
 * or a rail section), so the corner ends the run.
 *
 * Read in the wall's own `(u, v)`, not by distance to the wall: a chord of
 * a curve two crossed cylinders share, at building scale, lies within the
 * on-surface tolerance of either wall although it is no ruling.
 * @internal
 */
import type { UvPoint } from '../math/RuledStripTrim';

/**
 * Whether the chords `from → at` and `at → to`, given by their ends'
 * `(u, v)` on the wall, are a ruling (`u` constant) and a section
 * (`v` constant), one after the other in either order, to within `eps`.
 * @internal
 */
export function turnsFromRulingToSection(from: UvPoint, at: UvPoint, to: UvPoint, eps: number): boolean {
    const ruling = (p: UvPoint, q: UvPoint): boolean => Math.abs(p[0] - q[0]) <= eps && Math.abs(p[1] - q[1]) > eps;
    const section = (p: UvPoint, q: UvPoint): boolean => Math.abs(p[1] - q[1]) <= eps && Math.abs(p[0] - q[0]) > eps;
    return (ruling(from, at) && section(at, to)) || (section(from, at) && ruling(at, to));
}
