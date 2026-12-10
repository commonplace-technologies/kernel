/**
 * IFC profiles and the curves that bound them as closed loops in the
 * profile's plane: straight segments and circular arcs, exactly as the
 * file states them (ISO 16739: `IfcProfileDef` and its subtypes,
 * `IfcPolyline`, `IfcCompositeCurve`, `IfcTrimmedCurve` of an
 * `IfcCircle`, `IfcIndexedPolyCurve`). Anything else is refused with a
 * reason (`IfcUnsupported`), never approximated here.
 * @internal
 */
import type { StepEntity, StepValue } from '../StepFile';
import { IfcModel, IfcUnsupported, isFalse, listOf, num, refId, type Mat4 } from './ifcModel';
import { UNIT_ZERO } from '../../math/tolerances/basis';
import { hypot2 } from '../../math/hypot';

/** @internal */
export type P2 = [number, number];

/**
 * One piece of a loop, from `p` to the next piece's `p`: straight, or
 * along a circle of center `c` and radius `r`, starting at angle `a0`
 * and turning by `sweep` (signed: positive counter-clockwise).
 * @internal
 */
export interface Seg2 {
    p: P2;
    arc?: { c: P2; r: number; a0: number; sweep: number };
}

/**
 * A closed loop (the last piece runs back to the first's `p`).
 * @internal
 */
export type Loop2 = Seg2[];

/**
 * A profile: its outer loop counter-clockwise, its holes clockwise.
 * @internal
 */
export interface Profile2 {
    outer: Loop2;
    holes: Loop2[];
}

const TWO_PI = 2 * Math.PI;

/**
 * Where a segment ends (the next one's start).
 * @internal
 */
export function segEnd(loop: Loop2, i: number): P2 {
    return loop[(i + 1) % loop.length].p;
}

/**
 * The signed area a loop bounds (positive counter-clockwise), its arcs' bulges counted.
 * @internal
 */
export function loopArea(loop: Loop2): number {
    let a = 0;
    for (let i = 0; i < loop.length; i++) {
        const p = loop[i].p, q = segEnd(loop, i);
        a += (p[0] * q[1] - q[0] * p[1]) / 2;
        const arc = loop[i].arc;
        if (arc) a += (arc.r * arc.r / 2) * (arc.sweep - Math.sin(arc.sweep));
    }
    return a;
}

/**
 * The same loop run the other way.
 * @internal
 */
export function reverseLoop(loop: Loop2): Loop2 {
    const n = loop.length;
    const out: Loop2 = [];
    for (let k = n - 1; k >= 0; k--) {
        const s = loop[k];
        const p = segEnd(loop, k);
        out.push(s.arc ? { p, arc: { ...s.arc, a0: s.arc.a0 + s.arc.sweep, sweep: -s.arc.sweep } } : { p });
    }
    return out;
}

/** A loop moved by a 2D rigid placement (a 4×4 whose z is untouched). */
function placeLoop(loop: Loop2, m: Mat4): Loop2 {
    const at = (p: P2): P2 => [m[0] * p[0] + m[4] * p[1] + m[12], m[1] * p[0] + m[5] * p[1] + m[13]];
    const turn = Math.atan2(m[1], m[0]);
    const mirrored = m[0] * m[5] - m[4] * m[1] < 0;
    // A uniform scale (a scaled profile operator) scales the radii too.
    const k = hypot2(m[0], m[1]);
    return loop.map((s) => s.arc
        ? { p: at(s.p), arc: { c: at(s.arc.c), r: s.arc.r * k, a0: mirrored ? turn - s.arc.a0 : s.arc.a0 + turn, sweep: mirrored ? -s.arc.sweep : s.arc.sweep } }
        : { p: at(s.p) });
}

/** Pieces shorter than `eps` dropped, and a last point repeating the first. */
function tidy(loop: Loop2, eps: number): Loop2 {
    const out: Loop2 = [];
    for (let i = 0; i < loop.length; i++) {
        const s = loop[i], e = segEnd(loop, i);
        const isWhole = s.arc && Math.abs(Math.abs(s.arc.sweep) - TWO_PI) < UNIT_ZERO;
        if (!isWhole && hypot2(e[0] - s.p[0], e[1] - s.p[1]) <= eps) continue;
        out.push(s);
    }
    return out;
}

/** The angle of `p` about `c`. */
const angleAt = (c: P2, p: P2): number => Math.atan2(p[1] - c[1], p[0] - c[0]);

/** The circle through three points as an arc from the first to the third through the second, or null when they lie on a line. */
function arcThrough(a: P2, b: P2, c: P2): Seg2['arc'] | null {
    const d = 2 * (a[0] * (b[1] - c[1]) + b[0] * (c[1] - a[1]) + c[0] * (a[1] - b[1]));
    const size = Math.max(hypot2(b[0] - a[0], b[1] - a[1]), hypot2(c[0] - b[0], c[1] - b[1]));
    if (Math.abs(d) <= UNIT_ZERO * size * size) return null;
    const a2 = a[0] * a[0] + a[1] * a[1], b2 = b[0] * b[0] + b[1] * b[1], c2 = c[0] * c[0] + c[1] * c[1];
    const center: P2 = [(a2 * (b[1] - c[1]) + b2 * (c[1] - a[1]) + c2 * (a[1] - b[1])) / d, (a2 * (c[0] - b[0]) + b2 * (a[0] - c[0]) + c2 * (b[0] - a[0])) / d];
    const r = hypot2(a[0] - center[0], a[1] - center[1]);
    const a0 = angleAt(center, a);
    const ccw = d > 0; // the turn a → b → c
    const span = (t: number) => { const x = ((t - a0) % TWO_PI + TWO_PI) % TWO_PI; return ccw ? x : x - TWO_PI; };
    let sweep = span(angleAt(center, c));
    if (Math.abs(sweep) < UNIT_ZERO) sweep = ccw ? TWO_PI : -TWO_PI;
    return { c: center, r, a0, sweep };
}

