/**
 * The order a face's imprint curves are cut in (`SolidImprint` step 3).
 * Each curve is cut into the pieces the curves before it left, so a curve
 * that ends inside another is cut after it: its end then lies on an edge
 * of the piece, which the cut splits there. Cut first, it ends inside the
 * face and stays a wire with a loose end that the later curve passes
 * without joining, and the operand cannot be turned inside out (OCCT
 * `boptuc_simple` V5, X1, Z1: a box lower than the cylinder it stands
 * round, the lines where its sides touch the cylinder ending on the circle
 * its top cuts).
 *
 * @module
 */
import { Line3, Vector3 } from '../math/linear';
import { closestPointOnLine } from '../math/PinnedThreeMath';
import type { ImprintCurve } from './Imprint';
import { nearestPointOnArc } from '../math/ArcMath';
import { nearestPointOnEllipse } from '../math/EllipseMath';

/** Distance from `p` to `ic` over its span; `null` for a curve read only by its evaluator. */
function distanceTo(ic: ImprintCurve, p: Vector3): number | null {
    const c = ic.curve;
    if (c.type === 'line') return closestPointOnLine(new Line3(ic.start, ic.end), p, true, new Vector3()).distanceTo(p);
    if (c.type === 'arc') return nearestPointOnArc(c, p).distance;
    if (c.type === 'ellipse') return nearestPointOnEllipse(c, p).distance;
    return null;
}

/** Does an end of `c` lie on `d` within `tol`, away from `d`'s own ends? */
function endsInside(c: ImprintCurve, d: ImprintCurve, tol: number): boolean {
    return [c.start, c.end].some((p) => {
        if (p.distanceTo(d.start) <= tol || p.distanceTo(d.end) <= tol) return false;
        const dist = distanceTo(d, p);
        return dist !== null && dist <= tol;
    });
}

/**
 * `list` reordered so that each curve comes after every curve it ends
 * inside, otherwise as given. Curves that end inside each other (a cycle)
 * keep their given order among themselves, and come before every curve
 * waiting on any of them: a cycle does not let a curve that waits on it
 * go first (ABC 00068567: a line along a band whose ends lie on two of the
 * band's rings, each ring arriving as a whole circle and a piece across
 * the face that end inside each other; cut first, the line made its own
 * ends inside the face, and the rings made a second vertex at each).
 *
 * @internal
 */
export function curvesInCutOrder(list: readonly ImprintCurve[], tol: number): ImprintCurve[] {
    if (list.length < 2) return [...list];
    const after = list.map((c, i) => list.flatMap((d, j) => (i !== j && endsInside(c, d, tol) ? [j] : [])));
    const group = cycles(after);
    const members = new Map<number, number[]>();
    list.forEach((_, i) => members.set(group[i], [...(members.get(group[i]) ?? []), i]));
    const out: ImprintCurve[] = [];
    const placed = new Set<number>();
    while (out.length < list.length) {
        // The first curve left whose cycle waits only on curves placed (or on its own).
        const i = list.findIndex((_, k) => !placed.has(k)
            && members.get(group[k])!.every((m) => after[m].every((j) => placed.has(j) || group[j] === group[k])));
        for (const m of members.get(group[i])!) { placed.add(m); out.push(list[m]); }
    }
    return out;
}

/** The cycle (strongly connected component) of each node of the graph `next`, numbered (Tarjan). */
function cycles(next: readonly number[][]): number[] {
    const n = next.length;
    const index = new Array<number>(n).fill(-1), low = new Array<number>(n).fill(0), group = new Array<number>(n).fill(-1);
    const stack: number[] = [], onStack = new Array<boolean>(n).fill(false);
    let counter = 0, groups = 0;
    const visit = (v: number): void => {
        index[v] = low[v] = counter++;
        stack.push(v);
        onStack[v] = true;
        for (const w of next[v]) {
            if (index[w] < 0) { visit(w); low[v] = Math.min(low[v], low[w]); }
            else if (onStack[w]) low[v] = Math.min(low[v], index[w]);
        }
        if (low[v] !== index[v]) return;
        for (;;) {
            const w = stack.pop()!;
            onStack[w] = false;
            group[w] = groups;
            if (w === v) break;
        }
        groups++;
    };
    for (let v = 0; v < n; v++) if (index[v] < 0) visit(v);
    return group;
}
