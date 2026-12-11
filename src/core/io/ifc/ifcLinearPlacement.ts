/**
 * Linear placements (`IfcLinearPlacement`, IFC 4.3): an element placed at
 * a distance along an alignment's curve, offset across it, up from it and
 * along it, its axes turned with the curve's tangent there.
 *
 * The curves read are the IFC 4.3 alignment curves: a composite curve of
 * `IfcCurveSegment`s (the horizontal alignment) and a gradient curve over
 * one (the vertical alignment, heights in the plane of distance and
 * height). Each segment cuts a piece from its parent curve (a line, a
 * circle or a clothoid) and sets it where its placement says: the parent's
 * point at `SegmentStart` on the placement's location, the parent's
 * tangent there along its reference direction. A placement is a point and
 * a tangent evaluated on the curve, not a curve built: a clothoid is
 * evaluated by Gauss–Legendre quadrature of its Fresnel integrals, to the
 * precision of a double.
 *
 * Refused by name: a cant (`IfcSegmentedReferenceCurve`), the other spiral
 * kinds and polynomial parents, a distance given as a parameter value, and
 * the pre-release (IFC 4.3 RC) form of the entity.
 */
import type { StepEntity, StepValue } from '../StepFile';
import { RESOLUTION_REL } from '../../math/tolerances/basis';
import { hypot2, hypot3 } from '../../math/hypot';
import { IfcUnsupported, listOf, mul, num, type IfcModel, type Mat4, type V3 } from './ifcModel';

type P2 = [number, number];

/** A point on a curve and the unit tangent there. */
interface OnCurve { p: P2; t: P2 }

/** A piece of a segmented curve: where it starts along the curve, how long it is, and its point `s` along it. */
interface Piece { from: number; length: number; at(s: number): OnCurve }

/** The nodes and weights of 16-point Gauss–Legendre quadrature on [−1, 1] (half of them: the rule is symmetric). */
const GL_X = [0.0950125098376374, 0.2816035507792589, 0.4580167776572274, 0.6178762444026438, 0.7554044083550030, 0.8656312023878318, 0.9445750230732326, 0.9894009349916499];
const GL_W = [0.1894506104550685, 0.1826034150449236, 0.1691565193950025, 0.1495959888165767, 0.1246289712555339, 0.0951585116824928, 0.0622535239386479, 0.0271524594117541];

/** ∫ from 0 to `t` of (cos θ, sin θ) with θ = κ τ²: Gauss–Legendre on pieces short enough that θ turns little on each. */
function fresnel(t: number, k: number): P2 {
    const turn = Math.abs(k) * t * t;
    const n = Math.max(1, Math.ceil(turn / 0.25), Math.ceil(Math.abs(t) / 1e3));
    let x = 0, y = 0;
    const h = t / n;
    for (let i = 0; i < n; i++) {
        const mid = (i + 0.5) * h, half = h / 2;
        for (let j = 0; j < GL_X.length; j++) {
            for (const sgn of [-1, 1]) {
                const tau = mid + sgn * GL_X[j] * half, th = k * tau * tau;
                x += GL_W[j] * half * Math.cos(th);
                y += GL_W[j] * half * Math.sin(th);
            }
        }
    }
    return [x, y];
}

const rot = (v: P2, c: number, s: number): P2 => [v[0] * c - v[1] * s, v[0] * s + v[1] * c];
const unit2 = (v: P2): P2 => { const l = hypot2(v[0], v[1]); return [v[0] / l, v[1] / l]; };

/**
 * Reads linear placements for one file: each curve read once.
 * @internal
 */
export class IfcLinearPlacements {
    private readonly g: IfcModel;
    private readonly curves = new Map<number, (u: number) => { p: V3; t: V3 }>();
    constructor(g: IfcModel) {
        this.g = g;
    }