/** More straight pieces than this in one loop and the self-crossing check is skipped (it is quadratic). */
const MAX_CROSSING_PIECES = 4096;

/**
 * Whether a loop crosses itself (SWE001): two of its pieces, not next to
 * each other, pass through each other, each one's ends clear of the other's
 * line by more than `eps`. Arcs are followed by chords within `eps` of them.
 * Touching without crossing is not counted.
 * @internal
 */
export function crossesItself(loop: Loop2, eps: number): boolean {
    const pts = chordPoints(loop, eps);
    const n = pts.length;
    if (n < 4 || n > MAX_CROSSING_PIECES) return false;
    for (let i = 0; i < n; i++) {
        const a = pts[i], b = pts[(i + 1) % n];
        for (let j = i + 2; j < n; j++) {
            if (i === 0 && j === n - 1) continue;
            if (piecesCross(a, b, pts[j], pts[(j + 1) % n], eps)) return true;
        }
    }
    return false;
}

/** The side of `c` from the line `a`→`b`, as a signed distance. */
const sideOf = (a: P2, b: P2, c: P2): number => ((b[0] - a[0]) * (c[1] - a[1]) - (b[1] - a[1]) * (c[0] - a[0])) / (hypot2(b[0] - a[0], b[1] - a[1]) || 1);

/** Whether the pieces `a`→`b` and `c`→`d` pass through each other, each one's ends clear of the other's line by more than `eps`. */
function piecesCross(a: P2, b: P2, c: P2, d: P2, eps: number): boolean {
    const apart = (x: number, y: number) => (x > eps && y < -eps) || (x < -eps && y > eps);
    return apart(sideOf(a, b, c), sideOf(a, b, d)) && apart(sideOf(c, d, a), sideOf(c, d, b));
}

/** A loop's corners, its arcs followed by chords within `eps` of them. */
function chordPoints(loop: Loop2, eps: number): P2[] {
    const pts: P2[] = [];
    for (let i = 0; i < loop.length; i++) {
        const s = loop[i];
        pts.push(s.p);
        if (!s.arc) continue;
        const { c, r, a0, sweep } = s.arc;
        const step = r > eps ? 2 * Math.acos(1 - eps / r) : Math.PI / 2;
        const n = Math.min(256, Math.max(2, Math.ceil(Math.abs(sweep) / step)));
        for (let k = 1; k < n; k++) { const t = a0 + sweep * k / n; pts.push([c[0] + r * Math.cos(t), c[1] + r * Math.sin(t)]); }
    }
    return pts;
}

/** How far `p` is from the loop of corners `pts`, and whether the loop winds around it. */
function placeIn(pts: P2[], p: P2): { distance: number; inside: boolean } {
    let wind = 0, distance = Infinity;
    for (let i = 0; i < pts.length; i++) {
        const a = pts[i], b = pts[(i + 1) % pts.length];
        const ab = [b[0] - a[0], b[1] - a[1]], l2 = ab[0] * ab[0] + ab[1] * ab[1];
        const t = l2 > 0 ? Math.max(0, Math.min(1, ((p[0] - a[0]) * ab[0] + (p[1] - a[1]) * ab[1]) / l2)) : 0;
        distance = Math.min(distance, hypot2(p[0] - a[0] - t * ab[0], p[1] - a[1] - t * ab[1]));
        if (a[1] <= p[1]) { if (b[1] > p[1] && sideOf(a, b, p) > 0) wind++; } else if (b[1] <= p[1] && sideOf(a, b, p) < 0) wind--;
    }
    return { distance, inside: wind !== 0 };
}

/**
 * Whether two profiles' areas overlap: a boundary of one passes through a
 * boundary of the other, or a point inside one (a corner, or a point just
 * inside its outer loop) is inside the other's area, clear of its edges.
 * Touching along an edge or at a corner is not overlapping.
 * @internal
 */
export function profilesOverlap(a: Profile2, b: Profile2, eps: number): boolean {
    const loops = (p: Profile2) => [p.outer, ...p.holes].map((l) => chordPoints(l, eps));
    const la = loops(a), lb = loops(b);
    for (const x of la) {
        for (const y of lb) {
            for (let i = 0; i < x.length; i++) {
                for (let j = 0; j < y.length; j++) {
                    if (piecesCross(x[i], x[(i + 1) % x.length], y[j], y[(j + 1) % y.length], eps)) return true;
                }
            }
        }
    }
    // Inside the outer loop and outside every hole, clear of them all by more than `eps`.
    const inArea = (p: P2, l: P2[][]) => l.every((loop, k) => { const at = placeIn(loop, p); return at.distance > eps && at.inside === (k === 0); });
    // Points of each inside the other: its corners, and a point just inside its outer loop's first piece (two equal profiles share every corner).
    const probes = (l: P2[][]): P2[] => {
        const o = l[0], p = o[0], q = o[1 % o.length];
        const d = hypot2(q[0] - p[0], q[1] - p[1]) || 1, k = Math.min(4 * eps, d / 4) / d;
        // The outer loop runs counter-clockwise: its inside is on the left.
        const mid: P2 = [(p[0] + q[0]) / 2 - (q[1] - p[1]) * k, (p[1] + q[1]) / 2 + (q[0] - p[0]) * k];
        return [...o, mid];
    };
    return probes(la).some((p) => inArea(p, lb)) || probes(lb).some((p) => inArea(p, la));
}

