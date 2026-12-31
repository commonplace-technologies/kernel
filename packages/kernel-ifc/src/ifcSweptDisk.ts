/**
 * Swept disk solids (`IfcSweptDiskSolid`, `IfcSweptDiskSolidPolygonal`):
 * a circle, or a ring, swept along a directrix in space. The reader turns
 * the directrix into straight pieces and circular arcs (`readSweptDisk`);
 * the builder (`ifcSweptDiskBuild.ts`) sweeps the circle along them with
 * the kernel's own path sweep, so a bar's bends stay exact.
 * @internal
 */
import { ANGULAR_RESOLUTION, PARAM_RESOLUTION, RESOLUTION_REL, UNIT_ZERO, say, sentences } from '@commonplace-technologies/kernel/step-support';
import type { StepEntity, StepValue } from '@commonplace-technologies/kernel/step-support';
import { apply, applyDir, cross, det3, dot, IfcUnsupported, isFalse, len, listOf, mul as mulM, num, refId, unit, type IfcModel, type Mat4, type V3 } from './ifcModel';
import type { Loop2, Profile2 } from './ifcProfile';
import { libm } from '@commonplace-technologies/kernel/step-support';
import { pushAll } from '@commonplace-technologies/kernel/step-support';

const TWO_PI = 2 * Math.PI;

/**
 * One piece of a directrix, from `from` to `to`: straight, or along a
 * circle of center `center` turning by `sweep` (0 to 2π) counter-clockwise
 * about the unit `normal`.
 * @internal
 */
export interface PathPiece3 {
    from: V3;
    to: V3;
    arc?: { center: V3; normal: V3; sweep: number };
    /** A cubic Bézier piece's two inner control points (`from` and `to` are its ends). Drawn as a wire only; a directrix refuses it. */
    bezier?: [V3, V3];
    /** How far the curve's own parameter runs along this piece, as the file counts it (a directrix trimmed by StartParam and EndParam). */
    span?: number;
}

/**
 * A swept disk read: its radius, its inner radius (0 for a solid bar)
 * and its directrix, end to end, in the frame of the part it is in.
 * @internal
 */
export interface SweptDisk {
    radius: number;
    inner: number;
    path: PathPiece3[];
}

/**
 * An area swept along a directrix (`IfcFixedReferenceSweptAreaSolid`,
 * `IfcSurfaceCurveSweptAreaSolid`): the profile's loops placed where the
 * directrix starts, square to it, and the directrix, in the frame of the
 * part. The profile turns with the directrix and does not roll (the
 * kernel's path sweep), which the reader checks is what the entity asks.
 * @internal
 */
export interface AreaSweep {
    what: string;
    area: { outer: PathPiece3[]; holes: PathPiece3[][] };
    path: PathPiece3[];
}

/** `v` turned by `angle` about the unit `axis` (Rodrigues' rotation formula). */
function turnedAbout(v: V3, axis: V3, angle: number): V3 {
    const c = libm.cos(angle), s = libm.sin(angle), k = cross(axis, v), d = dot(axis, v) * (1 - c);
    return [v[0] * c + k[0] * s + axis[0] * d, v[1] * c + k[1] * s + axis[1] * d, v[2] * c + k[2] * s + axis[2] * d];
}

/** The unit tangents where a piece starts and ends. */
function endTangents(p: PathPiece3): [V3, V3] {
    if (!p.arc) { const t = unit(sub(p.to, p.from)); return [t, t]; }
    return [unit(cross(p.arc.normal, sub(p.from, p.arc.center))), unit(cross(p.arc.normal, sub(p.to, p.arc.center)))];
}

const sub = (a: readonly number[], b: readonly number[]): V3 => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
const add = (a: readonly number[], b: readonly number[]): V3 => [a[0] + b[0], a[1] + b[1], a[2] + b[2]];
const scaled = (a: readonly number[], s: number): V3 => [a[0] * s, a[1] * s, a[2] * s];
const dist = (a: readonly number[], b: readonly number[]): number => len(sub(a, b));

/** The point at angle `t` on the circle of center `c`, radius `r`, in the plane of the unit axes `x`, `y`. */
const onCircle = (c: V3, r: number, x: V3, y: V3, t: number): V3 => add(c, add(scaled(x, r * libm.cos(t)), scaled(y, r * libm.sin(t))));

