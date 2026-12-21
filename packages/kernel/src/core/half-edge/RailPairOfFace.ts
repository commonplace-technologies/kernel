/**
 * A rail-pair face's surface, captured by value.
 *
 * A `ruled` / `developable-bezier` face reads its surface off two of its
 * own boundary half-edges. Anything that is about to change those edges
 * (split them, cut them away) and wants the face to stay on its surface
 * captures the pair first and makes the face a `trimmed-rail`
 * (`FaceSurface.ts`), which carries the pair itself.
 *
 * Eager: `splitEdge` reads it. Pure sampling and fitting; nothing here
 * needs the lazy `trimmed-rail` implementation.
 * @internal
 */
import { Vector3 } from '../math/linear';
import type { Face, HalfEdge } from './HalfEdgeMesh';
import { hasRails } from './FaceSurface';
import { sampleHalfEdgeUniform } from './EdgeTessellation';
import { fitRailToSamples, type RailPairValue } from '../math/RailPairSurface';
import { TOLERANCES } from '../math/KernelTolerances';
import { newellNormal } from './ShortCurvedLoop';
import { scaleFor } from '../math/ScaleRelativeTolerance';
import { TINY } from '../math/tolerances/basis';
import { curveEndTolerance } from './CurveEndChecks';
import { vertexCheckBand } from './TouchBand';

/**
 * How far a rail edge's vertices may stand off its curve: the band rule
 * 31 (`MeshValidator.checkCurveEnds`, a curve's ends at its vertices)
 * gives each end, widened by the vertex's band (`TouchBand`). Read over
 * the box rule 31 reads: an arc's whole circle, a Bézier's controls, not
 * only the samples of the piece. Read over the samples alone it was
 * narrower than the rule's, and an imported cylinder wall whose arcs end
 * 3e-11 off their vertices (valid by rule 31) gave no rail pair: split by
 * a cut, it was made `planar`, and the cut refused as a flat face that
 * is not flat (ABC 0007 00077020, a box subtract).
 */
function endBand(h: HalfEdge, samples: readonly Vector3[]): number {
    return railEndBand(h, samples) + Math.max(vertexCheckBand(h.vertex), h.twin ? vertexCheckBand(h.twin.vertex) : 0);
}

/**
 * The band rule 31 gives a rail edge's curve end at its vertex, beyond
 * the vertex's own: twice the rounding band of the box the rule reads (its
 * ends, an arc's whole circle, a Bézier's controls; `samples`, when given,
 * the points sampled along it).
 * @internal
 */
export function railEndBand(h: HalfEdge, samples: readonly Vector3[] = []): number {
    const c = h.curve;
    const box: Vector3[] = [...samples, h.vertex.position];
    if (h.twin) box.push(h.twin.vertex.position);
    if (c.type === 'arc') box.push(c.center.clone().addScalar(c.radius), c.center.clone().subScalar(c.radius));
    else if (c.type === 'bezier-cubic' || c.type === 'rational-bezier-cubic' || c.type === 'bezier-general' || c.type === 'rational-bezier-general') box.push(...c.controls);
    return 2 * curveEndTolerance(box);
}

/** Samples per rail when a face's rails are captured by value. */
const RAIL_FIT_SAMPLES = 17;

/**
 * The rail pair a face's surface is, by value: a `trimmed-rail` face's
 * own, or one fitted to a `ruled` / `developable-bezier` face's two rail
 * edges, paired the way the kernel pairs them. `null` for any other
 * kind, or rails the by-value form does not carry.
 *
 * The pair is fitted to rail A as the face's loop walks it and rail B
 * walked the other way, so `u` runs along rail A, `v` from A to B, and
 * the face's own four-sided loop is counter-clockwise in `(u, v)`: the
 * `trimmed-rail` convention, with no further flip. On a closed band
 * (both rails self-loops) both rails start at the seam ruling.
 * @internal
 */