/**
 * Reads profiles and their curves from one IFC file into 2D loops, in the
 * IR's units.
 * @internal
 */
export class IfcProfiles {
    private readonly g: IfcModel;
    private readonly eps: number;
    constructor(g: IfcModel, eps: number) {
        this.g = g;
        this.eps = eps;
    }

    private p2(v: StepValue | undefined): P2 {
        const p = this.g.point(v);
        return [p[0], p[1]];
    }

    /** A length attribute in the IR's units. */
    private length(v: StepValue | undefined, what: string): number {
        const x = num(v);
        if (x === null || !Number.isFinite(x)) throw new IfcUnsupported(what, 'a length that is not a number');
        return x * this.g.scale;
    }

    /** An optional length attribute in the IR's units (0 when not given). */
    private optLength(v: StepValue | undefined, what: string): number {
        if (num(v) === null) return 0;
        const x = this.length(v, what);
        if (x < 0) throw new IfcUnsupported(what, 'a negative radius');
        return x;
    }

    /** A flange slope in radians (0 when absent); refused at a right angle or more. */
    private slope(v: StepValue | undefined, what: string): number {
        const x = (num(v) ?? 0) * this.g.radians;
        if (!(Math.abs(x) < Math.PI / 2)) throw new IfcUnsupported(what, 'a flange slope of a right angle or more');
        return x;
    }

    /** An `IfcProfileDef` as its loops, outer counter-clockwise and holes clockwise. */
    profile(e: StepEntity, depth = 0): Profile2 {
        if (depth > 8) throw new IfcUnsupported(e.type, 'profiles nested more than 8 deep');
        const raw = this.rawProfile(e, depth);
        if ((e.type === 'IFCARBITRARYCLOSEDPROFILEDEF' || e.type === 'IFCARBITRARYPROFILEDEFWITHVOIDS') && [raw.outer, ...raw.holes].some((l) => crossesItself(l, this.eps))) {
            this.g.rules.note('SWE001');
            throw new IfcUnsupported(e.type, 'a boundary that crosses itself (SWE001)');
        }
        const outer = tidy(raw.outer, this.eps);
        if (!outer.length) throw new IfcUnsupported(e.type, 'a profile of no area');
        const area = loopArea(outer);
        if (Math.abs(area) <= this.eps * this.eps) throw new IfcUnsupported(e.type, 'a profile of no area');
        const holes = raw.holes.map((h) => tidy(h, this.eps)).filter((h) => h.length && Math.abs(loopArea(h)) > this.eps * this.eps);
        return {
            outer: area > 0 ? outer : reverseLoop(outer),
            holes: holes.map((h) => (loopArea(h) < 0 ? h : reverseLoop(h))),
        };
    }

    /**
     * A profile as the pieces it is made of: one, or each profile of an
     * `IfcCompositeProfileDef(ProfileType, ProfileName, Profiles, Label)`
     * (nested ones flattened). The pieces of a composite profile are one
     * area together, so they may touch along their edges but not overlap:
     * one that overlaps another is refused.
     */
    pieces(e: StepEntity, depth = 0): Profile2[] {
        if (e.type !== 'IFCCOMPOSITEPROFILEDEF') return [this.profile(e, depth)];
        if (depth > 8) throw new IfcUnsupported(e.type, 'profiles nested more than 8 deep');
        const out = listOf(e.args[2]).flatMap((p) => this.pieces(this.g.entity(p, e.type), depth + 1));
        if (!out.length) throw new IfcUnsupported(e.type, 'a composite profile of no profiles');
        for (let i = 0; i < out.length; i++) {
            for (let j = i + 1; j < out.length; j++) {
                if (profilesOverlap(out[i], out[j], this.eps)) throw new IfcUnsupported(e.type, 'profiles that overlap');
            }
        }
        return out;
    }