/**
 * The arc from `a` through `b` to `c`, or null when the three lie on a line.
 * @internal
 */
export function arcThrough3(a: V3, b: V3, c: V3): PathPiece3['arc'] | null {
    const ab = sub(b, a), ac = sub(c, a);
    const n = cross(ab, ac);
    const nn = dot(n, n);
    const size = Math.max(len(ab), len(ac));
    if (!(Math.sqrt(nn) > RESOLUTION_REL * size * size)) return null;
    // The circumcenter: a + (|ac|²·(n × ab) + |ab|²·(ac × n)) / 2|n|², n = ab × ac.
    const center = add(a, scaled(add(scaled(cross(n, ab), dot(ac, ac)), scaled(cross(ac, n), dot(ab, ab))), 1 / (2 * nn)));
    const normal = unit(n);
    // a → b → c turns counter-clockwise about `normal`: the sweep from a to c that way.
    const x = unit(sub(a, center)), y = cross(normal, x);
    const v = sub(c, center);
    let sweep = libm.atan2(dot(v, y), dot(v, x));
    if (sweep <= 0) sweep += TWO_PI;
    return { center, normal, sweep };
}

/**
 * A curve set read (`IfcGeometricSet`, `IfcGeometricCurveSet`): its curves
 * as straight pieces and arcs, and its points, each with the number of the
 * entity it came from, in the frame of the part it is in. Built as the
 * kernel's detached wires and point marks, not as a solid.
 * @internal
 */
export interface CurveSet {
    what: 'curves';
    wires: { entity: number; path: PathPiece3[] }[];
    points: { entity: number; at: V3 }[];
}

/**
 * Reads directrices and swept disks from one IFC file, in the IR's units.
 * @internal
 */
export class IfcDirectrix {
    private readonly g: IfcModel;
    private readonly eps: number;
    constructor(g: IfcModel, eps: number) {
        this.g = g;
        this.eps = eps;
    }

    /**
     * `IfcSweptDiskSolid(Directrix, Radius, InnerRadius, StartParam, EndParam)`
     * and `IfcSweptDiskSolidPolygonal(…, FilletRadius)`, its directrix and
     * size moved by `m` (rigid, or scaled alike in every direction).
     */
    sweptDisk(e: StepEntity, m: Mat4): SweptDisk {
        const a = e.args;
        const radius = (num(a[1]) ?? NaN) * this.g.scale;
        const inner = (num(a[2]) ?? 0) * this.g.scale;
        if (!(radius > 0)) throw new IfcUnsupported(e.type, sentences(say('ifc-why.radius-not-positive')));
        if (!(inner >= 0 && inner < radius - this.eps)) throw new IfcUnsupported(e.type, sentences(say('ifc-why.inner-radius-not-inside-radius')));
        const directrix = this.g.entity(a[0], e.type);
        let path: PathPiece3[];
        if (e.type === 'IFCSWEPTDISKSOLIDPOLYGONAL') {
            const fillet = (num(a[5]) ?? 0) * this.g.scale;
            path = filleted(this.straightPoints(directrix), fillet, e.type, this.eps);
        } else {
            path = this.curve(directrix, 0);
        }
        if (e.type === 'IFCSWEPTDISKSOLIDPOLYGONAL') this.wholeCurve(e, directrix, path);
        else path = this.trimmedTo(e, path);
        path = this.joined(path, directrix.type);
        // A closed directrix makes a ring: built as two open halves joined (`ifcSweptDiskBuild.ts`).
        if (dist(path[0].from, path[path.length - 1].to) <= this.eps) path[path.length - 1] = { ...path[path.length - 1], to: path[0].from };
        // A bend tighter than the disk would sweep it through itself (the informal proposition of IfcSweptDiskSolid).
        if (path.some((p) => p.arc && dist(p.from, p.arc.center) <= radius + this.eps)) throw new IfcUnsupported(e.type, sentences(say('ifc-why.bend-tighter-than-disk')));
        // Moved into the part's frame: a uniform scale scales the radii; a mirror turns each arc the other way about its moved normal.
        const s = len(applyDir(m, [1, 0, 0]));
        const sy = len(applyDir(m, [0, 1, 0])), sz = len(applyDir(m, [0, 0, 1]));
        if (Math.abs(sy - s) > RESOLUTION_REL * s || Math.abs(sz - s) > RESOLUTION_REL * s || Math.abs(Math.abs(det3(m)) - s * s * s) > RESOLUTION_REL * s * s * s) {
            throw new IfcUnsupported(e.type, sentences(say('ifc-why.swept-disk-under-nonuniform-map')));
        }
        const flip = det3(m) < 0 ? -1 : 1;
        const moved = path.map((p): PathPiece3 => ({
            from: apply(m, p.from), to: apply(m, p.to),
            ...(p.arc ? { arc: { center: apply(m, p.arc.center), normal: scaled(unit(applyDir(m, p.arc.normal)), flip), sweep: p.arc.sweep } } : {}),
        }));
        return { radius: radius * s, inner: inner * s, path: moved };
    }

