import { projectToRailPair } from '../math/RailPairEval';
import { railPairScale } from '../math/RailPairScale';
import { TRIM_EDGE_SAG_REL } from '../math/tolerances/halfEdge';
import { Box3 } from '../math/linear';
import { planarityBand } from '../math/ScaleRelativeTolerance';
import { hasRails } from './FaceSurface';
import { sampleHalfEdgeUniform } from './EdgeTessellation';
import { computeNewellNormal } from './PlanarProjection';
import { getPlanarityRel } from './useExactTopology';
import type { Face, HalfEdgeMesh, Vertex } from './HalfEdgeMesh';
import { distanceToRailSurface } from './RailSurfaceDistance';

/**
 * Does the straight chord between `v1` and `v2` leave the surface of the
 * `trimmed-rail` face `face` (a curved wall: two arcs ruled together)?
 * Two points of such a face's boundary are joined on the surface only
 * along a ruling or a curve; a straight chord between two points of an
 * arc runs under the wall, and splitting the face along it left a piece
 * whose boundary is off its surface (validator rule 21). `makeFaceEdge`
 * draws it as a line, not a split.
 * @internal
 */
export function chordLeavesTrimmedRailSurface(face: Face, v1: Vertex, v2: Vertex): boolean {
    const surface = face.surface;
    if (surface.kind !== 'trimmed-rail') return false;
    const tol = TRIM_EDGE_SAG_REL * railPairScale(surface.rails);
    if (!(tol > 0)) return false;
    const a = v1.position, b = v2.position;
    for (const t of [0.25, 0.5, 0.75]) {
        const p = a.clone().lerp(b, t);
        if (projectToRailPair(surface.rails, p).dist > tol) return true;
    }
    return false;
}

/** Samples per rail {@link chordLeavesCurvedRailFace} reads to tell a flat face. */
const RAIL_SAMPLES = 17;

/**
 * The same question for a ruled face whose rails are curved (`ruled` or
 * `developable-bezier` with a Bezier, arc or other curved rail: a wall
 * bent along its rails). Two corners of such a face are joined on its
 * surface only along a ruling; a straight chord across the rulings (a
 * corner-to-corner diagonal of a bent wall) runs under the wall, and
 * splitting the face along it made two `planar` pieces whose outlines,
 * bounded by a curved rail, are not flat (validator rule 24, fuzz hunt
 * bucket 221df4f484). The chord is drawn as a line, as it is under a
 * `trimmed-rail` wall. A twisted quad with straight rails is not judged
 * here: its diagonal makes two flat triangles. Nor is a flat face with
 * curved rails, which the flat-face chord tests judge.
 *
 * The chord is sampled at its quarter points and each is projected onto
 * the face's rail surface (a coarse sample of rulings refined by
 * golden-section search, `projectPointToRuledUV`);
 * one farther than the trim-sag band of the face's extent is off it.
 * @internal
 */
export function chordLeavesCurvedRailFace(mesh: HalfEdgeMesh, face: Face, v1: Vertex, v2: Vertex): boolean {
    const surface = face.surface;
    if (!hasRails(surface)) return false;
    if (surface.railA.curve.type === 'line' && surface.railB.curve.type === 'line') return false;
    // Rails in one plane (within the planarity band validator rule 24
    // reads): the face is flat, and the flat-face chord tests judge it (a
    // diagonal a rail bulges across is refused there).
    const rails = [surface.railA, surface.railB].map((h) => (h.twin ? sampleHalfEdgeUniform(h, RAIL_SAMPLES, mesh) : null));
    if (!rails[0] || !rails[1]) return false;
    const pts = [...rails[0], ...rails[1]];
    const box = new Box3().setFromPoints(pts);
    const extent = box.max.distanceTo(box.min);
    const n = computeNewellNormal(pts);
    if (n.lengthSq() > 0) {
        n.normalize();
        const band = planarityBand(extent, getPlanarityRel());
        if (pts.every((p) => Math.abs(p.clone().sub(pts[0]).dot(n)) <= band)) return false;
    }
    const tol = TRIM_EDGE_SAG_REL * extent;
    if (!(tol > 0)) return false;
    const a = v1.position, b = v2.position;
    for (const t of [0.25, 0.5, 0.75]) {
        const off = distanceToRailSurface(mesh, face, a.clone().lerp(b, t));
        if (off !== null && off > tol) return true;
    }
    return false;
}
