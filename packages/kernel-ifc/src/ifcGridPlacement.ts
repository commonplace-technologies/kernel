/**
 * `IfcGridPlacement`: an element placed where two axes of a design grid
 * cross. The point is found exactly, from the axes' own lines and arcs, in
 * the grid's coordinate system, and the grid's placement then puts it in
 * the world.
 *
 * `IfcVirtualGridIntersection(IntersectingAxes, OffsetDistances)` names two
 * `IfcGridAxis` and up to three offsets: the first two move each axis to
 * its left, as `IfcOffsetCurve2D` does (an axis whose `SameSense` is false
 * runs the other way, so its left is the other side), and the third lifts
 * the point along the grid's z. `PlacementRefDirection` is a second
 * intersection (the x axis points from the first to it) or a direction in
 * the grid's coordinate system; without one the x axis is the grid's.
 * @internal
 */
import type { StepEntity, StepValue } from '@commonplace-technologies/kernel/step-support';
import { RESOLUTION_REL, say, sentences } from '@commonplace-technologies/kernel/step-support';
import { hypot2 } from '@commonplace-technologies/kernel/step-support';
import { IfcUnsupported, isFalse, listOf, mul, num, type IfcModel, type Mat4, type V3 } from './ifcModel';
import type { IfcProfiles, Loop2, P2 } from './ifcProfile';
import { libm } from '@commonplace-technologies/kernel/step-support';
import { pushAll } from '@commonplace-technologies/kernel/step-support';

/** One piece of an axis: a straight run from `a` to `b`, or an arc of a circle (`c`, `r`) from angle `a0` turning `sweep`. */
type AxisPiece = { a: P2; b: P2; arc?: { c: P2; r: number; a0: number; sweep: number } };

/** The pieces of an open curve (`IfcProfiles.openCurve`'s form: its last element the end point alone). */
function piecesOf(loop: Loop2): AxisPiece[] {
    const out: AxisPiece[] = [];
    if (loop.some((s) => s.bez)) throw new IfcUnsupported('IFCGRIDAXIS', sentences(say('ifc-why.axis-curved-other-than-circle')));
    for (let k = 0; k + 1 < loop.length; k++) out.push({ a: loop[k].p, b: loop[k + 1].p, ...(loop[k].arc ? { arc: loop[k].arc } : {}) });
    return out;
}

/** The pieces moved `d` to their left (a piece run counter-clockwise has the center on its left). */
function offset(pieces: AxisPiece[], d: number): AxisPiece[] {
    if (d === 0) return pieces;
    return pieces.map((p) => {
        if (p.arc) {
            const r = p.arc.sweep > 0 ? p.arc.r - d : p.arc.r + d;
            if (!(r > 0)) throw new IfcUnsupported('IfcVirtualGridIntersection', sentences(say('ifc-why.offset-past-center-arc-axis')));
            const at = (t: number): P2 => [p.arc!.c[0] + r * libm.cos(t), p.arc!.c[1] + r * libm.sin(t)];
            return { a: at(p.arc.a0), b: at(p.arc.a0 + p.arc.sweep), arc: { ...p.arc, r } };
        }
        const l = hypot2(p.b[0] - p.a[0], p.b[1] - p.a[1]);
        const n: P2 = [-(p.b[1] - p.a[1]) / l * d, (p.b[0] - p.a[0]) / l * d];
        return { a: [p.a[0] + n[0], p.a[1] + n[1]], b: [p.b[0] + n[0], p.b[1] + n[1]] };
    });
}

/** Whether angle `t` is on the arc, within `slack` radians. */
function onArc(arc: NonNullable<AxisPiece['arc']>, t: number, slack: number): boolean {
    const TWO_PI = 2 * Math.PI;
    const s = arc.sweep >= 0 ? 1 : -1;
    const from = ((s * (t - arc.a0)) % TWO_PI + TWO_PI) % TWO_PI;
    return from <= Math.abs(arc.sweep) + slack || from >= TWO_PI - slack;
}

/**
 * Where two pieces cross: the points on both (a straight piece taken as
 * its whole line when `lines`), within `eps`.
 */