    /** A parent curve's point at the length `t` along it, in its own position's frame. */
    private parent(e: StepEntity): (t: number) => OnCurve {
        const g = this.g;
        const frame = (v: StepValue | undefined): { o: P2; x: P2 } => {
            const pos = g.maybe(v);
            if (!pos) return { o: [0, 0], x: [1, 0] };
            const o = g.point(pos.args[0]);
            const d = g.maybe(pos.args[1]) ? g.direction(pos.args[1]) : [1, 0, 0];
            return { o: [o[0], o[1]], x: unit2([d[0], d[1]]) };
        };
        const placed = (f: { o: P2; x: P2 }, q: OnCurve): OnCurve => {
            const p = rot(q.p, f.x[0], f.x[1]);
            return { p: [f.o[0] + p[0], f.o[1] + p[1]], t: rot(q.t, f.x[0], f.x[1]) };
        };
        switch (e.type) {
            case 'IFCLINE': {
                // (Pnt, Dir: IfcVector(Orientation, Magnitude)), run by length.
                const p = g.point(e.args[0]);
                const vec = g.entity(e.args[1], e.type);
                const d = g.direction(vec.args[0]);
                const u = unit2([d[0], d[1]]);
                return (t) => ({ p: [p[0] + u[0] * t, p[1] + u[1] * t], t: u });
            }
            case 'IFCCIRCLE': {
                // (Position, Radius), run by length: the angle is t / Radius.
                const f = frame(e.args[0]);
                const r = (num(e.args[1]) ?? NaN) * g.scale;
                if (!(r > 0)) throw new IfcUnsupported(e.type, 'a radius that is not positive');
                return (t) => placed(f, { p: [r * Math.cos(t / r), r * Math.sin(t / r)], t: [-Math.sin(t / r), Math.cos(t / r)] });
            }
            case 'IFCCLOTHOID': {
                // (Position, ClothoidConstant A): the tangent turns by t² / (2 A |A|), left for a positive A.
                const f = frame(e.args[0]);
                const a = (num(e.args[1]) ?? NaN) * g.scale;
                if (!Number.isFinite(a) || a === 0) throw new IfcUnsupported(e.type, 'a clothoid constant of zero');
                const k = 1 / (2 * a * Math.abs(a));
                return (t) => placed(f, { p: fresnel(t, k), t: [Math.cos(k * t * t), Math.sin(k * t * t)] });
            }
            default:
                throw new IfcUnsupported(e.type, 'this curve kind is not read yet as an alignment segment');
        }
    }

    /** An `IfcCurveSegment(Transition, Placement, SegmentStart, SegmentLength, ParentCurve)` as a piece. */
    private segment(e: StepEntity, from: number): Piece {
        const g = this.g;
        if (e.type !== 'IFCCURVESEGMENT') throw new IfcUnsupported(e.type, 'expected a curve segment');
        const lengthOf = (v: StepValue | undefined): number => {
            if (v?.k === 'typed' && v.type === 'IFCPARAMETERVALUE') throw new IfcUnsupported(e.type, 'a segment measured by parameter value');
            const x = num(v);
            if (x === null) throw new IfcUnsupported(e.type, 'a segment without a length');
            return x * g.scale;
        };
        const start = lengthOf(e.args[2]), signed = lengthOf(e.args[3]);
        const sense = signed < 0 ? -1 : 1;
        const curve = this.parent(g.entity(e.args[4], e.type));
        const pl = g.entity(e.args[1], e.type);
        const o = g.point(pl.args[0]);
        const xr = g.maybe(pl.args[pl.type === 'IFCAXIS2PLACEMENT3D' ? 2 : 1]) ? g.direction(pl.args[pl.type === 'IFCAXIS2PLACEMENT3D' ? 2 : 1]) : [1, 0, 0];
        const ref = unit2([xr[0], xr[1]]);
        const s0 = curve(start);
        const t0: P2 = [s0.t[0] * sense, s0.t[1] * sense];
        // The turn that takes the parent's tangent at SegmentStart to the reference direction.
        const c = t0[0] * ref[0] + t0[1] * ref[1], s = t0[0] * ref[1] - t0[1] * ref[0];
        return {
            from,
            length: Math.abs(signed),
            at: (d) => {
                const q = curve(start + sense * d);
                const p = rot([q.p[0] - s0.p[0], q.p[1] - s0.p[1]], c, s);
                return { p: [o[0] + p[0], o[1] + p[1]], t: rot([q.t[0] * sense, q.t[1] * sense], c, s) };
            },
        };
    }