    private rawProfile(e: StepEntity, depth: number): Profile2 {
        const a = e.args;
        switch (e.type) {
            case 'IFCARBITRARYCLOSEDPROFILEDEF':
                // (ProfileType, ProfileName, OuterCurve)
                return { outer: this.closedCurve(this.g.entity(a[2], e.type)), holes: [] };
            case 'IFCARBITRARYPROFILEDEFWITHVOIDS':
                // (ProfileType, ProfileName, OuterCurve, InnerCurves)
                return { outer: this.closedCurve(this.g.entity(a[2], e.type)), holes: listOf(a[3]).map((c) => this.closedCurve(this.g.entity(c, e.type))) };
            case 'IFCRECTANGLEPROFILEDEF': {
                // (ProfileType, ProfileName, Position, XDim, YDim)
                const x = this.length(a[3], e.type) / 2, y = this.length(a[4], e.type) / 2;
                return { outer: placeLoop([{ p: [-x, -y] }, { p: [x, -y] }, { p: [x, y] }, { p: [-x, y] }], this.g.axis2(a[2])), holes: [] };
            }
            case 'IFCROUNDEDRECTANGLEPROFILEDEF': {
                // (ProfileType, ProfileName, Position, XDim, YDim, RoundingRadius)
                const x = this.length(a[3], e.type) / 2, y = this.length(a[4], e.type) / 2, r = this.length(a[5], e.type);
                return { outer: placeLoop(roundedRect(x, y, r, e.type), this.g.axis2(a[2])), holes: [] };
            }
            case 'IFCRECTANGLEHOLLOWPROFILEDEF': {
                // (ProfileType, ProfileName, Position, XDim, YDim, WallThickness, InnerFilletRadius, OuterFilletRadius)
                const x = this.length(a[3], e.type) / 2, y = this.length(a[4], e.type) / 2, t = this.length(a[5], e.type);
                const ri = num(a[6]) !== null ? this.length(a[6], e.type) : 0, ro = num(a[7]) !== null ? this.length(a[7], e.type) : 0;
                if (!(t > 0 && t < Math.min(x, y))) throw new IfcUnsupported(e.type, 'a wall as thick as the section');
                const m = this.g.axis2(a[2]);
                return { outer: placeLoop(roundedRect(x, y, ro, e.type), m), holes: [placeLoop(roundedRect(x - t, y - t, ri, e.type), m)] };
            }
            case 'IFCCIRCLEPROFILEDEF': {
                // (ProfileType, ProfileName, Position, Radius)
                const r = this.length(a[3], e.type);
                return { outer: placeLoop(circle([0, 0], r), this.g.axis2(a[2])), holes: [] };
            }
            case 'IFCCIRCLEHOLLOWPROFILEDEF': {
                // (ProfileType, ProfileName, Position, Radius, WallThickness)
                const r = this.length(a[3], e.type), t = this.length(a[4], e.type);
                if (!(t > 0 && t < r)) throw new IfcUnsupported(e.type, 'a wall as thick as the section');
                const m = this.g.axis2(a[2]);
                return { outer: placeLoop(circle([0, 0], r), m), holes: [placeLoop(circle([0, 0], r - t), m)] };
            }
            case 'IFCISHAPEPROFILEDEF': {
                // (ProfileType, ProfileName, Position, OverallWidth, OverallDepth, WebThickness, FlangeThickness, FilletRadius, FlangeEdgeRadius, FlangeSlope); IFC2X3 stops at FilletRadius
                const b = this.length(a[3], e.type) / 2, h = this.length(a[4], e.type) / 2, w = this.length(a[5], e.type) / 2, tf = this.length(a[6], e.type);
                const r = this.optLength(a[7], e.type), re = this.optLength(a[8], e.type);
                // A sloped flange is FlangeThickness thick at its tips and thickens toward the web, as IfcOpenShell
                // reads it (the standard does not say where the thickness is measured).
                const k = Math.tan(this.slope(a[9], e.type));
                const tw = tf + (b - w) * k;
                if (!(w > 0 && w < b && tf > 0 && 2 * tw < 2 * h)) throw new IfcUnsupported(e.type, 'a web or flange that does not fit the section');
                return { outer: placeLoop(rounded([
                    [-b, -h, 0], [b, -h, 0], [b, -h + tf, re], [w, -h + tw, r], [w, h - tw, r], [b, h - tf, re],
                    [b, h, 0], [-b, h, 0], [-b, h - tf, re], [-w, h - tw, r], [-w, -h + tw, r], [-b, -h + tf, re],
                ], e.type), this.g.axis2(a[2])), holes: [] };
            }
            case 'IFCLSHAPEPROFILEDEF': {
                // (ProfileType, ProfileName, Position, Depth, Width, Thickness, FilletRadius, EdgeRadius, LegSlope); IFC2X3 adds the centroid
                const d = this.length(a[3], e.type);
                const wd = num(a[4]) !== null ? this.length(a[4], e.type) : d;
                const t = this.length(a[5], e.type), r = this.optLength(a[6], e.type), re = this.optLength(a[7], e.type);
                // A sloped leg is Thickness thick on the profile's axis (the leg along x at x = 0, the leg along y at
                // y = 0), thinning toward its tip, as IfcOpenShell reads it (the standard does not say).
                const k = Math.tan(this.slope(a[8], e.type));
                const x = wd / 2, y = d / 2;
                // The inner faces y = -y + t - k·u and u = -x + t - k·v meet at the inner corner (u, v).
                const u = (-x + t - k * (-y + t)) / (1 - k * k), v = -y + t - k * u;
                if (!(t > 0 && t < d && t < wd && t - k * x > 0 && t - k * y > 0 && u < x && v < y)) throw new IfcUnsupported(e.type, 'a leg as thick as the section');
                return { outer: placeLoop(rounded([
                    [-x, -y, 0], [x, -y, 0], [x, -y + t - k * x, re], [u, v, r], [-x + t - k * y, y, re], [-x, y, 0],
                ], e.type), this.g.axis2(a[2])), holes: [] };
            }
            case 'IFCTSHAPEPROFILEDEF': {
                // (ProfileType, ProfileName, Position, Depth, FlangeWidth, WebThickness, FlangeThickness, FilletRadius, FlangeEdgeRadius, WebEdgeRadius, WebSlope, FlangeSlope)
                const y = this.length(a[3], e.type) / 2, b = this.length(a[4], e.type) / 2, w = this.length(a[5], e.type) / 2, tf = this.length(a[6], e.type);
                const r = this.optLength(a[7], e.type), re = this.optLength(a[8], e.type), rw = this.optLength(a[9], e.type);
                // As IfcOpenShell reads a sloped web and flange (the standard does not say where they are measured):
                // the web is WebThickness thick on the profile's x axis (y = 0), thickening toward the flange; the
                // flange is FlangeThickness thick halfway out along each side, thickening toward the web.
                const kw = Math.tan(this.slope(a[10], e.type)), kf = Math.tan(this.slope(a[11], e.type));
                const half = (v: number) => w + v * kw;
                const under = (u: number) => y - tf - (b / 2 - u) * kf;
                // The web's face u = w + v·kw meets the flange's underside v = y - tf - (b/2 - u)·kf at (cu, cv).
                const cv = (y - tf - (b / 2 - w) * kf) / (1 - kw * kf), cu = half(cv);
                if (!(w > 0 && half(-y) > 0 && cu < b && tf > 0 && under(b) < y && cv > -y)) throw new IfcUnsupported(e.type, 'a web or flange that does not fit the section');
                return { outer: placeLoop(rounded([
                    [-half(-y), -y, rw], [half(-y), -y, rw], [cu, cv, r], [b, under(b), re], [b, y, 0], [-b, y, 0], [-b, under(b), re], [-cu, cv, r],
                ], e.type), this.g.axis2(a[2])), holes: [] };
            }
            case 'IFCUSHAPEPROFILEDEF': {
                // (ProfileType, ProfileName, Position, Depth, FlangeWidth, WebThickness, FlangeThickness, FilletRadius, EdgeRadius, FlangeSlope); IFC2X3 adds the centroid
                const y = this.length(a[3], e.type) / 2, x = this.length(a[4], e.type) / 2, tw = this.length(a[5], e.type), tf = this.length(a[6], e.type);
                const r = this.optLength(a[7], e.type), re = this.optLength(a[8], e.type);
                // A sloped flange's inner face passes through its thickness on the profile's y axis, half the flange width
                // from the web's back (the standard's figure), thickening toward the web.
                const k = Math.tan(this.slope(a[9], e.type));
                const inner = (u: number) => tf - u * k;
                if (!(tw > 0 && tw < 2 * x && tf > 0 && inner(x) > 0 && inner(-x + tw) < y)) throw new IfcUnsupported(e.type, 'a web or flange that does not fit the section');
                return { outer: placeLoop(rounded([
                    [-x, -y, 0], [x, -y, 0], [x, -y + inner(x), re], [-x + tw, -y + inner(-x + tw), r], [-x + tw, y - inner(-x + tw), r], [x, y - inner(x), re], [x, y, 0], [-x, y, 0],
                ], e.type), this.g.axis2(a[2])), holes: [] };
            }
            case 'IFCCSHAPEPROFILEDEF': {
                // (ProfileType, ProfileName, Position, Depth, Width, WallThickness, Girth, InternalFilletRadius); IFC2X3 adds the centroid
                const y = this.length(a[3], e.type) / 2, x = this.length(a[4], e.type) / 2, t = this.length(a[5], e.type), g = this.length(a[6], e.type);
                const ri = this.optLength(a[7], e.type), ro = ri > 0 ? ri + t : 0;
                if (!(t > 0 && t < x && t < y)) throw new IfcUnsupported(e.type, 'a wall as thick as the section');
                if (!(g > t && g < y)) throw new IfcUnsupported(e.type, 'a lip that does not fit the section');
                return { outer: placeLoop(rounded([
                    [-x, -y, ro], [x, -y, ro], [x, -y + g, 0], [x - t, -y + g, 0], [x - t, -y + t, ri], [-x + t, -y + t, ri],
                    [-x + t, y - t, ri], [x - t, y - t, ri], [x - t, y - g, 0], [x, y - g, 0], [x, y, ro], [-x, y, ro],
                ], e.type), this.g.axis2(a[2])), holes: [] };
            }
            case 'IFCZSHAPEPROFILEDEF': {
                // (ProfileType, ProfileName, Position, Depth, FlangeWidth, WebThickness, FlangeThickness, FilletRadius, EdgeRadius)
                const y = this.length(a[3], e.type) / 2, bf = this.length(a[4], e.type), w = this.length(a[5], e.type) / 2, tf = this.length(a[6], e.type);
                const r = this.optLength(a[7], e.type), re = this.optLength(a[8], e.type);
                if (!(w > 0 && 2 * w < bf && tf > 0 && tf < y)) throw new IfcUnsupported(e.type, 'a web or flange that does not fit the section');
                const x = bf;
                return { outer: placeLoop(rounded([
                    [-w, -y, 0], [x, -y, 0], [x, -y + tf, re], [w, -y + tf, r], [w, y, 0], [-x, y, 0], [-x, y - tf, re], [-w, y - tf, r],
                ], e.type), this.g.axis2(a[2])), holes: [] };
            }
            case 'IFCTRAPEZIUMPROFILEDEF': {
                // (ProfileType, ProfileName, Position, BottomXDim, TopXDim, YDim, TopXOffset)
                const bx = this.length(a[3], e.type), tx = this.length(a[4], e.type), y = this.length(a[5], e.type) / 2, off = this.length(a[6], e.type);
                if (!(bx > 0 && tx > 0 && y > 0)) throw new IfcUnsupported(e.type, 'a size of no length');
                const x0 = -bx / 2;
                return { outer: placeLoop([{ p: [x0, -y] }, { p: [x0 + bx, -y] }, { p: [x0 + off + tx, y] }, { p: [x0 + off, y] }], this.g.axis2(a[2])), holes: [] };
            }
            case 'IFCDERIVEDPROFILEDEF': {
                // (ProfileType, ProfileName, ParentProfile, Operator, Label)
                const parent = this.profile(this.g.entity(a[2], e.type), depth + 1);
                const m = this.operator2d(a[3]);
                // SWE002: a mirror belongs in IfcMirroredProfileDef; read either way (`profile` winds the loops again).
                if (m[0] * m[5] - m[4] * m[1] < 0) this.g.rules.note('SWE002');
                return { outer: placeLoop(parent.outer, m), holes: parent.holes.map((h) => placeLoop(h, m)) };
            }
            case 'IFCMIRROREDPROFILEDEF': {
                // (ProfileType, ProfileName, ParentProfile, Operator (derived: the mirror in the y axis), Label)
                const parent = this.profile(this.g.entity(a[2], e.type), depth + 1);
                const m: Mat4 = [-1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1];
                return { outer: placeLoop(parent.outer, m), holes: parent.holes.map((h) => placeLoop(h, m)) };
            }
            default:
                throw new IfcUnsupported(e.type, 'this profile kind is not read yet');
        }
    }

