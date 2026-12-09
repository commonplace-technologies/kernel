/**
 * A cut all the way round a closed band, read as points: how many times it
 * goes round the band (`bandTurns`), and the same for a cut that arrives
 * as several curves end to end (`BandChainSeg`, `chainSamples`), which
 * `imprintBandChain` (`BandRingJoin.ts`) divides the band along as one
 * (`splitBand`, `Imprint.ts`).
 * @internal
 */
import type { Vector3 } from '../math/linear';
import type { HalfEdgeMesh } from './HalfEdgeMesh';
import type { ImprintCurve } from './Imprint';
import { imprintCurvePoint as pointOf } from './ImprintCurvePoint';
import { activeWeldTolerance } from './Cutter';
import { projectToRailPair, type RailPairValue } from '../math/RailPairSurface';
import { TOLERANCES } from '../math/KernelTolerances';

/**
 * Samples of a band cut for the winding test and the orientation of its pieces.
 * @internal
 */
export const BAND_CUT_SAMPLES = 96;

/**
 * One piece of a cut round a closed band made of several curves: walked
 * from its `start` to its `end`, or (`flip`) the other way.
 * @internal
 */
export interface BandChainSeg {
    curve: ImprintCurve;
    flip: boolean;
}

/**
 * Where the chain walks `sg` from.
 * @internal
 */
export const segStart = (sg: BandChainSeg): Vector3 => (sg.flip ? sg.curve.end : sg.curve.start);

/**
 * Points along a chain, in its walk, each piece's last left for the next
 * to start. `null` when a piece cannot be evaluated.
 * @internal
 */
export function chainSamples(segs: readonly BandChainSeg[], mesh: HalfEdgeMesh): Vector3[] | null {
    const per = Math.max(2, Math.ceil(BAND_CUT_SAMPLES / segs.length));
    const out: Vector3[] = [];
    for (const sg of segs) {
        const at = pointOf(sg.curve, mesh);
        if (!at) return null;
        for (let i = 0; i < per; i++) out.push(at(sg.flip ? 1 - i / per : i / per));
    }
    return out;
}

/**
 * How many times the closed loop of points `pts` goes round the band of
 * `rails` in its `(u, v)` (its `u` read continuously round the loop, back
 * to the first point): ±1 when it runs all the way round, 0 when it only
 * touches the seam and comes back. `null` when a point is off the band's
 * surface or outside `0 ≤ v ≤ 1`.
 * @internal
 */
export function bandTurns(rails: RailPairValue, scale: number, pts: readonly Vector3[]): number | null {
    const onTol = 64 * Math.max(TOLERANCES.railSurfaceIncidenceRel * scale, activeWeldTolerance());
    let prev: { u: number; v: number } | null = null;
    let travel = 0;
    for (let i = 0; i <= pts.length; i++) {
        const q = projectToRailPair(rails, pts[i % pts.length], prev ?? undefined);
        if (!(q.dist <= onTol) || q.v < -TOLERANCES.railSurfaceParam || q.v > 1 + TOLERANCES.railSurfaceParam) return null;
        if (prev) {
            let du = q.u - prev.u;
            du -= Math.round(du);
            travel += du;
        }
        prev = { u: q.u, v: q.v };
    }
    return Math.round(travel);
}
