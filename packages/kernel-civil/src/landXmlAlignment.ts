// A LandXML alignment as kernel-civil's design parameters: its horizontal
// geometry (CoordGeom: Line, Curve, Spiral), its stationing (staStart,
// StaEquation) and its design profile (the first ProfAlign: PVI with
// ParaCurve, UnsymParaCurve and CircCurve).
//
// A segment's start, end and other points are what the file fixes; its
// direction attributes are not read, since programs write them in
// different conventions (LandXML 1.2 says counterclockwise from north,
// and many writers use a clockwise azimuth). Each segment's start
// direction comes from its own points (the chord of a line, the radius
// of an arc, the tangent through a spiral's PI), and is then turned about
// the start so the segment's computed end lies on the line to its stated
// end. What is left (the stated end against the computed one) is the
// segment's miss, reported.

import { alignmentFromDesign, hypot2, libm, type Alignment, type HorizontalKind, type HorizontalSegment, type StationEquation, type VerticalSegment } from '@commonplace-technologies/kernel/step-support';
import { decimalToNumber, parseDecimal, type Decimal } from './landXmlDecimal';
import type { LandXmlFrame } from './landXmlFrame';
import { readPoint, readTuples } from './landXmlFrame';
import type { XmlElement } from './landXmlParse';

/**
 * LandXML spiral types and the IFC 4.3 horizontal kinds they are.
 * @internal
 */
export const LANDXML_SPIRALS: Readonly<Record<string, HorizontalKind>> = {
    clothoid: 'CLOTHOID',
    cubicParabola: 'CUBIC',
    bloss: 'BLOSSCURVE',
    cosine: 'COSINECURVE',
    sinusoid: 'SINECURVE',
    biquadratic: 'HELMERTCURVE',
    biquadraticParabola: 'HELMERTCURVE',
};

/**
 * Why an alignment was not read: a code for the kind of reason and its words' parameters.
 * @internal
 */
export interface AlignmentProblem {
    readonly why: 'element-not-read' | 'spiral-not-read' | 'bad-number' | 'missing-point' | 'misses-end' | 'no-segments' | 'civil';
    readonly element?: string;
    readonly index?: number;
    readonly detail?: string;
    readonly miss?: number;
}

/**
 * An alignment read, or why not; with what the read noticed on the way.
 * @internal
 */
export interface AlignmentRead {
    readonly name: string;
    readonly alignment?: Alignment;
    readonly problem?: AlignmentProblem;
    /** Segments read, and the largest distance, in meters, between a stated end and the computed one. */
    readonly segments: number;
    readonly worstMiss: number;
    /** Stated segment stations that disagree with the computed ones by more than the file's precision, and by how much at most (meters). */
    readonly stationsOff: number;
    readonly worstStationOff: number;
    /** Every profile after the first design profile: further design profiles (ProfAlign) and ground profiles (ProfSurf). */
    readonly profiles: readonly ProfileRead[];
    /** Its cross sections, each line a run of points in the file frame (meters). */
    readonly sections: readonly SectionRead[];
    /** Its superelevation, as the file states it. */
    readonly superelevation: readonly SuperelevationRead[];
    /** Elements under the alignment left unread, by name (Cant, Superelevation, CrossSects …). */
    readonly notRead: ReadonlyMap<string, number>;
}

/**
 * A profile beside an alignment's first: the alignment with its heights, or why it was not read.
 * @internal
 */
export interface ProfileRead {
    readonly name: string;
    /** A ground profile (ProfSurf), as surveyed; else a design profile (ProfAlign). */
    readonly ground: boolean;
    readonly alignment?: Alignment;
    readonly problem?: AlignmentProblem;
}

/**
 * One cross section: its station (meters) and its lines, each a run of points in the file frame, drawn
 * upright across the alignment there (offsets to the right positive, as LandXML states).
 * @internal
 */
export interface SectionRead {
    readonly name: string;
    readonly station: number;
    readonly lines: readonly (readonly [number, number, number][])[];
}

/**
 * One Superelevation element: its control stations (meters, as stations) and full rate (rise over run).
 * @internal
 */
export interface SuperelevationRead {
    readonly rate: number;
    readonly adverse: boolean;
    readonly stations: Readonly<Partial<Record<SuperelevationStation, number>>>;
}