    /** An `IfcCartesianTransformationOperator2D` with no scale, as a 2D rigid placement. */
    private operator2d(v: StepValue | undefined): Mat4 {
        const e = this.g.entity(v, 'IFCCARTESIANTRANSFORMATIONOPERATOR2D');
        if (e.type !== 'IFCCARTESIANTRANSFORMATIONOPERATOR2D') throw new IfcUnsupported(e.type, 'a nonuniform profile operator');
        // (Axis1, Axis2, LocalOrigin, Scale): a uniform scale, as a tapered extrusion's end profile has.
        const s = num(e.args[3]) ?? 1;
        if (!(s > 0)) throw new IfcUnsupported(e.type, 'a scale that is not positive');
        const x0 = this.g.maybe(e.args[0]) ? this.g.direction(e.args[0]) : [1, 0, 0];
        const l = hypot2(x0[0], x0[1]);
        if (!(l > 0)) throw new IfcUnsupported(e.type, 'an axis of no length');
        const x = [x0[0] / l, x0[1] / l];
        let y = [-x[1], x[0]];
        if (this.g.maybe(e.args[1])) {
            const y0 = this.g.direction(e.args[1]);
            if (y0[0] * y[0] + y0[1] * y[1] < 0) y = [x[1], -x[0]];
        }
        const o = this.g.point(e.args[2]);
        return [s * x[0], s * x[1], 0, 0, s * y[0], s * y[1], 0, 0, 0, 0, 1, 0, o[0], o[1], 0, 1];
    }