    /**
     * `IfcGeometricSet(Elements)` and `IfcGeometricCurveSet(Elements)`: each
     * point and curve, moved by `m`. A member not read (a surface, a curve
     * of a kind not read yet) is handed to `refused` and the rest kept.
     */
    curveSet(e: StepEntity, m: Mat4, refused: (err: unknown, what: string) => void): CurveSet {
        const out: CurveSet = { what: 'curves', wires: [], points: [] };
        for (const v of listOf(e.args[0])) {
            const entity = refId(v) ?? 0;
            try {
                const member = this.g.entity(v, e.type);
                if (member.type === 'IFCCARTESIANPOINT') { out.points.push({ entity, at: apply(m, this.g.point(v)) }); continue; }
                const path = this.curve(member, 0);
                if (!path.length) continue;
                out.wires.push({ entity, path: moved(path, m, member.type) });
            } catch (err) { refused(err, e.type); }
        }
        if (!out.wires.length && !out.points.length) throw new IfcUnsupported(e.type, sentences(say('ifc-why.no-member-read')));
        return out;
    }

    /**
     * `IfcFixedReferenceSweptAreaSolid(SweptArea, Position, Directrix,
     * StartParam, EndParam, FixedReference)` and
     * `IfcSurfaceCurveSweptAreaSolid(…, ReferenceSurface)`: the profile
     * `loops` (`[outer, ...holes]`, from `profile`, in the profile's plane)
     * set where the directrix starts with its z along the tangent and its x
     * the fixed reference made square to it (or the reference plane's
     * normal), then carried along. The kernel's sweep carries the profile
     * without rolling it; where the entity's own x would part from that
     * (a fixed reference the directrix turns about some other axis, a
     * reference surface that is not a plane holding the directrix) it is
     * refused, as a directrix of other curves is.
     */
    areaSweep(e: StepEntity, profile: Profile2, m: Mat4, pieces: (loop: Loop2, frame: Mat4) => PathPiece3[]): AreaSweep {
        const a = e.args;
        const what = e.type === 'IFCSURFACECURVESWEPTAREASOLID' ? 'IfcSurfaceCurveSweptAreaSolid' : e.type === 'IFCDIRECTRIXDERIVEDREFERENCESWEPTAREASOLID' ? 'IfcDirectrixDerivedReferenceSweptAreaSolid' : 'IfcFixedReferenceSweptAreaSolid';
        // A directrix-derived reference differs from a fixed one only along a curve that carries a
        // tangent plane (an IfcSegmentReferenceCurve), which `curve` does not read: here it is the same.
        const placed = this.g.maybe(a[1]) ? mulM(m, this.g.axis2(a[1])) : m;
        const directrix = this.g.entity(a[2], e.type);
        let path = this.curve(directrix, 0);
        if (e.type === 'IFCSWEPTDISKSOLIDPOLYGONAL') this.wholeCurve(e, directrix, path);
        else path = this.trimmedTo(e, path);
        path = this.joined(path, directrix.type);
        if (dist(path[0].from, path[path.length - 1].to) <= this.eps) path[path.length - 1] = { ...path[path.length - 1], to: path[0].from };
        // The x the entity asks for where the directrix has the unit tangent `t`.
        let xAt: (t: V3) => V3 | null;
        if (e.type === 'IFCSURFACECURVESWEPTAREASOLID') {
            const surface = this.g.entity(a[5], e.type);
            if (surface.type !== 'IFCPLANE') throw new IfcUnsupported(e.type, sentences(say('ifc-why.reference-surface-not-plane')));
            const pm = this.g.axis2(surface.args[0]);
            const n: V3 = [pm[8], pm[9], pm[10]], o: V3 = [pm[12], pm[13], pm[14]];
            // Informal proposition: the directrix lies on the reference surface.
            const off = path.some((p) => [p.from, p.to, ...(p.arc ? [p.arc.center] : [])].some((q) => Math.abs(dot(sub(q, o), n)) > this.eps));
            if (off) throw new IfcUnsupported(e.type, sentences(say('ifc-why.directrix-off-reference-surface')));
            xAt = () => n;
        } else {
            const f = this.g.direction(a[5]);
            xAt = (t) => { const x = sub(f, scaled(t, dot(f, t))); return len(x) > ANGULAR_RESOLUTION ? unit(x) : null; };
        }
        // Carried without rolling: along an arc turned about its normal, at a corner by the least turn.
        const t0 = endTangents(path[0])[0];
        let x = xAt(t0);
        if (!x) throw new IfcUnsupported(e.type, sentences(say('ifc-why.fixed-reference-along-directrix')));
        const x0 = x;
        let prev = t0;
        const drift = () => new IfcUnsupported(e.type, sentences(say('ifc-why.profile-would-roll-against-directrix')));
        for (const p of path) {
            const [ts, te] = endTangents(p);
            const axis = cross(prev, ts);
            if (len(axis) > UNIT_ZERO) x = turnedAbout(x, unit(axis), libm.atan2(len(axis), dot(prev, ts)));
            const want = xAt(ts);
            if (!want || len(sub(want, x)) > ANGULAR_RESOLUTION) throw drift();
            if (p.arc) x = turnedAbout(x, p.arc.normal, p.arc.sweep);
            const wantEnd = xAt(te);
            if (!wantEnd || len(sub(wantEnd, x)) > ANGULAR_RESOLUTION) throw drift();
            prev = te;
        }
        // The profile's frame where the directrix starts: x, y = z × x, z the tangent.
        const y = cross(t0, x0), o = path[0].from;
        const frame = mulM(placed, [...x0, 0, ...y, 0, ...t0, 0, ...o, 1] as Mat4);
        const moved = (q: PathPiece3[]) => q.map((p): PathPiece3 => ({
            from: apply(placed, p.from), to: apply(placed, p.to),
            ...(p.arc ? { arc: { center: apply(placed, p.arc.center), normal: scaled(unit(applyDir(placed, p.arc.normal)), det3(placed) < 0 ? -1 : 1), sweep: p.arc.sweep } } : {}),
        }));
        const s = len(applyDir(placed, [1, 0, 0]));
        if ([[0, 1, 0], [0, 0, 1]].some((d) => Math.abs(len(applyDir(placed, d)) - s) > RESOLUTION_REL * s)) throw new IfcUnsupported(e.type, sentences(say('ifc-why.sweep-under-nonuniform-map')));
        return { what, area: { outer: pieces(profile.outer, frame), holes: profile.holes.map((h) => pieces(h, frame)) }, path: moved(path) };
    }