/** The control stations a Superelevation element names, by their LandXML element (or attribute). */
const SUPERELEVATION_STATIONS = {
    start: 'staStart', end: 'staEnd',
    beginRunout: 'BeginRunoutSta', beginRunoff: 'BeginRunoffSta', fullSuper: 'FullSuperSta',
    runoff: 'RunoffSta', startOfRunout: 'StartofRunoutSta', endOfRunout: 'EndofRunoutSta',
} as const;
type SuperelevationStation = keyof typeof SUPERELEVATION_STATIONS;

type P2 = [number, number];

const num = (s: string | undefined): number | undefined => {
    if (s === undefined) return undefined;
    const d = parseDecimal(s);
    return d === undefined ? undefined : Number(`${d.digits}e${d.exponent}`);
};

/** A radius as LandXML writes it: a number, or INF for a straight (null). */
const radius = (s: string | undefined): number | null | undefined => {
    if (s === undefined) return undefined;
    if (/^\s*[+-]?INF\s*$/i.test(s)) return null;
    return num(s);
};

const sub = (a: P2, b: P2): P2 => [a[0] - b[0], a[1] - b[1]];
const len = (a: P2) => hypot2(a[0], a[1]);
const angleOf = (a: P2) => libm.atan2(a[1], a[0]);

/** The end of a single horizontal segment, as kernel-civil computes it. */
function segmentEnd(seg: HorizontalSegment): P2 {
    const a = alignmentFromDesign({ horizontal: [seg] });
    const p = a.at(a.length).point;
    return [p[0], p[1]];
}

/**
 * The horizontal segment one CoordGeom element states, turned to meet its
 * stated end, and its miss; or why it cannot be read.
 */
function horizontalOf(el: XmlElement, frame: LandXmlFrame, index: number): { seg: HorizontalSegment; miss: number; staStart?: number } | AlignmentProblem {
    const pointOf = (name: string): P2 | undefined => {
        const c = el.children.find((x) => x.name === name);
        const t = c && readPoint(c.text);
        if (!t) return undefined;
        const p = frame.point(t.slice(0, 2));
        return [p[0], p[1]];
    };
    const start = pointOf('Start'), end = pointOf('End');
    if (!start || !end) return { why: 'missing-point', element: el.name, index };
    const statedLength = num(el.attrs.length);
    const lengthM = statedLength === undefined ? undefined : frame.length(statedLength);
    const staStart = num(el.attrs.staStart);
    let seg: HorizontalSegment;
    switch (el.name) {
        case 'Line': {
            const chord = sub(end, start);
            seg = { kind: 'LINE', start, startDirection: angleOf(chord), length: lengthM ?? len(chord) };
            break;
        }
        case 'Curve': {
            const center = pointOf('Center');
            if (!center) return { why: 'missing-point', element: el.name, index };
            const cw = el.attrs.rot === 'cw';
            const r0 = sub(start, center), r1 = sub(end, center);
            const r = num(el.attrs.radius) !== undefined ? frame.length(num(el.attrs.radius)!) : len(r0);
            if (!(r > 0)) return { why: 'bad-number', element: el.name, index, detail: 'radius' };
            // The angle swept, the way the arc turns, in (0, 2π].
            let sweep = angleOf(r1) - angleOf(r0);
            if (cw) sweep = -sweep;
            while (sweep <= 0) sweep += 2 * Math.PI;
            const turn = cw ? -1 : 1;
            seg = { kind: 'CIRCULARARC', start, startDirection: angleOf(r0) + (turn * Math.PI) / 2, startRadius: turn * r, endRadius: turn * r, length: lengthM ?? r * sweep };
            break;
        }
        case 'Spiral': {
            const kind = LANDXML_SPIRALS[el.attrs.spiType ?? 'clothoid'];
            if (!kind) return { why: 'spiral-not-read', element: el.attrs.spiType, index };
            const pi = pointOf('PI');
            if (!pi) return { why: 'missing-point', element: el.name, index };
            const r0 = radius(el.attrs.radiusStart), r1 = radius(el.attrs.radiusEnd);
            if (r0 === undefined || r1 === undefined || lengthM === undefined) return { why: 'bad-number', element: el.name, index, detail: 'radiusStart, radiusEnd, length' };
            const turn = el.attrs.rot === 'cw' ? -1 : 1;
            const signed = (r: number | null) => (r === null ? null : turn * frame.length(r));
            seg = { kind, start, startDirection: angleOf(sub(pi, start)), startRadius: signed(r0), endRadius: signed(r1), length: lengthM };
            break;
        }
        default:
            return { why: 'element-not-read', element: el.name, index };
    }
    if (!Object.values(seg).every((v) => typeof v !== 'number' || Number.isFinite(v))) return { why: 'bad-number', element: el.name, index };
    // Turned about its start so its end lies on the chord to the stated end.
    const computed = segmentEnd(seg);
    const want = sub(end, start), got = sub(computed, start);
    if (len(want) > 0 && len(got) > 0) {
        seg = { ...seg, startDirection: seg.startDirection + angleOf(want) - angleOf(got) };
    }
    const turned = segmentEnd(seg);
    return { seg, miss: len(sub(turned, end)), ...(staStart !== undefined ? { staStart } : {}) };
}

