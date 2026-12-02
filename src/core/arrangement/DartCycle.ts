/**
 * Dart keys and the start of a face's cycle, for the arrangement sync's
 * reconcile (`ArrangementFaceSync`).
 * @internal
 */
import type { Arrangement2D, DartRec } from './Arrangement2D';
import { interiorSamples, type Curve2D } from './Curve2D';
import type { Pt } from './predicates';

/** @internal */
export function dartKey(d: DartRec): string {
    return `${d.frag}:${d.forward ? 1 : 0}`;
}

/** @internal */
export function reverseDartKey(d: DartRec): string {
    return `${d.frag}:${d.forward ? 0 : 1}`;
}

/**
 * Where a cell's cycle starts: at a non-slit dart (a slit's reverse dart
 * is in the same cycle; `keys` holds the cycle's dart keys), or -1.
 *
 * Given the arrangement (`outerOf`), an outer cycle with slits starts on
 * its leftmost point (lowest of those). Once the wires are detached a
 * bridge's island is a cycle of its own, and the face's anchor must be on
 * the outline: an anchor on the island winds the face's normal over, so
 * `rebuildFaceRegion` reads the bridge as outside the face and keeps the
 * island as its outline. The leftmost point is on the outline, since the
 * islands and wires lie inside the cell. It is read on the curves, not only
 * at the vertices: a circle split by a bridge's end has two vertices, and
 * an island may lie left of both while the arc between them bulges past it.
 * @internal
 */
export function cycleStart(cyc: readonly DartRec[], keys: ReadonlySet<string>, outerOf: Arrangement2D | null): number {
    const first = cyc.findIndex((d) => !keys.has(reverseDartKey(d)));
    if (!outerOf || first < 0) return first;
    let best = -1;
    let bx = Infinity, by = Infinity;
    let slit = false;
    const consider = (i: number, q: Pt): void => {
        if (best < 0 || q.x < bx || (q.x === bx && q.y < by)) { best = i; bx = q.x; by = q.y; }
    };
    for (let i = 0; i < cyc.length; i++) {
        if (keys.has(reverseDartKey(cyc[i]))) { slit = true; continue; }
        const q = outerOf.vertexPosition(cyc[i].from);
        if (q) consider(i, q);
        const curve = outerOf.fragmentCurve(cyc[i].frag);
        if (curve) for (const p of curveLeftmostCandidates(curve)) consider(i, p);
    }
    return slit && best >= 0 ? best : first;
}

/**
 * Points of `c` between its ends where it may be leftmost: an arc's point
 * at angle π when its sweep passes it (exact), a Bézier's interior samples.
 */
function curveLeftmostCandidates(c: Curve2D): Pt[] {
    if (c.kind !== 'arc') return interiorSamples(c);
    const lo = Math.min(c.a0, c.a0 + c.sweep);
    const hi = Math.max(c.a0, c.a0 + c.sweep);
    const k = Math.ceil((lo - Math.PI) / (2 * Math.PI));
    const th = Math.PI + 2 * Math.PI * k;
    return th < hi ? [{ x: c.cx - c.r, y: c.cy }] : [];
}