    /**
     * Refuses a directrix trimmed by StartParam or EndParam: they are read
     * only where they name the whole curve (absent, or 0 to the polyline's
     * own end).
     */
    private wholeCurve(e: StepEntity, directrix: StepEntity, path: PathPiece3[]): void {
        const start = num(e.args[3]), end = num(e.args[4]);
        if (start !== null && Math.abs(start) > PARAM_RESOLUTION) throw new IfcUnsupported(e.type, sentences(say('ifc-why.directrix-trimmed-startparam-not-read')));
        if (end === null) return;
        // An IfcPolyline's parameter runs 1 along each of its pieces.
        if (directrix.type === 'IFCPOLYLINE' && Math.abs(end - (listOf(directrix.args[0]).length - 1)) <= PARAM_RESOLUTION * Math.max(1, end)) return;
        if (e.type !== 'IFCSWEPTDISKSOLIDPOLYGONAL' && path.length === 1 && !path[0].arc && Math.abs(end * this.g.scale - dist(path[0].from, path[0].to)) <= this.eps) return;
        throw new IfcUnsupported(e.type, sentences(say('ifc-why.directrix-trimmed-endparam-not-read')));
    }

    /**
     * The part of `path` between `e`'s StartParam and EndParam, counted in
     * the directrix's own parameter (each piece's `span`). A file that
     * counts them in length along the curve instead (some write an
     * EndParam past the parameter's end that is the curve's length) is
     * read that way; an EndParam past both is the whole curve.
     */
    private trimmedTo(e: StepEntity, path: PathPiece3[]): PathPiece3[] {
        const start = num(e.args[3]) ?? 0, end = num(e.args[4]);
        const near = (a: number, b: number) => Math.abs(a - b) <= PARAM_RESOLUTION * Math.max(1, Math.abs(b));
        const total = path.reduce((s, p) => s + (p.span ?? NaN), 0);
        const along = (p: PathPiece3) => (p.arc ? p.arc.sweep * dist(p.from, p.arc.center) : dist(p.from, p.to)) / this.g.scale;
        const length = path.reduce((s, p) => s + along(p), 0);
        if (start < -PARAM_RESOLUTION) throw new IfcUnsupported(e.type, sentences(say('ifc-why.startparam-before-start-directrix')));
        const hi = end ?? (Number.isFinite(total) ? total : length);
        if (!(hi > start)) throw new IfcUnsupported(e.type, sentences(say('ifc-why.startparam-not-before-endparam')));
        const whole = start <= PARAM_RESOLUTION;
        if (Number.isFinite(total) && (hi < total || near(hi, total))) return whole && near(hi, total) ? path : cutAlong(path, start, Math.min(hi, total), (p) => p.span!);
        if (hi < length || near(hi, length)) return whole && near(hi, length) ? path : cutAlong(path, start, Math.min(hi, length), along);
        if (whole) return path;
        throw new IfcUnsupported(e.type, sentences(say('ifc-why.directrix-trimmed-startparam-endparam-past')));
    }

