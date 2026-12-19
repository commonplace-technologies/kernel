/**
 * Whether a ruled face's rails are two straight lines on one plane.
 *
 * ADR-003 gives every four-sided face rails, flat or not, so a box side or
 * a drawn rectangle is a `ruled` face between two straight rails (its
 * grain, ADR-004). The ruled surface between two straight rails whose four
 * ends lie on one plane is that plane: every ruling lies in it, and the
 * face has no twist for extra samples along its rails to capture.
 */
import type { HalfEdge } from './HalfEdgeMesh';
import { cornersEffectivelyPlanar } from '../math/NonDegenerateTriple';

/**
 * Least samples a rail takes where a ruled face may twist (the strip
 * tessellator's `MIN_RULED_SUBDIVISIONS` and ADR-006 H5b's outer-loop
 * walker), and the least rulings the curvature view draws on a flat face's
 * grain. Straight rails give only their two ends; eight samples (seven
 * quads, 14 triangles) capture moderate twist at negligible cost.
 * @internal
 */
export const MIN_RULED_RAIL_SAMPLES = 8;

/**
 * Whether `railA` and `railB` are both straight and their four ends lie on
 * one plane (`cornersEffectivelyPlanar`, the band `isEffectivelyPlanar`
 * reads): the face between them is drawn as one quad.
 * @internal
 */
export function straightRailsFlat(railA: HalfEdge, railB: HalfEdge): boolean {
    if (railA.curve.type !== 'line' || railB.curve.type !== 'line') return false;
    const a0 = railA.twin?.vertex.position, b0 = railB.twin?.vertex.position;
    if (!a0 || !b0) return false;
    return cornersEffectivelyPlanar([a0, railA.vertex.position, b0, railB.vertex.position]);
}