export function railPairOfFace(
    face: Face,
): { rails: RailPairValue; sourceKind: 'ruled' | 'developable-bezier' } | null {
    const s = face.surface;
    if (s.kind === 'trimmed-rail') return { rails: s.rails, sourceKind: s.sourceKind };
    if (!hasRails(s)) return null;
    if (s.railA.face !== face || s.railB.face !== face) return null;
    const a = sampleHalfEdgeUniform(s.railA, RAIL_FIT_SAMPLES);
    const b = sampleHalfEdgeUniform(s.railB, RAIL_FIT_SAMPLES).slice().reverse();
    let extent = 0;
    for (const p of [...a, ...b]) extent = Math.max(extent, p.distanceTo(a[0]));
    const tol = 0.1 * TOLERANCES.railSurfaceIncidenceRel * Math.max(extent, TINY);
    const railA = fitRailToSamples(s.railA.curve, a, tol, endBand(s.railA, a));
    const railB = fitRailToSamples(s.railB.curve, b, tol, endBand(s.railB, b));
    if (!railA || !railB) return null;
    return { rails: { railA, railB }, sourceKind: s.kind === 'developable-bezier' ? 'developable-bezier' : 'ruled' };
}

/**
 * What a rail-pair face becomes when its outline is about to stop being
 * the four edges its descriptor names (`splitEdge` on one of them): the
 * pair by value, to make it a `trimmed-rail`, or `null` when `planar` is
 * the honest answer.
 *
 * `planar` is honest for a face whose surface is a plane: an ADR-003
 * quad between straight rails, or a flat face between curved ones (its
 * rails in one plane, {@link railsSpanPlane}). It is not for a curved
 * wall (a cylinder raised from a circle, a cone, a twisted quad), whose
 * surface would be lost, nor for any face whose loop runs both ways along
 * a seam (`seam`): a flat face may not carry a twin pair (validator rule
 * 13), and a closed band does.
 *
 * Read off the rails, not the outline against the 1 % planarity band: a
 * narrow slice of a cylinder (DeepCAD 0090-00903160: 17° of a round wall
 * r = 0.04, 0.03 tall) bows less than 1 % of its size, and was made
 * `planar` with its two arcs when a join split one of its straight edges.
 * The BSP then cut it as a plane into fifty facets that the curved re-fit
 * did not count, since no curved face was their source (a push reported
 * nothing left faceted with fifty facets in its result). The rails are
 * exact curves: they span a plane only to rounding, the band in which the
 * BSP tessellation reads a ruled face as flat (`FlatRailPair`).
 *
 * `loop` is the face's outer loop, read before the change.
 * @internal
 */
export function railPairToKeep(
    face: Face,
    loop: readonly HalfEdge[],
): { rails: RailPairValue; sourceKind: 'ruled' | 'developable-bezier' } | null {
    const s = face.surface;
    if (!hasRails(s)) return null;
    const curved = s.railA.curve.type !== 'line' || s.railB.curve.type !== 'line';
    const loopSet = new Set(loop);
    const seam = loop.some((h) => !!h.twin && loopSet.has(h.twin));
    if (!curved && !seam) return null;
    if (!seam && railsSpanPlane(s.railA, s.railB)) return null;
    return railPairOfFace(face);
}

/**
 * Do two rail edges lie in one plane: rail A out and rail B back, each
 * sampled, within the rail-surface incidence band of their extent of the
 * plane through their mean with Newell's normal?
 */
function railsSpanPlane(railA: HalfEdge, railB: HalfEdge): boolean {
    const pts = [...sampleHalfEdgeUniform(railA, RAIL_FIT_SAMPLES), ...sampleHalfEdgeUniform(railB, RAIL_FIT_SAMPLES).slice().reverse()];
    if (pts.length < 3) return true;
    const n = newellNormal(pts);
    const len = n.length();
    if (!(len > 0) || !Number.isFinite(len)) return false;
    n.divideScalar(len);
    const c = new Vector3();
    for (const q of pts) c.add(q);
    c.divideScalar(pts.length);
    const tol = TOLERANCES.railSurfaceIncidenceRel * Math.max(scaleFor(pts), TINY);
    return pts.every((q) => Math.abs(n.x * (q.x - c.x) + n.y * (q.y - c.y) + n.z * (q.z - c.z)) <= tol);
}

