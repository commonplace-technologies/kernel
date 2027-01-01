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
import {
    RAIL_ROW_SAMPLES, railPairIsCone, railPairIsCylinder, railPairIsPlane, railPairIsTorsal,
    railRowsAreCone, railRowsAreCylinder, railRowsArePlane,
} from '../math/RailPairRecognize';
import { sampleHalfEdgeUniform } from '../half-edge/EdgeTessellation';
import { railIsPoint, railPairSignature, railPoint, type RailPairValue } from '../math/RailPairSurface';
import { cornersEffectivelyPlanar } from '../math/NonDegenerateTriple';
import { circularFace } from './CircularFace';
import { facePlanarityBand, scaleFor } from '../math/ScaleRelativeTolerance';
import { TOLERANCES } from '../math/KernelTolerances';
import type { ArcCurve } from '../half-edge/EdgeCurve';
import { Vector3 } from '../math/linear';
import { APPROXIMATION_REL, RESOLUTION_REL } from '../math/tolerances/basis';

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
    if (!pair && s.kind === 'ruled') {
        const swept = unpairedRailReading(f);
        if (swept) return swept;
    }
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
    // A cut keeps its certificate here too: a rim re-fitted through ends
    // welded a hair apart (a cylinder cut by a box turned 1e-7 rad, one end
    // on the box's edge and one on the cylinder's own) is coaxial with the
    // other rim within the face's band, not to rounding.
    if (pair && coaxialArcsWithinBand(pair.rails)) return { certificate: 'recognized', flat: false };
    // Rulings all one way (a folded cubic crease's sides), or all through
    // one apex (an oblique cone): a general cylinder or cone.
    if (pair && (railPairIsCylinder(pair.rails) || railPairIsCone(pair.rails))) return { certificate: 'recognized', flat: false };
    // Two rows of one general cylinder, each lifted along its normal (a
    // turning-frame sweep's wall along a flat curve, `SweepPlanarCurve.ts`),
    // or of any developable lifted by one offset (a cone's wall pushed in).
    if (s.kind === 'trimmed-rail' && offsetRowsOfOneDevelopable(s.rails)) return { certificate: 'recognized', flat: false };
    // Any other developable with no singular point on the face: a band of
    // a tangent developable clear of its edge of regression (Skin between
    // two curves on it), a cylinder or cone over a curve not read above.
    if (pair && railPairIsTorsal(pair.rails)) return { certificate: 'recognized', flat: false };
    // A plane to the corner band or a general cylinder to the face's
    // band, as the unpaired reading ends: a push carries a rail's curve along the push while the
    // rail's ends slide along walls that do not hold the push direction,
    // so one rail's plane turns 9e-8 rad off the other's.
    if (pair && cornersEffectivelyPlanar(railRows(pair.rails))) return { certificate: 'constructed', flat: true };
    if (pair && railPairIsCylinder(pair.rails, APPROXIMATION_REL)) return { certificate: 'recognized', flat: false };
    return null;
}

/**
 * Are both rails rows `v = const` of one developable host `S` (over the
 * same `u` span), each lifted along `S`'s normal? `S`'s normal is
 * constant along each of its rulings and turns only with `u`, so:
 *  - on a general cylinder, each row may take its own offset: the wall's
 *    tangent plane along the ruling at `u` is spanned by vectors that
 *    depend on `u` alone;
 *  - on any other developable (a plane, a cone, a torsal band), both
 *    rows must take ONE offset: the wall is then the band of `S`'s offset
 *    surface between them, and the offset of a developable surface is
 *    developable (its Gauss map is `S`'s). Its rulings are `S`'s, moved
 *    along the normal, so it is regular where the move stops short of a
 *    focal point of `S` (a cone's wall pushed past its axis folds over):
 *    {@link wallTurnsOneWay} reads the wall's normal at both ends of each
 *    ruling the same way round, as {@link railPairIsTorsal} does.
 * @internal
 */
export function offsetRowsOfOneDevelopable(rails: RailPairValue): boolean {
    const a = rails.railA, b = rails.railB;
    if (a.type !== 'trim-rim' || b.type !== 'trim-rim') return false;
    if (a.uvCurve.type !== 'uv-line' || b.uvCurve.type !== 'uv-line') return false;
    const [ua, ub] = [a.uvCurve, b.uvCurve];
    if (ua.start[1] !== ua.end[1] || ub.start[1] !== ub.end[1]) return false;
    if (ua.start[0] !== ub.start[0] || ua.end[0] !== ub.end[0]) return false;
    if (a.host !== b.host && railPairSignature(a.host) !== railPairSignature(b.host)) return false;
    if (railPairIsCylinder(a.host)) return true;
    if (a.offset !== b.offset) return false;
    const host = a.host;
    const developable = railPairIsPlane(host) || railPairIsCone(host) || coaxialArcsWithinBand(host) || railPairIsTorsal(host);
    return developable && wallTurnsOneWay(rails);
}