    /** Pieces shorter than the precision dropped; refused where one piece does not start where the last ended. */
    private joined(path: PathPiece3[], what: string): PathPiece3[] {
        const out = path.filter((p) => p.arc ? p.arc.sweep > ANGULAR_RESOLUTION && dist(p.from, p.arc.center) > this.eps : dist(p.from, p.to) > this.eps);
        if (!out.length) throw new IfcUnsupported(what, sentences(say('ifc-why.directrix-no-length')));
        for (let k = 1; k < out.length; k++) {
            if (dist(out[k - 1].to, out[k].from) > this.eps) throw new IfcUnsupported(what, sentences(say('ifc-why.directrix-whose-pieces-do-not')));
            out[k] = { ...out[k], from: out[k - 1].to };
        }
        return out;
    }

    /** The corners of a directrix made of straight pieces only (a polyline, or an indexed curve of lines). */
    private straightPoints(e: StepEntity): V3[] {
        if (e.type === 'IFCPOLYLINE') return listOf(e.args[0]).map((p) => this.g.point(p));
        if (e.type === 'IFCINDEXEDPOLYCURVE') {
            const pieces = this.indexed(e);
            if (pieces.some((p) => p.arc)) throw new IfcUnsupported(e.type, sentences(say('ifc-why.arcs-directrix-polygonal-swept-disk')));
            return pieces.length ? [pieces[0].from, ...pieces.map((p) => p.to)] : [];
        }
        throw new IfcUnsupported(e.type, sentences(say('ifc-why.polygonal-directrix-kind')));
    }

    /**
     * A curve (a polyline, an indexed poly curve, a composite or trimmed
     * curve of lines and circles, a circle) as its pieces, end to end, in
     * the IR's units.
     */
    pieces(e: StepEntity): PathPiece3[] {
        return this.curve(e, 0);
    }