function crossings(p: AxisPiece, q: AxisPiece, eps: number, lines: boolean): P2[] {
    if (p.arc && !q.arc) return crossings(q, p, eps, lines);
    if (!p.arc && !q.arc) {
        const d1: P2 = [p.b[0] - p.a[0], p.b[1] - p.a[1]], d2: P2 = [q.b[0] - q.a[0], q.b[1] - q.a[1]];
        const den = d1[0] * d2[1] - d1[1] * d2[0];
        const l1 = hypot2(...d1), l2 = hypot2(...d2);
        if (Math.abs(den) <= RESOLUTION_REL * l1 * l2) return [];
        const w: P2 = [q.a[0] - p.a[0], q.a[1] - p.a[1]];
        const t = (w[0] * d2[1] - w[1] * d2[0]) / den, u = (w[0] * d1[1] - w[1] * d1[0]) / den;
        if (!lines && (t * l1 < -eps || (t - 1) * l1 > eps || u * l2 < -eps || (u - 1) * l2 > eps)) return [];
        return [[p.a[0] + t * d1[0], p.a[1] + t * d1[1]]];
    }
    if (!p.arc && q.arc) {
        // A line against a circle: the foot of the center on the line, then either way along it.
        const { c, r } = q.arc;
        const d: P2 = [p.b[0] - p.a[0], p.b[1] - p.a[1]];
        const l = hypot2(...d);
        const u: P2 = [d[0] / l, d[1] / l];
        const s = (c[0] - p.a[0]) * u[0] + (c[1] - p.a[1]) * u[1];
        const foot: P2 = [p.a[0] + s * u[0], p.a[1] + s * u[1]];
        const h2 = r * r - ((c[0] - foot[0]) ** 2 + (c[1] - foot[1]) ** 2);
        if (h2 < -2 * r * eps) return [];
        const h = Math.sqrt(Math.max(h2, 0));
        return [s - h, s + h].filter((t, k, all) => k === 0 || Math.abs(t - all[0]) > eps)
            .filter((t) => lines || (t >= -eps && t <= l + eps))
            .map((t): P2 => [p.a[0] + t * u[0], p.a[1] + t * u[1]])
            .filter((x) => onArc(q.arc!, libm.atan2(x[1] - c[1], x[0] - c[0]), eps / r));
    }
    // Two circles.
    const a = p.arc!, b = q.arc!;
    const dx = b.c[0] - a.c[0], dy = b.c[1] - a.c[1];
    const dd = hypot2(dx, dy);
    if (dd <= eps) return [];
    const along = (dd * dd + a.r * a.r - b.r * b.r) / (2 * dd);
    const h2 = a.r * a.r - along * along;
    if (h2 < -2 * a.r * eps) return [];
    const h = Math.sqrt(Math.max(h2, 0));
    const mid: P2 = [a.c[0] + along * dx / dd, a.c[1] + along * dy / dd];
    const pts: P2[] = h <= eps ? [mid] : [[mid[0] - h * dy / dd, mid[1] + h * dx / dd], [mid[0] + h * dy / dd, mid[1] - h * dx / dd]];
    return pts.filter((x) => onArc(a, libm.atan2(x[1] - a.c[1], x[0] - a.c[0]), eps / a.r) && onArc(b, libm.atan2(x[1] - b.c[1], x[0] - b.c[0]), eps / b.r));
}

/**
 * Reads grid placements for one file: each `IfcGridAxis`'s grid found once,
 * each axis read once.
 * @internal
 */
export class IfcGrids {
    private readonly g: IfcModel;
    private readonly profiles: IfcProfiles;
    private readonly eps: number;
    private gridOf: Map<number, StepEntity> | null = null;
    private readonly axes = new Map<number, AxisPiece[]>();
    constructor(g: IfcModel, profiles: IfcProfiles, eps: number) {
        this.g = g;
        this.profiles = profiles;
        this.eps = eps;
    }

    /** The `IfcGrid` whose U, V or W axes hold the axis entity `id`. */
    private grid(id: number): StepEntity {
        if (!this.gridOf) {
            this.gridOf = new Map();
            for (const grid of this.g.file.ofType('IFCGRID')) {
                // IfcGrid(…, ObjectPlacement 5, Representation 6, UAxes 7, VAxes 8, WAxes 9, …)
                for (const k of [7, 8, 9]) for (const v of listOf(grid.args[k])) if (v.k === 'ref') this.gridOf.set(v.id, grid);
            }
        }
        const grid = this.gridOf.get(id);
        if (!grid) throw new IfcUnsupported('IfcGridAxis', sentences(say('ifc-why.axis-no-grid')));
        return grid;
    }

