/**
 * Plan 202 K7 (§3, §5 "Flat pattern, unfold, Buildability"): the
 * paper half of a face's developability certificate, read in closed form
 * off what the face is: `constructed` (a plane, Lang–Röschel rails, a
 * tangent developable, a cut of one) or `recognized` (a circular cylinder
 * or cone, a general cylinder or cone, or a general developable clear of
 * its edge of regression, by an exact test on its rails).
 * Anything else is `null` here; `DevelopabilityCertificate` then measures
 * it (`measured` or `none`), and `Buildability` reads its class.
 *
 * It is its own module so `Buildability` can read it first without a
 * cycle (`DevelopabilityCertificate` reads `Buildability` for the
 * measured half).
 * @internal
 */
import type { Face, HalfEdgeMesh } from '../half-edge/HalfEdgeMesh';
import { FACE_KIND_CARRIER } from '../half-edge/FaceCarrier';
import { railPairOfFace } from '../half-edge/RailPairOfFace';
import { isEffectivelyPlanar } from '../half-edge/RuledSurface';
import { railPairIsCone, railPairIsCylinder, railPairIsPlane, railPairIsTorsal } from '../math/RailPairRecognise';
import { railIsPoint, railPoint, type RailPairValue } from '../math/RailPairSurface';
import { cornersEffectivelyPlanar } from '../math/NonDegenerateTriple';
import { circularFace } from './CircularFace';

/**
 * A face that is paper: how it is known, and whether it is flat.
 * @internal
 */
export interface PaperReading {
    certificate: 'constructed' | 'recognized';
    /** A plane (the `planar` kind, or a rail pair lying in one plane). */
    flat: boolean;
}

/**
 * The paper reading of `face`, or `null` when no closed form shows it is
 * paper. A `host-patch` is read as its host; one whose host is gone is
 * `null`.
 * @internal
 */
export function paperReading(mesh: HalfEdgeMesh, face: Face): PaperReading | null {
    let f = face;
    if (f.surface.kind === 'host-patch') {
        const host = mesh.faces.get(f.surface.hostFaceId);
        if (!host) return null;
        f = host;
    }
    const s = f.surface;
    if (s.kind === 'planar') return { certificate: 'constructed', flat: true };
    if (FACE_KIND_CARRIER[s.kind].certificate === 'constructed') return { certificate: 'constructed', flat: false };
    if (s.kind === 'trimmed-patch' && s.patch.kind === 'tangent-developable') return { certificate: 'constructed', flat: false };
    // A flat face stored as a rail pair (two straight coplanar rails, or a
    // flat ruled chain) is a plane: the kernel tags many drawn rectangles
    // and box sides this way.
    if ((s.kind === 'ruled' || s.kind === 'ruled-chain') && isEffectivelyPlanar(mesh, f)) return { certificate: 'constructed', flat: true };
    if (s.kind !== 'ruled' && s.kind !== 'trimmed-rail') return null;
    const pair = railPairOfFace(f);
    if (pair && railPairIsPlane(pair.rails)) return { certificate: 'constructed', flat: true };
    // A cut keeps its certificate: a piece of a quad between straight
    // rails carries the quad's rails, whose ends are its corners, so it is
    // read the way the quad was (a wall turned a hair, 1e-7 rad, is a
    // plane to the corner band but not to rounding).
    if (s.kind === 'trimmed-rail' && s.sourceKind === 'ruled' && straightRailEnds(s.rails)) {
        const { railA, railB } = s.rails;
        if (cornersEffectivelyPlanar([railPoint(railA, 0), railPoint(railA, 1), railPoint(railB, 1), railPoint(railB, 0)])) {
            return { certificate: 'constructed', flat: true };
        }
    }
    // A cut Lang–Röschel face keeps its construction.
    if (s.kind === 'trimmed-rail' && s.sourceKind === 'developable-bezier') return { certificate: 'constructed', flat: false };
    // A cone's tip (one rail a point) is a cone.
    if (s.kind === 'trimmed-rail' && (railIsPoint(s.rails.railA) || railIsPoint(s.rails.railB))) return { certificate: 'recognized', flat: false };
    if (circularFace(f)) return { certificate: 'recognized', flat: false };
    // Rulings all one way (a folded cubic crease's sides), or all through
    // one apex (an oblique cone): a general cylinder or cone.
    if (pair && (railPairIsCylinder(pair.rails) || railPairIsCone(pair.rails))) return { certificate: 'recognized', flat: false };
    // Any other developable with no singular point on the face: a band of
    // a tangent developable clear of its edge of regression (Skin between
    // two curves on it), a cylinder or cone over a curve not read above.
    if (pair && railPairIsTorsal(pair.rails)) return { certificate: 'recognized', flat: false };
    return null;
}

/** Are both rails straight (a line rail, captured by value as a segment)? */
function straightRailEnds(rails: RailPairValue): boolean {
    return rails.railA.type === 'segment' && rails.railB.type === 'segment';
}