    /** A curve as its pieces, end to end. */
    private curve(e: StepEntity, depth: number): PathPiece3[] {
        if (depth > 8) throw new IfcUnsupported(e.type, sentences(say('ifc-why.curves-nested-more-than-8')));
        switch (e.type) {
            case 'IFCPOLYLINE': {
                // Its parameter runs 1 along each piece.
                const pts = listOf(e.args[0]).map((p) => this.g.point(p));
                return pts.slice(1).map((p, k) => ({ from: pts[k], to: p, span: 1 }));
            }
            case 'IFCINDEXEDPOLYCURVE':
                return this.indexed(e);
            case 'IFCCOMPOSITECURVE':
            case 'IFCCOMPOSITECURVEONSURFACE':
            case 'IFC2DCOMPOSITECURVE': {
                // (Segments, SelfIntersect); a segment is (Transition, SameSense, ParentCurve)
                const out: PathPiece3[] = [];
                for (const sv of listOf(e.args[0])) {
                    const s = this.g.entity(sv, e.type);
                    // A segment given its own parameter length is the same piece of curve.
                    if (s.type !== 'IFCCOMPOSITECURVESEGMENT' && s.type !== 'IFCREPARAMETRISEDCOMPOSITECURVESEGMENT') throw new IfcUnsupported(s.type, sentences(say('ifc-why.composite-curve-segment-kind')));
                    const piece = this.curve(this.g.entity(s.args[2], s.type), depth + 1);
                    pushAll(out, (isFalse(s.args[1]) ? reversed(piece) : piece));
                }
                return out;
            }
            case 'IFCTRIMMEDCURVE':
                return [this.trimmed(e)];
            case 'IFCCIRCLE': {
                // (Position, Radius): the whole circle, from its x axis round, a ring's directrix.
                const m = this.g.axis2(e.args[0]);
                const r = (num(e.args[1]) ?? NaN) * this.g.scale;
                if (!(r > 0)) throw new IfcUnsupported(e.type, sentences(say('ifc-why.radius-not-positive')));
                const c: V3 = [m[12], m[13], m[14]];
                const from = onCircle(c, r, [m[0], m[1], m[2]], [m[4], m[5], m[6]], 0);
                return [{ from, to: from, arc: { center: c, normal: [m[8], m[9], m[10]], sweep: TWO_PI }, span: TWO_PI / this.g.radians }];
            }
            default:
                throw new IfcUnsupported(e.type, sentences(say('ifc-why.directrix-kind-not-read')));
        }
    }

    /** `IfcTrimmedCurve(BasisCurve, Trim1, Trim2, SenseAgreement, MasterRepresentation)` of a line or a circle. */
    private trimmed(e: StepEntity): PathPiece3 {
        const basis = this.g.entity(e.args[0], e.type);
        const sense = !isFalse(e.args[3]);
        const preferPoint = e.args[4]?.k === 'enum' ? e.args[4].v !== 'PARAMETER' : true;
        const trims = (v: StepValue | undefined) => {
            const items = listOf(v);
            const pt = items.find((x) => x.k === 'ref');
            const par = items.find((x) => x.k === 'typed' && x.type === 'IFCPARAMETERVALUE');
            return { pt, par: par ? num(par) : null };
        };
        const t1 = trims(e.args[1]), t2 = trims(e.args[2]);
        if (basis.type === 'IFCLINE') {
            // (Pnt, Dir: IfcVector(Orientation, Magnitude))
            const at = (t: { pt?: StepValue; par: number | null }): V3 => {
                if (t.pt && (preferPoint || t.par === null)) return this.g.point(t.pt);
                if (t.par === null) throw new IfcUnsupported(e.type, sentences(say('ifc-why.trim-neither-point-nor-parameter')));
                const o = this.g.point(basis.args[0]);
                const vec = this.g.entity(basis.args[1], basis.type);
                const d = unit(this.g.direction(vec.args[0]));
                const mag = (num(vec.args[1]) ?? NaN) * this.g.scale;
                return add(o, scaled(d, t.par * mag));
            };
            const a = at(t1), b = at(t2);
            // Its parameter runs along the line in steps of the vector's length.
            const mag = (num(this.g.entity(basis.args[1], basis.type).args[1]) ?? NaN) * this.g.scale;
            const span = t1.par !== null && t2.par !== null ? Math.abs(t2.par - t1.par) : dist(a, b) / mag;
            return { ...(sense ? { from: a, to: b } : { from: b, to: a }), ...(Number.isFinite(span) ? { span } : {}) };
        }
        if (basis.type === 'IFCCIRCLE') {
            // (Position, Radius)
            const m = this.g.axis2(basis.args[0]);
            const r = (num(basis.args[1]) ?? NaN) * this.g.scale;
            if (!(r > 0)) throw new IfcUnsupported(basis.type, sentences(say('ifc-why.radius-not-positive')));
            const c: V3 = [m[12], m[13], m[14]];
            const x: V3 = [m[0], m[1], m[2]], y: V3 = [m[4], m[5], m[6]], z: V3 = [m[8], m[9], m[10]];
            const angle = (t: { pt?: StepValue; par: number | null }): number => {
                if (t.pt && (preferPoint || t.par === null)) { const v = sub(this.g.point(t.pt), c); return libm.atan2(dot(v, y), dot(v, x)); }
                if (t.par === null) throw new IfcUnsupported(e.type, sentences(say('ifc-why.trim-neither-point-nor-parameter')));
                return t.par * this.g.radians;
            };
            const a0 = angle(t1), a1 = angle(t2);
            let sweep = sense ? a1 - a0 : a0 - a1;
            sweep = ((sweep % TWO_PI) + TWO_PI) % TWO_PI;
            if (sweep < UNIT_ZERO) sweep = TWO_PI;
            const from = onCircle(c, r, x, y, a0), to = onCircle(c, r, x, y, sense ? a0 + sweep : a0 - sweep);
            // Its parameter is the angle, in the file's angle unit.
            return { from, to, arc: { center: c, normal: sense ? z : scaled(z, -1), sweep }, span: sweep / this.g.radians };
        }
        throw new IfcUnsupported(basis.type, sentences(say('ifc-why.trimmed-curve-basis-not-read')));
    }