/**
 * The profile of an alignment from a ProfAlign: its PVIs (station,
 * elevation) with the vertical curves at them, as kernel-civil's vertical
 * segments; distances along from stations by the alignment's own
 * stationing.
 */
function profileOf(prof: XmlElement, frame: LandXmlFrame, distanceAt: (station: number) => number): VerticalSegment[] | AlignmentProblem {
    interface Pvi { s: number; z: number; curve?: { kind: 'para'; lin: number; lout: number } | { kind: 'circ'; r: number } }
    const pvis: Pvi[] = [];
    for (const [i, el] of prof.children.entries()) {
        const words = el.text.trim().split(/\s+/);
        if (!['PVI', 'ParaCurve', 'UnsymParaCurve', 'CircCurve'].includes(el.name)) {
            if (el.name === 'Feature') continue;
            return { why: 'element-not-read', element: el.name, index: i };
        }
        const st = num(words[0]), zd = words[1] !== undefined ? parseDecimal(words[1]) : undefined;
        if (st === undefined || zd === undefined || words.length !== 2) return { why: 'bad-number', element: el.name, index: i };
        const d = distanceAt(frame.length(st));
        const p: Pvi = { s: d, z: frame.height(zd) };
        if (el.name === 'ParaCurve') {
            const L = num(el.attrs.length);
            if (L === undefined) return { why: 'bad-number', element: el.name, index: i, detail: 'length' };
            p.curve = { kind: 'para', lin: frame.length(L) / 2, lout: frame.length(L) / 2 };
        } else if (el.name === 'UnsymParaCurve') {
            const a = num(el.attrs.lengthIn), b = num(el.attrs.lengthOut);
            if (a === undefined || b === undefined) return { why: 'bad-number', element: el.name, index: i, detail: 'lengthIn, lengthOut' };
            p.curve = { kind: 'para', lin: frame.length(a), lout: frame.length(b) };
        } else if (el.name === 'CircCurve') {
            const r = num(el.attrs.radius);
            if (r === undefined || r === 0) return { why: 'bad-number', element: el.name, index: i, detail: 'radius' };
            // Programs sign the radius by crest or sag; the grades either side fix which it is.
            p.curve = { kind: 'circ', r: frame.length(Math.abs(r)) };
        }
        pvis.push(p);
    }
    if (pvis.length < 2) return [];
    const grade = (a: Pvi, b: Pvi) => (b.z - a.z) / (b.s - a.s);
    const out: VerticalSegment[] = [];
    // `at` is where the profile read so far ends.
    let at = pvis[0].s;
    for (let i = 1; i < pvis.length; i++) {
        const prev = pvis[i - 1], p = pvis[i], next = pvis[i + 1];
        const g1 = grade(prev, p);
        // A curve at the last PVI has no second grade and is not read; the profile ends there.
        const c = next ? p.curve : undefined;
        const g2 = next ? grade(p, next) : g1;
        // How far before and after the PVI the curve runs, measured horizontally.
        let curveIn = 0, curveOut = 0;
        if (c?.kind === 'para') { curveIn = c.lin; curveOut = c.lout; }
        else if (c?.kind === 'circ') {
            // The tangent points lie a tangent length T = R·tan(Δθ/2) along each grade from the PVI.
            const t1 = libm.atan(g1), t2 = libm.atan(g2);
            const tangent = c.r * libm.tan(Math.abs(t2 - t1) / 2);
            curveIn = tangent * libm.cos(t1);
            curveOut = tangent * libm.cos(t2);
        }
        const tangentEnd = p.s - curveIn;
        if (tangentEnd > at) {
            out.push({ kind: 'CONSTANTGRADIENT', startDistAlong: at, horizontalLength: tangentEnd - at, startHeight: prev.z + g1 * (at - prev.s), startGradient: g1, endGradient: g1 });
        }
        if (!c) { at = Math.max(at, p.s); continue; }
        const startHeight = p.z - g1 * curveIn;
        if (c.kind === 'para' && curveIn === curveOut) {
            out.push({ kind: 'PARABOLICARC', startDistAlong: tangentEnd, horizontalLength: curveIn + curveOut, startHeight, startGradient: g1, endGradient: g2 });
        } else if (c.kind === 'para') {
            // An unsymmetrical curve: two parabolic arcs meeting under the PVI, on the tangent joining the
            // midpoints of the two grades' runs, whose grade is (g1·Lin + g2·Lout)/(Lin + Lout).
            const gm = (g1 * curveIn + g2 * curveOut) / (curveIn + curveOut);
            out.push({ kind: 'PARABOLICARC', startDistAlong: tangentEnd, horizontalLength: curveIn, startHeight, startGradient: g1, endGradient: gm });
            out.push({ kind: 'PARABOLICARC', startDistAlong: p.s, horizontalLength: curveOut, startHeight: startHeight + ((g1 + gm) / 2) * curveIn, startGradient: gm, endGradient: g2 });
        } else {
            out.push({ kind: 'CIRCULARARC', startDistAlong: tangentEnd, horizontalLength: curveIn + curveOut, startHeight, startGradient: g1, endGradient: g2, radiusOfCurvature: c.r });
        }
        at = p.s + curveOut;
    }
    return out;
}