    /** A closed bounded curve as a loop. */
    closedCurve(e: StepEntity): Loop2 {
        const loop = this.curve(e, 0);
        if (!loop.length) throw new IfcUnsupported(e.type, 'an empty curve');
        // A curve written closed ends where it starts: the last point is dropped by `tidy`.
        return loop;
    }

    /**
     * A bounded curve as pieces from its start; the end of the last is the
     * start of the first once the loop is closed (a closed curve's last
     * point repeats its first, and `tidy` drops it).
     */
    private curve(e: StepEntity, depth: number): Loop2 {
        if (depth > 8) throw new IfcUnsupported(e.type, 'curves nested more than 8 deep');
        switch (e.type) {
            case 'IFCPOLYLINE': {
                const refs = listOf(e.args[0]);
                const pts = refs.map((p) => this.p2(p));
                // GEM111: no two points within the precision; a closing point is the first by reference.
                for (let k = 1; k < pts.length; k++) {
                    const near = hypot2(pts[k][0] - pts[k - 1][0], pts[k][1] - pts[k - 1][1]) <= this.eps;
                    if (near) this.g.rules.note('GEM111');
                }
                const last = pts.length - 1;
                if (last > 1 && refId(refs[0]) !== refId(refs[last]) && hypot2(pts[0][0] - pts[last][0], pts[0][1] - pts[last][1]) <= this.eps) this.g.rules.note('GEM111');
                return pts.map((p) => ({ p }));
            }
            case 'IFCINDEXEDPOLYCURVE':
                return this.indexedPolyCurve(e);
            case 'IFCCOMPOSITECURVE':
            case 'IFCCOMPOSITECURVEONSURFACE':
            case 'IFC2DCOMPOSITECURVE': {
                // (Segments, SelfIntersect); a segment is (Transition, SameSense, ParentCurve)
                const out: Loop2 = [];
                for (const sv of listOf(e.args[0])) {
                    const s = this.g.entity(sv, e.type);
                    if (s.type !== 'IFCCOMPOSITECURVESEGMENT') throw new IfcUnsupported(s.type, 'a composite curve segment of this kind');
                    let piece = this.openCurve(this.g.entity(s.args[2], s.type), depth + 1);
                    if (isFalse(s.args[1])) piece = reverseOpen(piece);
                    out.push(...piece.slice(0, -1));
                    // The last point of the last segment closes the loop; drop it below.
                    if (sv === listOf(e.args[0]).at(-1)) out.push(piece[piece.length - 1]);
                }
                return out;
            }
            case 'IFCCIRCLE': {
                // (Position, Radius)
                const m = this.g.axis2(e.args[0]);
                return placeLoop(circle([0, 0], this.length(e.args[1], e.type)), m);
            }
            default:
                throw new IfcUnsupported(e.type, 'this curve kind is not read yet');
        }
    }