    /** `IfcIndexedPolyCurve(Points, Segments, SelfIntersect)` over a 2D or 3D point list. */
    private indexed(e: StepEntity): PathPiece3[] {
        const list = this.g.entity(e.args[0], e.type);
        if (list.type !== 'IFCCARTESIANPOINTLIST3D' && list.type !== 'IFCCARTESIANPOINTLIST2D') throw new IfcUnsupported(list.type, sentences(say('ifc-why.point-list-kind')));
        const pts: V3[] = listOf(list.args[0]).map((v) => { const c = this.g.nums(v, list.type); return [(c[0] ?? 0) * this.g.scale, (c[1] ?? 0) * this.g.scale, (c[2] ?? 0) * this.g.scale]; });
        const at = (i: StepValue): V3 => {
            const k = num(i);
            const p = k !== null ? pts[k - 1] : undefined;
            if (!p) throw new IfcUnsupported(e.type, sentences(say('ifc-why.index-past-point-list')));
            return p;
        };
        const segs = listOf(e.args[1]);
        // Its parameter runs 1 along each piece, straight or arc.
        if (!segs.length) return pts.slice(1).map((p, k) => ({ from: pts[k], to: p, span: 1 }));
        const out: PathPiece3[] = [];
        for (const s of segs) {
            if (s.k !== 'typed') throw new IfcUnsupported(e.type, sentences(say('ifc-why.segment-not-line-arc-index')));
            const idx = listOf(s.args[0]);
            if (s.type === 'IFCLINEINDEX') {
                for (let k = 0; k + 1 < idx.length; k++) out.push({ from: at(idx[k]), to: at(idx[k + 1]), span: 1 });
            } else if (s.type === 'IFCARCINDEX') {
                const [a, b, c] = [at(idx[0]), at(idx[1]), at(idx[2])];
                const arc = arcThrough3(a, b, c);
                if (!arc) this.g.rules.note('GEM113');
                out.push(arc ? { from: a, to: c, arc, span: 1 } : { from: a, to: c, span: 1 });
            } else {
                throw new IfcUnsupported(s.type, sentences(say('ifc-why.segment-kind-not-read')));
            }
        }
        return out;
    }
}

/** A directrix run the other way. */
/** `p` from fraction `f0` to `f1` of the way along it (an arc by its angle, straight pieces by length). */
function partOf(p: PathPiece3, f0: number, f1: number): PathPiece3 {
    if (!p.arc) {
        const d = sub(p.to, p.from);
        return { from: add(p.from, scaled(d, f0)), to: add(p.from, scaled(d, f1)) };
    }
    const r = sub(p.from, p.arc.center);
    const at = (f: number) => add(p.arc!.center, turnedAbout(r, p.arc!.normal, p.arc!.sweep * f));
    return { from: at(f0), to: at(f1), arc: { ...p.arc, sweep: p.arc.sweep * (f1 - f0) } };
}

/** The part of `path` from `a` to `b`, measured along it by `size` of each piece. */
function cutAlong(path: readonly PathPiece3[], a: number, b: number, size: (p: PathPiece3) => number): PathPiece3[] {
    const out: PathPiece3[] = [];
    let s = 0;
    for (const p of path) {
        const n = size(p), lo = Math.max(a, s), hi = Math.min(b, s + n);
        if (n > 0 && hi > lo) out.push(lo === s && hi === s + n ? p : partOf(p, (lo - s) / n, (hi - s) / n));
        s += n;
    }
    return out;
}