/**
 * A ground profile (ProfSurf) as constant grades between its points: each PntList2D a run of station and
 * elevation pairs, a gap between one list and the next.
 */
function groundOf(prof: XmlElement, frame: LandXmlFrame, distanceAt: (station: number) => number): VerticalSegment[] | AlignmentProblem {
    const out: VerticalSegment[] = [];
    for (const [i, list] of prof.children.entries()) {
        if (list.name !== 'PntList2D') {
            if (list.name === 'Feature') continue;
            return { why: 'element-not-read', element: list.name, index: i };
        }
        const pairs = readTuples(list.text, 2);
        if (!pairs) return { why: 'bad-number', element: list.name, index: i };
        const pts = pairs.map(([st, z]) => ({ s: distanceAt(frame.length(decimalToNumber(st))), z: frame.height(z) }));
        for (let k = 1; k < pts.length; k++) {
            const a = pts[k - 1], b = pts[k];
            // A point written twice over adds nothing; a step in height at one station is refused below.
            if (b.s === a.s && b.z === a.z) continue;
            if (!(b.s > a.s)) return { why: 'bad-number', element: list.name, index: i, detail: 'station' };
            const g = (b.z - a.z) / (b.s - a.s);
            out.push({ kind: 'CONSTANTGRADIENT', startDistAlong: a.s, horizontalLength: b.s - a.s, startHeight: a.z, startGradient: g, endGradient: g });
        }
    }
    return out;
}

/**
 * A CrossSect's lines placed in the file frame: ground lines (CrossSectSurf, offset and elevation pairs) and
 * design lines (DesignCrossSectSurf, CrossSectPnt each). Undefined when it cannot be placed exactly: a skewed
 * section, points given as slope and distance, or a station off the alignment.
 */