    /** A composite curve of curve segments as its pieces, end to end. */
    private pieces(e: StepEntity): Piece[] {
        if (e.type !== 'IFCCOMPOSITECURVE' && e.type !== 'IFCGRADIENTCURVE') throw new IfcUnsupported(e.type, 'this curve kind is not read yet as an alignment curve');
        const out: Piece[] = [];
        let from = 0;
        for (const v of listOf(e.args[0])) {
            const p = this.segment(this.g.entity(v, e.type), from);
            out.push(p);
            from += p.length;
        }
        if (!out.length) throw new IfcUnsupported(e.type, 'an alignment curve with no segments');
        return out;
    }

    /** The piece `u` along a run of pieces falls in: where pieces meet, the one before (its tangent governs). */
    private static find(pieces: readonly Piece[], u: number, what: string): { piece: Piece; s: number } {
        const end = pieces[pieces.length - 1].from + pieces[pieces.length - 1].length;
        const slack = RESOLUTION_REL * Math.max(1, end);
        if (u < -slack || u > end + slack) throw new IfcUnsupported(what, 'a distance along past the end of its curve');
        for (const piece of pieces) if (u <= piece.from + piece.length + slack) return { piece, s: Math.max(0, u - piece.from) };
        return { piece: pieces[pieces.length - 1], s: u - pieces[pieces.length - 1].from };
    }

    /** The curve's point and unit tangent `u` along it (for a gradient curve, `u` along its horizontal base curve). */
    private curve(e: StepEntity): (u: number) => { p: V3; t: V3 } {
        const known = this.curves.get(e.id);
        if (known) return known;
        let at: (u: number) => { p: V3; t: V3 };
        if (e.type === 'IFCGRADIENTCURVE') {
            // (Segments, SelfIntersect, BaseCurve, EndPoint): heights over the base curve's length, in the plane of length and height.
            const base = this.pieces(this.g.entity(e.args[2], e.type));
            const vertical = this.pieces(e).map((piece) => {
                const a = piece.at(0), b = piece.at(piece.length);
                return { piece, u0: a.p[0], u1: b.p[0] };
            });
            at = (u) => {
                const h = IfcLinearPlacements.find(base, u, e.type);
                const q = h.piece.at(h.s);
                let k = vertical.findIndex((v) => u <= v.u1 + RESOLUTION_REL * Math.max(1, Math.abs(v.u1)));
                if (k < 0) k = vertical.length - 1;
                const v = vertical[k];
                // The length along the vertical piece at which it reaches `u`: Newton–Raphson iteration, the piece running forward.
                let s = (u - v.u0) / Math.max(v.piece.at(0).t[0], RESOLUTION_REL);
                for (let i = 0; i < 50; i++) {
                    const w = v.piece.at(s);
                    const step = (w.p[0] - u) / w.t[0];
                    s -= step;
                    if (Math.abs(step) <= RESOLUTION_REL * Math.max(1, Math.abs(s))) break;
                }
                const w = v.piece.at(s);
                if (!(w.t[0] > 0)) throw new IfcUnsupported(e.type, 'a gradient segment that runs backward');
                const slope = w.t[1] / w.t[0];
                const l = Math.sqrt(1 + slope * slope);
                return { p: [q.p[0], q.p[1], w.p[1]], t: [q.t[0] / l, q.t[1] / l, slope / l] };
            };
        } else if (e.type === 'IFCCOMPOSITECURVE') {
            const pieces = this.pieces(e);
            at = (u) => {
                const h = IfcLinearPlacements.find(pieces, u, e.type);
                const q = h.piece.at(h.s);
                return { p: [q.p[0], q.p[1], 0], t: [q.t[0], q.t[1], 0] };
            };
        } else if (e.type === 'IFCSEGMENTEDREFERENCECURVE') {
            throw new IfcUnsupported(e.type, 'a cant is not read yet');
        } else {
            throw new IfcUnsupported(e.type, 'this curve kind is not read yet as an alignment curve');
        }
        this.curves.set(e.id, at);
        return at;
    }