    /**
     * An open curve as its pieces and a closing point: the last element
     * holds the curve's end point and nothing else.
     */
    openCurve(e: StepEntity, depth: number): Loop2 {
        if (e.type === 'IFCPOLYLINE') return listOf(e.args[0]).map((p) => ({ p: this.p2(p) }));
        if (e.type === 'IFCTRIMMEDCURVE') return this.trimmed(e);
        if (e.type === 'IFCINDEXEDPOLYCURVE') {
            const pieces = this.indexedPolyCurve(e);
            return pieces;
        }
        if (e.type === 'IFCCOMPOSITECURVE') {
            const all = this.curve(e, depth);
            return all;
        }
        throw new IfcUnsupported(e.type, 'this curve kind is not read yet in a composite curve');
    }

    /** `IfcTrimmedCurve(BasisCurve, Trim1, Trim2, SenseAgreement, MasterRepresentation)` of a circle or a line, as an open piece list. */
    private trimmed(e: StepEntity): Loop2 {
        const basis = this.g.entity(e.args[0], e.type);
        const sense = !isFalse(e.args[3]);
        const preferPoint = e.args[4]?.k === 'enum' ? e.args[4].v !== 'PARAMETER' : true;
        if (basis.type === 'IFCCIRCLE') {
            const m = this.g.axis2(basis.args[0]);
            const r = this.length(basis.args[1], basis.type);
            const c: P2 = [m[12], m[13]];
            const turn = Math.atan2(m[1], m[0]);
            const mirrored = m[0] * m[5] - m[4] * m[1] < 0;
            const trimAngle = (trim: StepValue | undefined): number => {
                const items = listOf(trim);
                const pt = items.find((x) => x.k === 'ref');
                const par = items.find((x) => x.k === 'typed' && x.type === 'IFCPARAMETERVALUE');
                if (pt && (preferPoint || !par)) return angleAt(c, this.p2(pt));
                if (par) { const t = num(par)! * this.g.radians; return mirrored ? turn - t : turn + t; }
                if (pt) return angleAt(c, this.p2(pt));
                throw new IfcUnsupported(e.type, 'a trim with neither a point nor a parameter');
            };
            const a0 = trimAngle(e.args[1]), a1 = trimAngle(e.args[2]);
            // The circle's own sense, as seen in the profile's plane.
            const ccw = sense !== mirrored;
            let sweep = ccw ? ((a1 - a0) % TWO_PI + TWO_PI) % TWO_PI : -((((a0 - a1) % TWO_PI) + TWO_PI) % TWO_PI);
            if (Math.abs(sweep) < UNIT_ZERO) sweep = ccw ? TWO_PI : -TWO_PI;
            const at = (a: number): P2 => [c[0] + r * Math.cos(a), c[1] + r * Math.sin(a)];
            return [{ p: at(a0), arc: { c, r, a0, sweep } }, { p: at(a0 + sweep) }];
        }
        if (basis.type === 'IFCLINE') {
            const items1 = listOf(e.args[1]).find((x) => x.k === 'ref');
            const items2 = listOf(e.args[2]).find((x) => x.k === 'ref');
            if (!items1 || !items2) throw new IfcUnsupported(e.type, 'a line trimmed by parameter');
            const a = this.p2(items1), b = this.p2(items2);
            return sense ? [{ p: a }, { p: b }] : [{ p: b }, { p: a }];
        }
        throw new IfcUnsupported(basis.type, 'a trimmed curve on this basis is not read yet');
    }

    /** `IfcIndexedPolyCurve(Points, Segments, SelfIntersect)`: lines and three-point arcs over a point list. */
    private indexedPolyCurve(e: StepEntity): Loop2 {
        const list = this.g.entity(e.args[0], e.type);
        if (list.type !== 'IFCCARTESIANPOINTLIST2D') throw new IfcUnsupported(list.type, 'an indexed curve not in 2D');
        const pts: P2[] = listOf(list.args[0]).map((v) => { const c = this.g.nums(v, list.type); return [c[0] * this.g.scale, c[1] * this.g.scale]; });
        const at = (i: StepValue): P2 => {
            const k = num(i);
            const p = k !== null ? pts[k - 1] : undefined;
            if (!p) throw new IfcUnsupported(e.type, 'an index past the point list');
            return p;
        };
        const segs = listOf(e.args[1]);
        if (!segs.length) return pts.map((p) => ({ p }));
        const out: Loop2 = [];
        let last: P2 | null = null;
        for (const s of segs) {
            if (s.k !== 'typed') throw new IfcUnsupported(e.type, 'a segment that is not a line or an arc index');
            const idx = listOf(s.args[0]);
            if (s.type === 'IFCLINEINDEX') {
                for (let k = 0; k + 1 < idx.length; k++) {
                    const p = at(idx[k]), q = at(idx[k + 1]);
                    if (hypot2(q[0] - p[0], q[1] - p[1]) <= this.eps) this.g.rules.note('GEM112');
                    out.push({ p });
                }
                last = at(idx[idx.length - 1]);
            } else if (s.type === 'IFCARCINDEX') {
                const [a, b, c] = [at(idx[0]), at(idx[1]), at(idx[2])];
                if (hypot2(b[0] - a[0], b[1] - a[1]) <= this.eps || hypot2(c[0] - b[0], c[1] - b[1]) <= this.eps) this.g.rules.note('GEM112');
                const arc = arcThrough(a, b, c);
                if (!arc) this.g.rules.note('GEM113');
                out.push(arc ? { p: a, arc } : { p: a });
                last = c;
            } else {
                throw new IfcUnsupported(s.type, 'a segment kind not read yet');
            }
        }
        if (last) out.push({ p: last });
        return out;
    }
}