function sectionOf(el: XmlElement, a: Alignment, frame: LandXmlFrame, distanceAt: (station: number) => number): SectionRead | undefined {
    const sta = num(el.attrs.sta);
    if (sta === undefined || (num(el.attrs.angleSkew) ?? 0) !== 0) return undefined;
    const d = distanceAt(frame.length(sta));
    if (!(d >= 0 && d <= a.length)) return undefined;
    const { point, headingDegrees } = a.at(d);
    const h = (headingDegrees * Math.PI) / 180;
    // To the right of the direction of travel.
    const right = [libm.sin(h), -libm.cos(h)];
    const place = (offset: Decimal, elev: Decimal): [number, number, number] => {
        const o = frame.length(offset);
        return [point[0] + o * right[0], point[1] + o * right[1], frame.height(elev)];
    };
    const lines: [number, number, number][][] = [];
    for (const c of el.children) {
        if (c.name === 'CrossSectSurf') {
            for (const list of c.children.filter((x) => x.name === 'PntList2D')) {
                const pairs = readTuples(list.text, 2);
                if (!pairs) return undefined;
                lines.push(pairs.map(([o, z]) => place(o, z)));
            }
        } else if (c.name === 'DesignCrossSectSurf') {
            const pts: [number, number, number][] = [];
            for (const p of c.children.filter((x) => x.name === 'CrossSectPnt')) {
                if ((p.attrs.dataFormat ?? 'Offset Elevation') !== 'Offset Elevation') return undefined;
                const pair = readTuples(p.text, 2);
                if (!pair || pair.length !== 1) return undefined;
                pts.push(place(pair[0][0], pair[0][1]));
            }
            if (c.attrs.closedArea === 'true' && pts.length > 2) pts.push(pts[0]);
            lines.push(pts);
        }
    }
    return { name: el.attrs.name ?? '', station: frame.length(sta), lines: lines.filter((l) => l.length > 1) };
}

/** A Superelevation element as stated, or a problem when its full rate is not a number. */
function superelevationOf(el: XmlElement, frame: LandXmlFrame, index: number): SuperelevationRead | AlignmentProblem {
    const child = (name: string) => el.children.find((c) => c.name === name)?.text.trim();
    const rate = num(child('FullSuperelev'));
    if (rate === undefined) return { why: 'bad-number', element: 'Superelevation', index, detail: 'FullSuperelev' };
    const stations: Partial<Record<SuperelevationStation, number>> = {};
    for (const [key, source] of Object.entries(SUPERELEVATION_STATIONS) as [SuperelevationStation, string][]) {
        const v = num(key === 'start' || key === 'end' ? el.attrs[source] : child(source));
        if (v !== undefined) stations[key] = frame.length(v);
    }
    // LandXML states the rate in percent.
    return { rate: rate / 100, adverse: child('AdverseSE') === 'adverse', stations };
}

/**
 * The distance along `a` at `station`: the first distance that carries it; past either end, the distance
 * the stationing at that end reaches it at (a profile often runs on a little past its alignment's ends).
 */
function distanceAtStation(a: Alignment, station: number): number {
    const ds = a.distancesAt(station);
    if (ds.length) return ds[0];
    const startOff = station - a.stationAt(0);
    if (startOff < 0) return startOff;
    return a.length + (station - a.stationAt(a.length));
}

/**
 * Read one `Alignment` element in `frame`.
 * @internal
 */