    /**
     * An `IfcLinearPlacement(PlacementRelTo, RelativePlacement,
     * CartesianPosition)` as a matrix in the world, `placement` reading the
     * placement it is relative to.
     */
    placement(e: StepEntity, placement: (v: StepValue | undefined) => Mat4): Mat4 {
        const g = this.g;
        if (e.args.length !== 3) throw new IfcUnsupported(e.type, 'the pre-release form of a linear placement');
        const rel = g.entity(e.args[1], e.type);
        if (rel.type !== 'IFCAXIS2PLACEMENTLINEAR') throw new IfcUnsupported(rel.type, 'expected a linear axis placement');
        // IfcAxis2PlacementLinear(Location: IfcPointByDistanceExpression, Axis, RefDirection)
        const loc = g.entity(rel.args[0], rel.type);
        if (loc.type !== 'IFCPOINTBYDISTANCEEXPRESSION') throw new IfcUnsupported(loc.type, 'expected a point by distance');
        // (DistanceAlong, OffsetLateral, OffsetVertical, OffsetLongitudinal, BasisCurve)
        const along = loc.args[0];
        if (along?.k === 'typed' && along.type === 'IFCPARAMETERVALUE' && num(along) !== 0) throw new IfcUnsupported(loc.type, 'a distance along given as a parameter value');
        const u = (num(along) ?? NaN) * g.scale;
        if (!Number.isFinite(u)) throw new IfcUnsupported(loc.type, 'a distance along that is not a number');
        const off = (k: number) => (num(loc.args[k]) ?? 0) * g.scale;
        const { p, t } = this.curve(g.entity(loc.args[4], loc.type))(u);
        // The curve's frame: x along the tangent, z square to it in the upright plane through it, y to the left.
        const hl = hypot2(t[0], t[1]);
        if (!(hl > RESOLUTION_REL)) throw new IfcUnsupported(loc.type, 'a curve that runs straight up');
        const left: V3 = [-t[1] / hl, t[0] / hl, 0];
        const up: V3 = [-t[2] * t[0] / hl, -t[2] * t[1] / hl, hl];
        const y: V3 = [up[1] * t[2] - up[2] * t[1], up[2] * t[0] - up[0] * t[2], up[0] * t[1] - up[1] * t[0]];
        const o: V3 = [0, 1, 2].map((i) => p[i] + left[i] * off(1) + up[i] * off(2) + t[i] * off(3)) as V3;
        const curveFrame: Mat4 = [...t, 0, ...y, 0, ...up, 0, ...o, 1];
        // Axis and RefDirection are in the curve's frame.
        const turned = g.maybe(rel.args[1]) || g.maybe(rel.args[2]) ? axes(g.maybe(rel.args[1]) ? g.direction(rel.args[1]) : [0, 0, 1], g.maybe(rel.args[2]) ? g.direction(rel.args[2]) : [1, 0, 0], rel.type) : null;
        const local = turned ? mul(curveFrame, turned) : curveFrame;
        return mul(placement(e.args[0]), local);
    }
}

/** The rotation whose z is `axis` and whose x is `ref` made square to it. */
function axes(axis: V3, ref: V3, what: string): Mat4 {
    const zl = hypot3(axis[0], axis[1], axis[2]);
    if (!(zl > RESOLUTION_REL)) throw new IfcUnsupported(what, 'an axis with no length');
    const z: V3 = [axis[0] / zl, axis[1] / zl, axis[2] / zl];
    const d = ref[0] * z[0] + ref[1] * z[1] + ref[2] * z[2];
    const xr: V3 = [ref[0] - d * z[0], ref[1] - d * z[1], ref[2] - d * z[2]];
    const xl = hypot3(xr[0], xr[1], xr[2]);
    if (!(xl > RESOLUTION_REL)) throw new IfcUnsupported(what, 'an axis and reference direction that are parallel');
    const x: V3 = [xr[0] / xl, xr[1] / xl, xr[2] / xl];
    const y: V3 = [z[1] * x[2] - z[2] * x[1], z[2] * x[0] - z[0] * x[2], z[0] * x[1] - z[1] * x[0]];
    return [...x, 0, ...y, 0, ...z, 0, 0, 0, 0, 1];
}
