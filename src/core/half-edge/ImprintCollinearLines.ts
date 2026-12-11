/**
 * Straight pieces on one face that lie along one line and overlap, joined
 * into one piece before the face is cut (`SolidImprint` step 2c, read by
 * `dropCoveredPieces` first).
 *
 * Two face pairs can each lay a straight cut along the same stretch of a
 * face: a flat face of the other solid lying in it lays its loop there (an
 * overlap), and a face of the other solid crossing it lays the line they
 * cross along. Where the two lines only overlap in part (a cylinder's flat
 * side lying in a box's top from x = −0.5 to 1, its cap crossing the top
 * from x = 0.5 to 2.5), neither covers the other, and the imprint cut the
 * face along both: two wires along one stretch, ending on two vertices at
 * one point, so the other solid's one edge there had two seams to pair
 * with and the cut refused (`imprint:unpartnered`, fuzz hunt bucket
 * d51db0e2ea, issue 125). The two lines are one cut, from the first end to
 * the last.
 * @internal
 */
import type { Vector3 } from '../math/linear';
import type { Face } from './HalfEdgeMesh';
import type { ImprintCurve } from './Imprint';

/** Parameter of `p` along `a → b` (in lengths of `a → b`), and its distance off that line. */
function along(p: Vector3, a: Vector3, b: Vector3): { t: number; off: number } {
    const dx = b.x - a.x, dy = b.y - a.y, dz = b.z - a.z;
    const len2 = dx * dx + dy * dy + dz * dz;
    const wx = p.x - a.x, wy = p.y - a.y, wz = p.z - a.z;
    const t = (wx * dx + wy * dy + wz * dz) / len2;
    const ox = wx - t * dx, oy = wy - t * dy, oz = wz - t * dz;
    return { t, off: Math.sqrt(ox * ox + oy * oy + oz * oz) };
}

/**
 * `x` and `y` joined into one straight piece running `x`'s way, when they
 * lie along one line within `tol` and overlap over more than `tol`; else
 * `null`.
 */
function joined(x: ImprintCurve, y: ImprintCurve, tol: number): ImprintCurve | null {
    const len = x.start.distanceTo(x.end);
    if (!(len > tol) || !(y.start.distanceTo(y.end) > tol)) return null;
    const s = along(y.start, x.start, x.end), e = along(y.end, x.start, x.end);
    if (s.off > tol || e.off > tol) return null;
    // And the other way: x's ends on y's line (a long y read against a short x's direction).
    if (along(x.start, y.start, y.end).off > tol || along(x.end, y.start, y.end).off > tol) return null;
    const lo = Math.min(s.t, e.t), hi = Math.max(s.t, e.t);
    if ((Math.min(1, hi) - Math.max(0, lo)) * len <= tol) return null;
    const ends = [
        { t: 0, p: x.start }, { t: 1, p: x.end }, { t: s.t, p: y.start }, { t: e.t, p: y.end },
    ].sort((p, q) => p.t - q.t);
    const tube = Math.max(x.tube ?? 0, y.tube ?? 0);
    return { curve: x.curve, start: ends[0].p.clone(), end: ends[3].p.clone(), ...(tube > 0 ? { tube } : {}) };
}

/**
 * On each face, join every two straight pieces that lie along one line and
 * overlap ({@link joined}), until no two do. A joined piece is a new one
 * on that face alone (a piece object two faces share stays as it is on
 * the other), and is one of `edges` when either piece was. Returns how
 * many joins were made.
 * @internal
 */
export function joinCollinearLines(lists: ReadonlyArray<Map<Face, ImprintCurve[]>>, tol: number, edges?: Set<ImprintCurve>): number {
    let joins = 0;
    for (const m of lists) {
        for (const [face, list] of m) {
            const isLine = (c: ImprintCurve) => c.curve.type === 'line' && !c.reseat;
            if (list.filter(isLine).length < 2) continue;
            const cur = [...list];
            let changed = false;
            for (let i = 0; i < cur.length; i++) {
                if (!isLine(cur[i])) continue;
                for (let j = i + 1; j < cur.length; j++) {
                    if (!isLine(cur[j])) continue;
                    const u = joined(cur[i], cur[j], tol);
                    if (!u) continue;
                    if (edges && (edges.has(cur[i]) || edges.has(cur[j]))) edges.add(u);
                    cur[i] = u;
                    cur.splice(j, 1);
                    joins++;
                    changed = true;
                    j = i; // read the joined piece against every other again
                }
            }
            if (changed) m.set(face, cur);
        }
    }
    return joins;
}