    /** An `IfcGridAxis(AxisTag, AxisCurve, SameSense)` as its pieces, run as its sense says, in the grid's coordinates. */
    private axis(v: StepValue | undefined): { id: number; pieces: AxisPiece[] } {
        const e = this.g.entity(v, 'IFCGRIDAXIS');
        if (e.type !== 'IFCGRIDAXIS') throw new IfcUnsupported(e.type, sentences(say('ifc-why.expected-grid-axis')));
        const known = this.axes.get(e.id);
        if (known) return { id: e.id, pieces: known };
        let pieces = piecesOf(this.profiles.openCurve(this.g.entity(e.args[1], e.type), 0));
        if (!pieces.length) throw new IfcUnsupported(e.type, sentences(say('ifc-why.axis-curve-no-length')));
        if (isFalse(e.args[2])) {
            pieces = pieces.reverse().map((p) => ({ a: p.b, b: p.a, ...(p.arc ? { arc: { ...p.arc, a0: p.arc.a0 + p.arc.sweep, sweep: -p.arc.sweep } } : {}) }));
        }
        this.axes.set(e.id, pieces);
        return { id: e.id, pieces };
    }

    /** An `IfcVirtualGridIntersection`'s point in its grid's coordinates, and that grid. */
    private intersection(v: StepValue | undefined): { at: V3; grid: StepEntity } {
        const e = this.g.entity(v, 'IFCVIRTUALGRIDINTERSECTION');
        if (e.type !== 'IFCVIRTUALGRIDINTERSECTION') throw new IfcUnsupported(e.type, sentences(say('ifc-why.expected-virtual-grid-intersection')));
        const [av, bv] = listOf(e.args[0]);
        const offsets = listOf(e.args[1]).map((x) => (num(x) ?? 0) * this.g.scale);
        const a = this.axis(av), b = this.axis(bv);
        const grid = this.grid(a.id);
        if (this.grid(b.id) !== grid) throw new IfcUnsupported(e.type, sentences(say('ifc-why.two-axes-different-grids')));
        const pa = offset(a.pieces, offsets[0] ?? 0), pb = offset(b.pieces, offsets[1] ?? 0);
        // Within the pieces first; two single straight axes that meet past their drawn ends still meet.
        let found: P2[] = [];
        for (const p of pa) for (const q of pb) pushAll(found, crossings(p, q, this.eps, false));
        if (!found.length && pa.length === 1 && pb.length === 1 && !pa[0].arc && !pb[0].arc) found = crossings(pa[0], pb[0], this.eps, true);
        const distinct = found.filter((x, k) => found.findIndex((y) => hypot2(x[0] - y[0], x[1] - y[1]) <= this.eps) === k);
        if (!distinct.length) throw new IfcUnsupported(e.type, sentences(say('ifc-why.two-axes-do-not-cross')));
        if (distinct.length > 1) throw new IfcUnsupported(e.type, sentences(say('ifc-why.two-axes-cross-more-than')));
        return { at: [distinct[0][0], distinct[0][1], offsets[2] ?? 0], grid };
    }

    /**
     * An `IfcGridPlacement(PlacementLocation, PlacementRefDirection)` as a
     * matrix in the world, `placement` reading the grid's own placement.
     */
    placement(e: StepEntity, placement: (v: StepValue | undefined) => Mat4): Mat4 {
        const { at, grid } = this.intersection(e.args[0]);
        let x: P2 = [1, 0];
        const ref = this.g.maybe(e.args[1]);
        if (ref?.type === 'IFCVIRTUALGRIDINTERSECTION') {
            const to = this.intersection(e.args[1]).at;
            x = [to[0] - at[0], to[1] - at[1]];
        } else if (ref?.type === 'IFCDIRECTION') {
            const d = this.g.direction(e.args[1]);
            x = [d[0], d[1]];
        } else if (ref) {
            throw new IfcUnsupported(ref.type, sentences(say('ifc-why.grid-placement-direction-kind')));
        }
        const l = hypot2(x[0], x[1]);
        if (!(l > RESOLUTION_REL)) throw new IfcUnsupported(e.type, sentences(say('ifc-why.reference-direction-no-length-grid')));
        const u: P2 = [x[0] / l, x[1] / l];
        const local: Mat4 = [u[0], u[1], 0, 0, -u[1], u[0], 0, 0, 0, 0, 1, 0, at[0], at[1], at[2], 1];
        // IfcGrid(GlobalId, OwnerHistory, Name, Description, ObjectType, ObjectPlacement, …)
        return mul(placement(grid.args[5]), local);
    }
}
