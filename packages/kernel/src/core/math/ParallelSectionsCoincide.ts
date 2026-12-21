/**
 * Two rail-pair surfaces whose rulings all run one way are each a curve
 * (the section square to the rulings) swept along that direction. Where
 * the two sections lie within the band of one another along a stretch,
 * the surfaces are one surface there, over an area: an overlap, not
 * tangent rulings.
 *
 * The ruled trace reads two such surfaces as coincident only to its own
 * precision. Two coaxial cylinder walls 1.5e-6 apart (a wall pushed out by
 * a millionth of a step, then united with the cylinder it was cut from:
 * fuzz hunt 2af00a2824, run 73) are one surface in the imprint's band,
 * but the trace read them apart, and the parallel solve found a tangent
 * ruling at every sample of the section, 67 of them, no overlap.
 *
 * @module
 */
import { Vector3 } from './linear';
import { railDerivative, type RailPairValue } from './RailPairSurface';
import { railPoint } from './RailPairScale';

/** Points of the second section read against the first. */
const SECTION_SAMPLES = 64;

/** Points of the first section the nearest-point search starts from. */
const SEED_SAMPLES = 256;

/** Gauss–Newton steps refining a nearest point on the first section. */
const NEAREST_STEPS = 6;

/**
 * Consecutive samples of the second section within the band of the first
 * that make a stretch: three, so the stretch spans two sample intervals
 * and no single touch point passes.
 */
const STRETCH = 3;

/**
 * Whether the sections of `s1` and `s2` (parallel rulings, both) lie
 * within `tol` of one another along a stretch of `s2`'s section.
 * @internal
 */
export function parallelSectionsCoincide(s1: RailPairValue, s2: RailPairValue, tol: number): boolean {
    const d = railPoint(s1.railB, 0.5).sub(railPoint(s1.railA, 0.5)).normalize();
    const e1 = Math.abs(d.x) < 0.9 ? new Vector3(1, 0, 0) : new Vector3(0, 1, 0);
    e1.addScaledVector(d, -e1.dot(d)).normalize();
    const e2 = new Vector3().crossVectors(d, e1);
    const sec = (s: RailPairValue, x: number): [number, number] => { const p = railPoint(s.railA, x); return [p.dot(e1), p.dot(e2)]; };
    const rate = (x: number): [number, number] => { const r = railDerivative(s1.railA, x); return [r.dot(e1), r.dot(e2)]; };
    const seeds: Array<[number, number]> = [];
    for (let i = 0; i <= SEED_SAMPLES; i++) seeds.push(sec(s1, i / SEED_SAMPLES));
    // The distance from `q` to the first section: the nearest seed, then
    // Gauss–Newton on the parameter, kept in [0, 1].
    const distance = (q: [number, number]): number => {
        let best = 0, bestD = Infinity;
        for (let i = 0; i <= SEED_SAMPLES; i++) {
            const dd = (seeds[i][0] - q[0]) ** 2 + (seeds[i][1] - q[1]) ** 2;
            if (dd < bestD) { bestD = dd; best = i; }
        }
        let u = best / SEED_SAMPLES;
        for (let k = 0; k < NEAREST_STEPS; k++) {
            const p = sec(s1, u), r = rate(u);
            const rr = r[0] * r[0] + r[1] * r[1];
            if (!(rr > 0)) break;
            const nu = Math.min(1, Math.max(0, u - ((p[0] - q[0]) * r[0] + (p[1] - q[1]) * r[1]) / rr));
            const np = sec(s1, nu), nd = (np[0] - q[0]) ** 2 + (np[1] - q[1]) ** 2;
            if (!(nd < bestD)) break;
            bestD = nd;
            u = nu;
        }
        return Math.sqrt(bestD);
    };
    let run = 0;
    for (let j = 0; j <= SECTION_SAMPLES; j++) {
        run = distance(sec(s2, j / SECTION_SAMPLES)) <= tol ? run + 1 : 0;
        if (run >= STRETCH) return true;
    }
    return false;
}
