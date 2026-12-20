/**
 * Whether a face is a circular cylinder or cone, read off its rails
 * (ADR-134 D2): the one recognizer, `circularRailPair`, asked of the rail
 * pair the face lies on. A `ruled` face's pair is its two rail edges'
 * own curves (`railPairOfFace`); a `trimmed-rail` face carries it by
 * value. Analysis (Buildability, the unfold) reads the frame here and
 * does not re-derive "is this a cylinder" from samples.
 * @module
 */
import type { Face } from '../half-edge/HalfEdgeMesh';
import { railPairOfFace } from '../half-edge/RailPairOfFace';
import { circularRailPair, type CircularRailPair } from '../math/RailPairCircular';

/**
 * The face as a circular cylinder or cone (axis frame, the two rings'
 * radii and heights, the sweep), or `null` when it is not one, or not a
 * rail-pair face.
 * @internal
 */
export function circularFace(face: Face): CircularRailPair | null {
    const k = face.surface.kind;
    if (k !== 'ruled' && k !== 'trimmed-rail' && k !== 'developable-bezier') return null;
    const pair = railPairOfFace(face);
    return pair ? circularRailPair(pair.rails) : null;
}