/** Rail parameters {@link wallTurnsOneWay} reads. */
const OFFSET_WALL_SAMPLES = 33;

/**
 * Does the wall ruled between `rails` have a tangent plane at both ends of
 * each ruling, the same way round (the second half of
 * {@link railPairIsTorsal}'s test, on rails whose tangent has no closed
 * form: a rail's tangent by central difference)? A rail that cannot be
 * evaluated (its lazy chunk not loaded) reads `false`.
 */
function wallTurnsOneWay(rails: RailPairValue): boolean {
    // A step in the rail's parameter (0..1): the tangent's error is O(h²).
    const h = APPROXIMATION_REL;
    const tangent = (c: RailPairValue['railA'], t: number): Vector3 => {
        const lo = Math.max(0, t - h), hi = Math.min(1, t + h);
        return railPoint(c, hi).sub(railPoint(c, lo)).divideScalar(hi - lo);
    };
    try {
        let size = 0;
        const a0 = railPoint(rails.railA, 0);
        for (let i = 0; i < OFFSET_WALL_SAMPLES; i++) {
            const t = i / (OFFSET_WALL_SAMPLES - 1);
            size = Math.max(size, railPoint(rails.railA, t).distanceTo(a0), railPoint(rails.railB, t).distanceTo(a0));
        }
        if (!(size > 0)) return false;
        for (let i = 0; i < OFFSET_WALL_SAMPLES; i++) {
            const t = i / (OFFSET_WALL_SAMPLES - 1);
            const w = railPoint(rails.railB, t).sub(railPoint(rails.railA, t));
            const lw = w.length();
            if (!(lw > RESOLUTION_REL * size)) return false;
            const a1 = tangent(rails.railA, t), b1 = tangent(rails.railB, t);
            const n0 = new Vector3().crossVectors(a1, w), n1 = new Vector3().crossVectors(b1, w);
            if (!(n0.length() > RESOLUTION_REL * a1.length() * lw) || !(n1.length() > RESOLUTION_REL * b1.length() * lw)) return false;
            if (!(n0.dot(n1) > 0)) return false;
        }
        return true;
    } catch {
        return false;
    }
}

/**
 * The reading of a `ruled` face whose rails {@link railPairOfFace} cannot
 * capture by value, so it gives no pair: a rail where two surfaces meet
 * (`surface-intersection`, ADR-106), which has no by-value form (a wall a
 * push or a pull sweeps from the edge where a cut met a wall turned a
 * hair, its other rail the same curve carried along the push), or a rail
 * whose by-value form misses its own samples by more than the fit band
 * (an ellipse cut from a cylinder by a plane a hair off its axis,
 * semi-axes 0.25 and 2.5e6 swept 2e-7 rad round `θ = π`: `sin θ` rounds
 * by 1.2e-16, 3e-10 along the long axis, where the band is 5e-11). Read
 * off the rulings as the face's own surface pairs them
 * (`RuledSurface`: both rail edges sampled uniformly, rail B walked back),
 * as the readings above read a pair: a plane, a general cylinder (a
 * translation sweep) or a general cone; last, a plane to the corner band
 * or general cylinder to the face's band (rails a push carried rigidly
 * while their ends slid along walls that do not hold the push direction,
 * so each misses its own corners by 1e-9 to 1e-7).
 * `null` otherwise.
 */
function unpairedRailReading(face: Face): PaperReading | null {
    const s = face.surface;
    if (s.kind !== 'ruled' || s.railA.face !== face || s.railB.face !== face) return null;
    const a = sampleHalfEdgeUniform(s.railA, RAIL_ROW_SAMPLES);
    const b = sampleHalfEdgeUniform(s.railB, RAIL_ROW_SAMPLES).slice().reverse();
    if (railRowsArePlane(a, b)) return { certificate: 'constructed', flat: true };
    if (railRowsAreCylinder(a, b) || railRowsAreCone(a, b)) return { certificate: 'recognized', flat: false };
    // A plane or a general cylinder to the face's band, as a cut quad and
    // a cut rim are read above: a push carries a rail's curve along the
    // push, rigidly, while its ends slide along walls that do not hold the
    // push direction (a side turned a hair, a cylinder the face was cut
    // by), so the curve misses its own corners by 1e-9 to 1e-7, past the
    // rows' band but well inside the face's.
    if (cornersEffectivelyPlanar([...a, ...b])) return { certificate: 'constructed', flat: true };
    if (railRowsAreCylinder(a, b, APPROXIMATION_REL)) return { certificate: 'recognized', flat: false };
    // The curves a general cylinder between the corners, a corner off its own curve: on a strip a push leaves
    // 2.5e-6 wide, a corner that slid along the wall beside it missed the carried curve's end by 1.2e-7, past the
    // band of a face 0.1 across though well inside the corner's own (fuzz hunt bucket 472692e461, run 115).
    if (cylinderOffCorners(a, b)) return { certificate: 'recognized', flat: false };
    return null;
}