/** An open piece list run the other way (its last element is its end point alone). */
function reverseOpen(piece: Loop2): Loop2 {
    const out: Loop2 = [];
    for (let k = piece.length - 2; k >= 0; k--) {
        const s = piece[k];
        const p = piece[k + 1].p;
        out.push(s.arc ? { p, arc: { ...s.arc, a0: s.arc.a0 + s.arc.sweep, sweep: -s.arc.sweep } } : { p });
    }
    out.push({ p: piece[0].p });
    return out;
}

/** A whole circle as one piece. */
function circle(c: P2, r: number): Loop2 {
    if (!(r > 0)) throw new IfcUnsupported('IFCCIRCLEPROFILEDEF', 'a radius of no length');
    return [{ p: [c[0] + r, c[1]], arc: { c, r, a0: 0, sweep: TWO_PI } }];
}

/** A rectangle of half sizes `x`, `y` about the origin, its corners rounded by `r` (0: square). */
function roundedRect(x: number, y: number, r: number, what: string): Loop2 {
    if (!(x > 0 && y > 0)) throw new IfcUnsupported(what, 'a size of no length');
    if (!(r > 0)) return [{ p: [-x, -y] }, { p: [x, -y] }, { p: [x, y] }, { p: [-x, y] }];
    if (r > Math.min(x, y) + UNIT_ZERO) throw new IfcUnsupported(what, 'a rounding larger than the section');
    const q = Math.PI / 2;
    const corner = (cx: number, cy: number, a0: number): Seg2 => ({ p: [cx + r * Math.cos(a0), cy + r * Math.sin(a0)], arc: { c: [cx, cy], r, a0, sweep: q } });
    return [
        { p: [-x + r, -y] }, corner(x - r, -y + r, -q),
        { p: [x, -y + r] }, corner(x - r, y - r, 0),
        { p: [x - r, y] }, corner(-x + r, y - r, q),
        { p: [-x, y - r] }, corner(-x + r, -y + r, Math.PI),
    ];
}


/**
 * A counter-clockwise polygon whose corners `[x, y, r]` are each rounded
 * by a circular arc of radius `r` tangent to both sides (0: kept sharp),
 * convex or concave alike: the fillet of the parameterized steel
 * sections. Refused where two roundings on one side overlap.
 */
function rounded(corners: [number, number, number][], what: string): Loop2 {
    const n = corners.length;
    const cut: number[] = [];
    const out: Loop2 = [];
    const pieces: { t1: P2; t2: P2; arc?: Seg2['arc'] }[] = [];
    for (let i = 0; i < n; i++) {
        const [vx, vy, r] = corners[i];
        const [px, py] = corners[(i + n - 1) % n], [nx, ny] = corners[(i + 1) % n];
        const lu = hypot2(px - vx, py - vy), lw = hypot2(nx - vx, ny - vy);
        if (!(lu > 0 && lw > 0)) throw new IfcUnsupported(what, 'a side of no length');
        if (!(r > 0)) { cut.push(0); pieces.push({ t1: [vx, vy], t2: [vx, vy] }); continue; }
        const u: P2 = [(px - vx) / lu, (py - vy) / lu], w: P2 = [(nx - vx) / lw, (ny - vy) / lw];
        const theta = Math.acos(Math.max(-1, Math.min(1, u[0] * w[0] + u[1] * w[1])));
        if (!(theta > UNIT_ZERO && Math.PI - theta > UNIT_ZERO)) throw new IfcUnsupported(what, 'a rounded corner that is not a corner');
        const d = r / Math.tan(theta / 2);
        const bl = hypot2(u[0] + w[0], u[1] + w[1]);
        const h = r / Math.sin(theta / 2);
        const c: P2 = [vx + (u[0] + w[0]) / bl * h, vy + (u[1] + w[1]) / bl * h];
        const t1: P2 = [vx + u[0] * d, vy + u[1] * d], t2: P2 = [vx + w[0] * d, vy + w[1] * d];
        // The turn at the corner: left (convex, counter-clockwise arc) or right (concave).
        const turn = Math.sign((vx - px) * (ny - vy) - (vy - py) * (nx - vx));
        cut.push(d);
        pieces.push({ t1, t2, arc: { c, r, a0: angleAt(c, t1), sweep: turn * (Math.PI - theta) } });
    }
    for (let i = 0; i < n; i++) {
        const j = (i + 1) % n;
        const side = hypot2(corners[j][0] - corners[i][0], corners[j][1] - corners[i][1]);
        if (cut[i] + cut[j] > side * (1 + UNIT_ZERO)) throw new IfcUnsupported(what, 'roundings larger than the side between them');
    }
    for (const pc of pieces) {
        if (pc.arc) {
            out.push({ p: pc.t1, arc: pc.arc });
            out.push({ p: pc.t2 });
        } else out.push({ p: pc.t1 });
    }
    return out;
}
