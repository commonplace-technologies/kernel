/**
 * ADR-043 — the developability guard for `ruled` faces.
 *
 * A `ruled` face `S(u, v) = (1 − v)·A(u) + v·B(ũ)` is developable when it
 * is torsal: along every ruling the rail tangents and the ruling are
 * coplanar, `det[A′(u), B′(ũ), B(ũ) − A(u)] = 0`. Every extruded cylinder
 * or cone wall is such a face, and the kind does not store the property
 * (`RulingClassifier` derives it from the geometry), so nothing used to
 * stop an edit from twisting one. `RuledPolicy` asks this module whether
 * a face is developable before an edit and after it, and asks the user
 * (or refuses, headless) when the edit would take the property away.
 *
 * The "after" is the mesh the edit makes, not a guess at it: the caller
 * that knows how the edit is carried out builds it on a copy and hands it
 * in with the edit (`TopologyEdit.after`; for a Move,
 * `verbs/predictVertexTranslate`).
 *
 * @see ./policies/RuledPolicy.ts
 */
import { Vector3 } from '../math/linear';
import type { Face, HalfEdgeMesh } from './HalfEdgeMesh';
import { hasRails, isRuledSurface } from './FaceSurface';
import { developedArcImplOrNull } from './DevelopedArcCore';
import { sampleHalfEdgeAtParameters, sampleHalfEdgeUniform } from './EdgeTessellation';
import { isEffectivelyPlanar, railTangentAtTraversal, resolveRailBFlip } from './RuledSurface';
import { classifyRuling, rulingLengthTolerance } from '../analysis/RulingClassifier';
import { TOLERANCES } from '../math/KernelTolerances';

/** Rulings the torsal screen reads, at `u = (i + ½) / N` (a rail's end tangent may be one-sided). */
const TORSAL_SAMPLES = 16;

/**
 * Whether a rail-pair face is developable, and by how much it is not.
 * @internal
 */
export interface RuledDevelopabilityReading {
    developable: boolean;
    /** The worst torsal volume sine read over the face's rulings (0 when a recognizer answered). */
    residual: number;
    /** What answered: the ruling classifier, the flat test, or the torsal screen. */
    by: 'parallel' | 'converging' | 'flat' | 'torsal';
}

/**
 * The worst torsal residual of `face`'s rail pair: the volume sine
 * `|det[A′, B′, W]| / (|A′|·|B′|·|W|)` over {@link TORSAL_SAMPLES} rulings,
 * with analytic rail tangents (`railTangentAtTraversal`) so no
 * finite-difference error sits on the number the tolerance reads. A
 * ruling of no length, or a rail with no tangent there (a cone's apex),
 * is skipped: the determinant vanishes with it. `null` when the face has
 * no rail pair or a rail does not sample.
 * @internal
 */
export function ruledTorsalResidual(face: Face): number | null {
    if (!hasRails(face.surface)) return null;
    const { railA, railB } = face.surface;
    const flipB = resolveRailBFlip(railA, railB);
    const us: number[] = [];
    for (let i = 0; i < TORSAL_SAMPLES; i++) us.push((i + 0.5) / TORSAL_SAMPLES);
    const ubs = us.map((u) => (flipB ? 1 - u : u));
    const aPts = sampleHalfEdgeAtParameters(railA, us);
    const bPts = sampleHalfEdgeAtParameters(railB, ubs);
    if (aPts.length !== us.length || bPts.length !== us.length) return null;
    const zero = TOLERANCES.zeroVectorLength;
    let worst = 0;
    const w = new Vector3();
    const cross = new Vector3();
    for (let i = 0; i < us.length; i++) {
        const dA = railTangentAtTraversal(railA, us[i]);
        const dB = railTangentAtTraversal(railB, ubs[i]);
        w.subVectors(bPts[i], aPts[i]);
        const la = dA.length();
        const lb = dB.length();
        const lw = w.length();
        if (!(la > zero) || !(lb > zero) || !(lw > zero)) continue;
        const sine = Math.abs(cross.crossVectors(dA, dB).dot(w)) / (la * lb * lw);
        if (!Number.isFinite(sine)) return null;
        if (sine > worst) worst = sine;
    }
    return worst;
}

/** Samples per rail {@link railsAreFlat} reads. */
const FLAT_RAIL_SAMPLES = 9;

/**
 * Do both rails of `face` lie in one plane (a flat face with a curved
 * rail, such as a D-shaped cap)? Every rail sample within the ruling
 * classifier's length band (`rulingLengthTolerance`) of the plane through
 * their mean with Newell's normal.
 */
function railsAreFlat(face: Face): boolean {
    if (!hasRails(face.surface)) return false;
    const { railA, railB } = face.surface;
    let pts: Vector3[];
    try {
        pts = [...sampleHalfEdgeUniform(railA, FLAT_RAIL_SAMPLES), ...sampleHalfEdgeUniform(railB, FLAT_RAIL_SAMPLES)];
    } catch {
        return false;
    }
    if (pts.length < 3) return false;
    const n = new Vector3();
    for (let i = 0; i < pts.length; i++) {
        const p = pts[i];
        const q = pts[(i + 1) % pts.length];
        n.x += (p.y - q.y) * (p.z + q.z);
        n.y += (p.z - q.z) * (p.x + q.x);
        n.z += (p.x - q.x) * (p.y + q.y);
    }
    if (!(n.lengthSq() > 0)) return false;
    n.normalize();
    const c = pts.reduce((acc, p) => acc.add(p), new Vector3()).multiplyScalar(1 / pts.length);
    const tol = rulingLengthTolerance(pts);
    return pts.every((p) => Math.abs(new Vector3().subVectors(p, c).dot(n)) <= tol);
}

/**
 * Is `face` (a rail-pair face) developable? The verdict is the
 * development's (`ruledDevelopmentVerdict`), the one Buildability and the
 * flat pattern read, so an edit this guard lets
 * through never leaves a face those call twisted. A flat face (straight
 * or curved rails in one plane) the development does not call twisted, a
 * cylinder and a cone (`classifyRuling` `parallel` / `converging`, read
 * first by `Developability` too) answer without it. While the
 * development's chunk is still loading, the torsal residual against the
 * development's own bound (`TOLERANCES.developability`) stands in.
 * `null` when the face has no rail pair or its rails cannot be read.
 * @internal
 */
export function readRuledDevelopability(mesh: HalfEdgeMesh, face: Face): RuledDevelopabilityReading | null {
    if (!hasRails(face.surface)) return null;
    const verdict = isRuledSurface(face.surface) ? developedArcImplOrNull()?.ruledDevelopmentVerdict(face) ?? null : null;
    if (verdict !== false && (isEffectivelyPlanar(mesh, face) || railsAreFlat(face))) {
        return { developable: true, residual: 0, by: 'flat' };
    }
    const ruling = classifyRuling(face);
    if (ruling === 'parallel' || ruling === 'converging') return { developable: true, residual: 0, by: ruling };
    const residual = ruledTorsalResidual(face);
    if (residual === null) return null;
    return { developable: verdict ?? residual <= TOLERANCES.developability, residual, by: 'torsal' };
}
