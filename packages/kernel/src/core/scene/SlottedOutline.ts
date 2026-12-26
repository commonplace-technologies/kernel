/**
 * The outline of a flat face read as a plainer outline less the slots cut
 * into it: a run of edges that leaves a face beside the pushed one and
 * comes back to it further along. Followed on its own, a slot may part the
 * face in two, let the parts grow together again past it, or close behind
 * itself into a hole, with no event between it and the rest of the outline
 * (`OffsetPastEvent`).
 * @internal
 */
import type { Vector3 } from '../math/linear';
import { TOLERANCES } from '../math/KernelTolerances';
import { cornerRate, type Plane } from './BesidePlane';

/**
 * An outline in its face's plane: its corners in loop order, how each moves
 * for a unit along the push, and the plane beside each edge (edge `i` ends
 * at corner `i`).
 * @internal
 */
export interface Outline<S extends Plane> { readonly corners: readonly Vector3[]; readonly rates: readonly Vector3[]; readonly sides: readonly S[] }

/**
 * `w` without its slots, and each slot as an outline of its own, wound as
 * `w` is, its mouth pushed out past the face it is cut into. `null` where
 * `w` has none, or a mouth cannot be pushed out.
 * @internal
 */
export function slotsOf<S extends Plane>(w: Outline<S>, normal: Vector3, tol: number): { plain: Outline<S>; slots: Outline<Plane & { readonly face: string }>[] } | null {
    let ring = w.corners.map((p, i) => ({ p, rate: w.rates[i], side: w.sides[i] }));
    const slots: Outline<Plane & { readonly face: string }>[] = [];
    const inOnePlane = (a: Plane, b: Plane): boolean => a.n.dot(b.n) >= TOLERANCES.coplanarNormalDot && Math.abs(a.d - b.d) <= tol;
    for (let again = true; again;) {
        again = false;
        const n = ring.length;
        // The longest run first: a slot in a slot's wall belongs to it.
        for (let span = n - 2; span >= 2 && !again; span--) for (let i = 0; i < n && !again; i++) {
            // Edge i ends at corner i, where the slot starts; edge j starts at the corner before it, where the slot ends.
            const j = (i + span) % n, end = (j - 1 + n) % n, mouth = ring[i].side;
            if (!inOnePlane(mouth, ring[j].side)) continue;
            const along = ring[i].p.clone().sub(ring[(i - 1 + n) % n].p);
            if (ring[end].p.clone().sub(ring[i].p).dot(along) <= 0) continue;
            const run = Array.from({ length: span }, (_, k) => ring[(i + k) % n]);
            // Cut in, not standing out: every corner of it lies behind the mouth.
            if (run.some((c) => mouth.n.dot(c.p) - mouth.d > tol)) continue;
            const slot = slotOutline(run, mouth, normal);
            if (!slot) return null;
            slots.push(slot);
            ring = ring.filter((c) => !run.includes(c));
            again = true;
        }
    }
    return slots.length === 0 || ring.length < 3 ? null
        : { plain: { corners: ring.map((c) => c.p), rates: ring.map((c) => c.rate), sides: ring.map((c) => c.side) }, slots };
}

/** The slot whose corners are `run`, from the mouth's one end to its other: turned round, its walls facing out of its air. */
function slotOutline(run: readonly { readonly p: Vector3; readonly side: Plane }[], mouth: Plane, normal: Vector3): Outline<Plane & { readonly face: string }> | null {
    const lean = mouth.n.dot(normal);
    const wide = run[0].p.distanceTo(run[run.length - 1].p);
    const walls = run.slice(1).map((c, k) => ({ n: c.side.n.clone().negate(), d: -c.side.d, face: `slot:${k}` })).reverse();
    const at = run.map((c) => c.p).reverse();
    // Pushed out as far as the walls either side of it do not meet first.
    for (let out = wide; out > wide / 100; out /= 2) {
        const sides = [{ n: mouth.n, d: mouth.d + out * Math.sqrt(1 - lean * lean), face: 'mouth' }, ...walls];
        const rates = sides.map((s, i) => cornerRate(s, sides[(i + 1) % sides.length], normal));
        if (!rates.every((r) => r !== null)) return null;
        const corners = at.map((p) => p.clone());
        // Its first and last corners go out along the walls they end.
        const slid = [[0, 1], [corners.length - 1, corners.length - 2]].map(([k, inner]) => {
            const along = at[k].clone().sub(at[inner]).normalize(), speed = along.dot(mouth.n);
            return speed > TOLERANCES.planeResolveMinDet && corners[k].addScaledVector(along, (sides[0].d - mouth.n.dot(at[k])) / speed);
        });
        if (!slid.every(Boolean)) return null;
        if (corners[0].clone().sub(corners[corners.length - 1]).dot(at[0].clone().sub(at[at.length - 1])) > 0) return { corners, rates, sides };
    }
    return null;
}