/**
 * Are the interior rulings of rows `a`, `b` a general cylinder to the
 * face's band, and each end ruling off its direction by no more than the
 * kernel's planarity tolerance (1e-6 at reference size, or the face's
 * band where that is wider): a corner that missed its curve's end, not a
 * ruling that turns?
 * @internal
 */
export function cylinderOffCorners(a: readonly Vector3[], b: readonly Vector3[]): boolean {
    if (a.length <= 3 || a.length !== b.length) return false;
    const ia = a.slice(1, -1);
    const ib = b.slice(1, -1);
    if (!railRowsAreCylinder(ia, ib, APPROXIMATION_REL)) return false;
    const rulings = ia.map((p, i) => new Vector3().subVectors(ib[i], p));
    const d = rulings.reduce((best, r) => (r.length() > best.length() ? r : best)).clone().normalize();
    const faceBand = facePlanarityBand(scaleFor([...a, ...b]), TOLERANCES.facePlanarity, TOLERANCES.facePlanarity);
    const band = Math.max(faceBand, TOLERANCES.facePlanarity);
    return [0, a.length - 1].every((i) => new Vector3().crossVectors(new Vector3().subVectors(b[i], a[i]), d).length() <= band);
}

/** Both rails' samples, at the rows' parameters, for the corner-band plane test. */
function railRows(rails: RailPairValue): Vector3[] {
    const out: Vector3[] = [];
    for (let i = 0; i < RAIL_ROW_SAMPLES; i++) {
        const t = i / (RAIL_ROW_SAMPLES - 1);
        out.push(railPoint(rails.railA, t), railPoint(rails.railB, t));
    }
    return out;
}

/** Are both rails straight (a line rail, captured by value as a segment)? */
function straightRailEnds(rails: RailPairValue): boolean {
    return rails.railA.type === 'segment' && rails.railB.type === 'segment';
}

/** Rail points sampled for {@link coaxialArcsWithinBand}. */
const COAXIAL_SAMPLES = 8;

/**
 * Are both rails circular arcs on one axis, their rulings in step (each in
 * one half-plane through the axis), within the face's planarity band: a
 * circular cylinder or cone to the band the kernel reads as one surface?
 * Read off one rail's circle: the other rail's points keep one height
 * along its axis and one distance from it, and each ruling's ends lie at
 * one angle round it.
 */
function coaxialArcsWithinBand(rails: RailPairValue): boolean {
    const a = rails.railA, b = rails.railB;
    if (a.type !== 'arc' || b.type !== 'arc') return false;
    // Read off either rail's circle: the one left as it was is the truer axis.
    return onAxisOf(a, b) || onAxisOf(b, a);
}

/** {@link coaxialArcsWithinBand} on `a`'s axis, `b` its partner. */
function onAxisOf(a: ArcCurve, b: ArcCurve): boolean {
    const n = a.normal.clone().normalize();
    const pts: Vector3[] = [];
    for (let i = 0; i <= COAXIAL_SAMPLES; i++) {
        const u = i / COAXIAL_SAMPLES;
        pts.push(railPoint(a, u), railPoint(b, u));
    }
    const band = facePlanarityBand(scaleFor(pts), TOLERANCES.facePlanarity, TOLERANCES.facePlanarity);
    const radial = (p: Vector3) => {
        const d = p.clone().sub(a.center);
        return { h: d.dot(n), r: d.addScaledVector(n, -d.dot(n)) };
    };
    const rA = a.radius;
    const first = radial(pts[1]);
    const rB = first.r.length();
    if (!(rA > band)) return false;
    for (let i = 0; i < pts.length; i += 2) {
        const pa = radial(pts[i]), pb = radial(pts[i + 1]);
        // railA on its own circle; railB at one height and one radius.
        if (Math.abs(pa.h) > band || Math.abs(pa.r.length() - rA) > band) return false;
        if (Math.abs(pb.h - first.h) > band || Math.abs(pb.r.length() - rB) > band) return false;
        // The ruling in one half-plane through the axis (a cone's apex, rB = 0, is on the axis).
        if (rB > band) {
            const ua = pa.r.normalize(), ub = pb.r.clone().normalize();
            if (ua.dot(ub) <= 0 || ua.cross(ub).length() * Math.max(rA, rB) > band) return false;
        }
    }
    return true;
}