/** `path` moved by `m`: straight pieces by any map, arcs only by one that keeps circles circles (rigid, or scaled alike in every direction). */
function moved(path: readonly PathPiece3[], m: Mat4, what: string): PathPiece3[] {
    const flip = det3(m) < 0 ? -1 : 1;
    if (path.some((p) => p.arc)) {
        const s = len(applyDir(m, [1, 0, 0])), sy = len(applyDir(m, [0, 1, 0])), sz = len(applyDir(m, [0, 0, 1]));
        if (Math.abs(sy - s) > RESOLUTION_REL * s || Math.abs(sz - s) > RESOLUTION_REL * s || Math.abs(Math.abs(det3(m)) - s * s * s) > RESOLUTION_REL * s * s * s) {
            throw new IfcUnsupported(what, sentences(say('ifc-why.arc-under-nonuniform-map')));
        }
    }
    return path.map((p): PathPiece3 => ({
        from: apply(m, p.from), to: apply(m, p.to),
        ...(p.arc ? { arc: { center: apply(m, p.arc.center), normal: scaled(unit(applyDir(m, p.arc.normal)), flip), sweep: p.arc.sweep } } : {}),
    }));
}

function reversed(path: PathPiece3[]): PathPiece3[] {
    return path.slice().reverse().map((p) => ({ from: p.to, to: p.from, ...(p.arc ? { arc: { ...p.arc, normal: scaled(p.arc.normal, -1) } } : {}), ...(p.span !== undefined ? { span: p.span } : {}) }));
}

/**
 * A polyline with each corner rounded by an arc of radius `fillet`
 * (`IfcSweptDiskSolidPolygonal`): the arc meets both pieces along them,
 * `fillet·tan(θ/2)` from the corner where they turn by θ. Refused when two
 * roundings would overlap on one piece.
 * @internal
 */
function filleted(points: V3[], fillet: number, what: string, eps: number): PathPiece3[] {
    let pts = points.filter((p, k) => k === 0 || dist(p, points[k - 1]) > eps);
    if (pts.length < 2) throw new IfcUnsupported(what, sentences(say('ifc-why.directrix-no-length')));
    // A closed one has a corner where it closes too: it is run from the middle of its first side round to there, so
    // that corner is rounded as the others are.
    if (pts.length > 3 && dist(pts[0], pts[pts.length - 1]) <= eps) {
        const mid = scaled(add(pts[0], pts[1]), 0.5);
        pts = [mid, ...pts.slice(1, -1), pts[0], mid];
    }
    if (!(fillet > 0)) return pts.slice(1).map((p, k) => ({ from: pts[k], to: p }));
    // Each corner's rounding: where it leaves the piece before and joins the piece after.
    const corners: ({ start: V3; end: V3; arc: NonNullable<PathPiece3['arc']>; t: number } | null)[] = [null];
    for (let k = 1; k + 1 < pts.length; k++) {
        const d1 = unit(sub(pts[k], pts[k - 1])), d2 = unit(sub(pts[k + 1], pts[k]));
        const n = cross(d1, d2);
        const turn = libm.atan2(len(n), dot(d1, d2));
        if (turn < ANGULAR_RESOLUTION) { corners.push(null); continue; }
        if (Math.PI - turn < ANGULAR_RESOLUTION) throw new IfcUnsupported(what, sentences(say('ifc-why.directrix-doubles-back-itself')));
        const t = fillet * libm.tan(turn / 2);
        const normal = unit(n);
        const start = sub(pts[k], scaled(d1, t));
        corners.push({ start, end: add(pts[k], scaled(d2, t)), arc: { center: add(start, scaled(cross(normal, d1), fillet)), normal, sweep: turn }, t });
    }
    corners.push(null);
    const out: PathPiece3[] = [];
    let from = pts[0];
    for (let k = 1; k < pts.length; k++) {
        const c = corners[k], before = corners[k - 1];
        const room = dist(pts[k - 1], pts[k]) - (before?.t ?? 0) - (c?.t ?? 0);
        if (room < -eps) throw new IfcUnsupported(what, sentences(say('ifc-why.fillet-radius-too-large-directrix')));
        const to = c ? c.start : pts[k];
        if (room > eps) out.push({ from, to });
        if (c) { out.push({ from: to, to: c.end, arc: c.arc }); from = c.end; }
    }
    return out;
}