export function readAlignment(el: XmlElement, frame: LandXmlFrame, precision: number): AlignmentRead {
    const name = el.attrs.name ?? '';
    const notRead = new Map<string, number>();
    const base = { name, segments: 0, worstMiss: 0, stationsOff: 0, worstStationOff: 0, profiles: [], sections: [], superelevation: [], notRead };
    const geom = el.children.find((c) => c.name === 'CoordGeom');
    if (!geom) return { ...base, problem: { why: 'no-segments' } };
    const segs: HorizontalSegment[] = [];
    const stated: (number | undefined)[] = [];
    let worstMiss = 0;
    for (const [i, c] of geom.children.entries()) {
        if (c.name === 'Feature') continue;
        const h = horizontalOf(c, frame, i);
        if ('why' in h) return { ...base, problem: h };
        segs.push(h.seg);
        stated.push(h.staStart);
        worstMiss = Math.max(worstMiss, h.miss);
    }
    if (!segs.length) return { ...base, problem: { why: 'no-segments' } };
    if (worstMiss > precision) return { ...base, segments: segs.length, worstMiss, problem: { why: 'misses-end', miss: worstMiss } };
    const staStart = num(el.attrs.staStart);
    const stationEquations: StationEquation[] = [];
    for (const eq of el.children.filter((c) => c.name === 'StaEquation')) {
        const internal = num(eq.attrs.staInternal), ahead = num(eq.attrs.staAhead), back = num(eq.attrs.staBack);
        if (internal === undefined || ahead === undefined) return { ...base, problem: { why: 'bad-number', element: 'StaEquation', detail: 'staInternal, staAhead' } };
        stationEquations.push({
            distanceAlong: frame.length(internal - (staStart ?? 0)),
            station: frame.length(ahead),
            ...(back !== undefined ? { incomingStation: frame.length(back) } : {}),
        });
    }
    let horizontal: Alignment;
    const design = { horizontal: segs, startStation: frame.length(staStart ?? 0), ...(stationEquations.length ? { stationEquations } : {}) };
    try {
        horizontal = alignmentFromDesign(design);
    } catch (e) {
        return { ...base, segments: segs.length, worstMiss, problem: { why: 'civil', detail: e instanceof Error ? e.message : String(e) } };
    }
    // Each segment's stated station against the one its place along gives.
    let stationsOff = 0, worstStationOff = 0, along = 0;
    for (const [i, s] of segs.entries()) {
        const st = stated[i];
        if (st !== undefined) {
            const off = Math.abs(horizontal.stationAt(Math.min(along, horizontal.length)) - frame.length(st));
            if (off > precision) { stationsOff++; worstStationOff = Math.max(worstStationOff, off); }
        }
        along += s.length;
    }
    // The design profile: the first ProfAlign. Every other profile is read beside it, on the same plan.
    let vertical: VerticalSegment[] | undefined;
    const others: { el: XmlElement; ground: boolean }[] = [];
    for (const profile of el.children.filter((c) => c.name === 'Profile')) {
        for (const p of profile.children) {
            if (p.name === 'ProfAlign' && vertical === undefined) {
                const v = profileOf(p, frame, (station) => distanceAtStation(horizontal, station));
                if ('why' in v) return { ...base, segments: segs.length, worstMiss, problem: { ...v, element: `${v.element ?? 'ProfAlign'}` } };
                vertical = v;
            } else if (p.name === 'ProfAlign' || p.name === 'ProfSurf') others.push({ el: p, ground: p.name === 'ProfSurf' });
        }
    }
    const profiles: ProfileRead[] = others.map(({ el: p, ground }) => {
        const pname = p.attrs.name ?? '';
        const v = (ground ? groundOf : profileOf)(p, frame, (station) => distanceAtStation(horizontal, station));
        if ('why' in v) return { name: pname, ground, problem: v };
        if (!v.length) return { name: pname, ground, problem: { why: 'no-segments' } };
        try {
            return { name: pname, ground, alignment: alignmentFromDesign({ ...design, vertical: v }) };
        } catch (e) {
            return { name: pname, ground, problem: { why: 'civil', detail: e instanceof Error ? e.message : String(e) } };
        }
    });
    const superelevation: SuperelevationRead[] = [];
    for (const [i, c] of el.children.entries()) {
        if (c.name !== 'Superelevation') continue;
        const se = superelevationOf(c, frame, i);
        // One without a full rate is left out and counted; it does not cost the alignment.
        if ('why' in se) notRead.set(c.name, (notRead.get(c.name) ?? 0) + 1);
        else superelevation.push(se);
    }
    const sections: SectionRead[] = [];
    for (const group of el.children.filter((c) => c.name === 'CrossSects')) {
        for (const c of group.children.filter((x) => x.name === 'CrossSect')) {
            // One that cannot be placed exactly is left out and counted; it does not cost the alignment.
            const section = sectionOf(c, horizontal, frame, (station) => distanceAtStation(horizontal, station));
            if (section) sections.push(section);
            else notRead.set(c.name, (notRead.get(c.name) ?? 0) + 1);
        }
    }
    for (const c of el.children) {
        if (!['CoordGeom', 'StaEquation', 'Profile', 'Superelevation', 'CrossSects', 'Feature'].includes(c.name)) notRead.set(c.name, (notRead.get(c.name) ?? 0) + 1);
    }
    let alignment = horizontal;
    if (vertical?.length) {
        try {
            alignment = alignmentFromDesign({ ...design, vertical });
        } catch (e) {
            return { ...base, segments: segs.length, worstMiss, problem: { why: 'civil', detail: e instanceof Error ? e.message : String(e) } };
        }
    }
    return { name, alignment, segments: segs.length, worstMiss, stationsOff, worstStationOff, profiles, sections, superelevation, notRead };
}

/**
 * @internal
 */
export type { Decimal };
