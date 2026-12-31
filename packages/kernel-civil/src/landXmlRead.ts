// A LandXML file read into what the kernel builds from it: each TIN
// surface as triangles in its own frame (an import definition, built by
// the kernel's checked import), each alignment as kernel-civil's design
// parameters, and the named points. No body is built here.

import type { ImportDefinition, ImportFace, Vec3 } from '@commonplace-technologies/kernel/step-support';
import { hypot3, LANDXML_ALIGNMENT_MISS_FLOOR, LANDXML_LENGTH_FLOOR } from '@commonplace-technologies/kernel/step-support';
import { readAlignment, type AlignmentRead } from './landXmlAlignment';
import type { Decimal } from './landXmlDecimal';
import { parseDecimal, writtenDecimals } from './landXmlDecimal';
import { readPipeNetworks, type PipeNetworkRead } from './landXmlPipes';
import { defaultOrigin, LandXmlFrame, readPoint, readTuples, readUnits, type UnitsProblem } from './landXmlFrame';
import { planPieces, type PlanPiece, type PlanProblem } from './landXmlPlan';
import { decodeXml, parseXml, XmlError, type XmlElement } from './landXmlParse';
import { pushAll } from '@commonplace-technologies/kernel/step-support';

/**
 * A surface read: its definition in its own frame (meters) and where that frame stands in the file's.
 * @internal
 */
export interface SurfaceRead {
    readonly name: string;
    readonly definition?: ImportDefinition;
    /** The surface's own origin in the file's frame, meters: the translation of its matrix. */
    readonly at: Vec3;
    readonly triangles: number;
    readonly hidden: number;
    readonly missing: number;
    readonly breaklineEdges: number;
    readonly breaklineSegmentsOff: number;
    /** Grid cells whose four corners do not lie in one plane, each split into two triangles. */
    readonly split: number;
    /** Its boundaries (SourceData Boundaries), each a closed run of points in the file frame. */
    readonly boundaries: readonly { readonly name: string; readonly kind: string; readonly points: readonly Vec3[] }[];
    /** Its data points (SourceData DataPoints), in the file frame. */
    readonly dataPoints: readonly Vec3[];
    /** Why no definition: no faces. */
    readonly notBuilt?: 'no-faces';
}

/**
 * A named point read (a CgPoint), in meters in the file's frame.
 * @internal
 */
export interface PointRead {
    readonly name: string;
    readonly code?: string;
    readonly description?: string;
    readonly position: readonly [number, number, number] | readonly [number, number];
}

/**
 * A plan feature or parcel read: its pieces in the file frame, or why not.
 * @internal
 */
export interface PlanRead {
    readonly name: string;
    readonly pieces?: readonly PlanPiece[];
    readonly problem?: PlanProblem;
}

/**
 * Everything a LandXML file holds that the reader reads, or why it reads nothing.
 * @internal
 */
export type LandXmlRead =
    | {
          readonly ok: true;
          readonly unit: string;
          readonly crs: string | null;
          readonly origin: readonly [number, number, number];
          readonly surfaces: readonly SurfaceRead[];
          readonly alignments: readonly AlignmentRead[];
          readonly points: readonly PointRead[];
          /** Plan features (PlanFeature) and parcels (Parcel), each its plan geometry or why not. */
          readonly features: readonly PlanRead[];
          readonly parcels: readonly PlanRead[];
          /** Pipe networks (PipeNetwork): each structure and pipe as a solid to build, or why not. */
          readonly pipeNetworks: readonly PipeNetworkRead[];
          /** The finest step the file writes coordinates in, in meters (half its last digit). */
          readonly precision: number;
          /** Elements present and not read, by name. */
          readonly notRead: ReadonlyMap<string, number>;
      }
    | { readonly ok: false; readonly problem: LandXmlProblem };

/**
 * Why a file is not read, with the words' parameters.
 * @internal
 */
export type LandXmlProblem =
    | { readonly why: 'not-xml'; readonly line: number }
    | { readonly why: 'not-landxml'; readonly root: string }
    | UnitsProblem
    | { readonly why: 'geographic'; readonly crs: string };

/** EPSG codes of geographic systems (degrees), refused: the kernel does no map projection. */
const GEOGRAPHIC_EPSG = new Set(['4326', '4979', '4258', '4269', '4283', '4617', '4937', '4167', '6318', '7844', '4152', '4189']);

/** Elements of a LandXML file this reader reads; every other top-level element is counted as not read. */
const READ_TOP = new Set(['Units', 'CoordinateSystem', 'Surfaces', 'Alignments', 'CgPoints', 'PlanFeatures', 'Parcels', 'PipeNetworks', 'Project', 'Application', 'FeatureDictionary']);

/** The root's own elements with their prefix taken off, when the file writes LandXML's namespace with one. */
function unprefixed(root: XmlElement): XmlElement {
    const k = root.name.indexOf(':');
    if (k < 0) return root;
    const prefix = root.name.slice(0, k + 1);
    const strip = (el: XmlElement): XmlElement => ({ ...el, name: el.name.startsWith(prefix) ? el.name.slice(prefix.length) : el.name, children: el.children.map(strip) });
    return strip(root);
}

/** Every element below `el` named `name`, in document order. */
function all(el: XmlElement, name: string, out: XmlElement[] = []): XmlElement[] {
    for (const c of el.children) {
        if (c.name === name) out.push(c);
        all(c, name, out);
    }
    return out;
}

/** The coordinate system as the file states it: an EPSG code, else its WKT, else its name. */
function crsOf(cs: XmlElement | undefined): string | null {
    if (!cs) return null;
    const { epsgCode, ogcWktCode, name } = cs.attrs;
    if (epsgCode?.trim()) return `EPSG:${epsgCode.trim()}`;
    if (ogcWktCode?.trim()) return ogcWktCode.trim();
    return name?.trim() || null;
}

const add = (m: Map<string, number>, k: string, n = 1) => m.set(k, (m.get(k) ?? 0) + n);

/**
 * Read a LandXML file. `origin`, in the file's units, overrides the one the reader chooses.
 * @internal
 */
export function readLandXmlFile(bytes: Uint8Array | string, options: { origin?: readonly [number, number, number] } = {}): LandXmlRead {
    let root: XmlElement;
    try {
        root = unprefixed(parseXml(typeof bytes === 'string' ? bytes : decodeXml(bytes)));
    } catch (e) {
        if (e instanceof XmlError) return { ok: false, problem: { why: 'not-xml', line: e.line } };
        throw e;
    }
    if (root.name !== 'LandXML') return { ok: false, problem: { why: 'not-landxml', root: root.name } };
    const units = readUnits(root.children.find((c) => c.name === 'Units'));
    if ('why' in units) return { ok: false, problem: units };
    const crs = crsOf(root.children.find((c) => c.name === 'CoordinateSystem'));
    const epsg = /^EPSG:(\d+)$/.exec(crs ?? '')?.[1];
    if (epsg && GEOGRAPHIC_EPSG.has(epsg)) return { ok: false, problem: { why: 'geographic', crs: crs! } };

    const notRead = new Map<string, number>();
    for (const c of root.children) if (!READ_TOP.has(c.name) && c.name.indexOf(':') < 0) add(notRead, c.name);

    // Every coordinate, first as written: the origin comes from them all, and the precision from how they are written.
    const surfaceEls = root.children.filter((c) => c.name === 'Surfaces').flatMap((s) => s.children.filter((c) => c.name === 'Surface'));
    const alignmentEls = root.children.filter((c) => c.name === 'Alignments').flatMap((s) => s.children.filter((c) => c.name === 'Alignment'));
    const pointEls = root.children.filter((c) => c.name === 'CgPoints').flatMap((s) => all(s, 'CgPoint'));
    const featureEls = root.children.filter((c) => c.name === 'PlanFeatures').flatMap((s) => all(s, 'PlanFeature'));
    const parcelEls = root.children.filter((c) => c.name === 'Parcels').flatMap((s) => all(s, 'Parcel'));
    const networkEls = root.children.filter((c) => c.name === 'PipeNetworks').flatMap((s) => s.children.filter((c) => c.name === 'PipeNetwork'));
    const geomOf = (el: XmlElement) => el.children.find((c) => c.name === 'CoordGeom');
    const written: Decimal[][] = [];
    let decimals = 0;
    const note = (text: string) => {
        const first = text.trim().split(/\s+/, 1)[0];
        if (first) decimals = Math.max(decimals, writtenDecimals(first));
    };
    const pnts = new Map<XmlElement, Map<string, Decimal[]>>();
    for (const s of surfaceEls) {
        const def = s.children.find((c) => c.name === 'Definition');
        const byId = new Map<string, Decimal[]>();
        for (const p of def?.children.find((c) => c.name === 'Pnts')?.children ?? []) {
            if (p.name !== 'P') continue;
            const t = readPoint(p.text);
            if (!t) continue;
            byId.set(p.attrs.id ?? '', t);
            written.push(t);
            note(p.text);
        }
        pnts.set(s, byId);
    }
    for (const a of alignmentEls) {
        for (const c of a.children.find((x) => x.name === 'CoordGeom')?.children ?? []) {
            for (const q of c.children) {
                const t = readPoint(q.text);
                if (t) { written.push(t); note(q.text); }
            }
        }
    }
    for (const p of pointEls) {
        const t = readPoint(p.text);
        if (t) { written.push(t); note(p.text); }
    }
    for (const el of [...featureEls, ...parcelEls]) {
        for (const c of geomOf(el)?.children ?? []) {
            for (const q of c.children) {
                const t = q.name === 'PntList2D' || q.name === 'PntList3D' ? readTuples(q.text, q.name === 'PntList3D' ? 3 : 2) : readPoint(q.text) && [readPoint(q.text)!];
                if (t) for (const x of t) written.push(x);
            }
        }
    }
    for (const n of networkEls) {
        for (const st of n.children.find((c) => c.name === 'Structs')?.children ?? []) {
            const c = st.children.find((x) => x.name === 'Center');
            const t = c && readPoint(c.text);
            if (!t) continue;
            // A structure's center is often written in plan alone: its sump gives the height.
            const sump = st.attrs.elevSump !== undefined ? parseDecimal(st.attrs.elevSump) : undefined;
            written.push(t.length < 3 && sump ? [...t, sump] : t);
            note(c.text);
        }
    }
    const origin = options.origin ?? defaultOrigin(written);
    const frame = new LandXmlFrame(units, origin);
    // Half the last digit the file writes, in meters; never finer than a micrometer.
    const precision = Math.max(0.5 * 10 ** -decimals * units.meters, LANDXML_LENGTH_FLOOR);

    const surfaces = surfaceEls.map((s, i) => readSurface(s, i, frame, pnts.get(s)!, notRead, precision));
    // An alignment's segments may miss their stated ends by the rounding of the points that fix them, which a
    // short spiral's tangent through its PI magnifies: allowed ten times the file's precision, and a millimeter.
    const alignments = alignmentEls.map((a) => readAlignment(a, frame, Math.max(10 * precision, LANDXML_ALIGNMENT_MISS_FLOOR)));
    const points: PointRead[] = [];
    for (const p of pointEls) {
        const t = readPoint(p.text);
        if (!t) { add(notRead, 'CgPoint without coordinates'); continue; }
        const [x, y, z] = frame.point(t);
        points.push({
            name: p.attrs.name ?? '',
            ...(p.attrs.code !== undefined ? { code: p.attrs.code } : {}),
            ...(p.attrs.desc !== undefined ? { description: p.attrs.desc } : {}),
            position: t.length > 2 ? [x, y, z] : [x, y],
        });
    }
    const plan = (el: XmlElement): PlanRead => {
        const name = el.attrs.name ?? '';
        const geom = geomOf(el);
        if (!geom) return { name, problem: { why: 'missing-point', element: el.name, index: 0 } };
        const pieces = planPieces(geom, frame, precision);
        return 'why' in pieces ? { name, problem: pieces } : { name, pieces };
    };
    const features = featureEls.map(plan), parcels = parcelEls.map(plan);
    const pipeNetworks = readPipeNetworks(networkEls, frame, root.children.find((c) => c.name === 'Units'));
    return { ok: true, unit: units.linear, crs, origin, surfaces, alignments, points, features, parcels, pipeNetworks, precision, notRead };
}

/**
 * A surface's boundaries and data points; every other SourceData element counted as not read. Breaklines
 * are read with the faces they mark.
 */
function sourceData(s: XmlElement, frame: LandXmlFrame, notRead: Map<string, number>): Pick<SurfaceRead, 'boundaries' | 'dataPoints'> {
    const boundaries: { name: string; kind: string; points: Vec3[] }[] = [];
    const dataPoints: Vec3[] = [];
    const listOf = (el: XmlElement) => {
        const list = el.children.find((x) => x.name === 'PntList3D' || x.name === 'PntList2D');
        return list && readTuples(list.text, list.name === 'PntList3D' ? 3 : 2);
    };
    for (const c of s.children.find((x) => x.name === 'SourceData')?.children ?? []) {
        if (c.name === 'Breaklines') continue;
        if (c.name === 'Boundaries') {
            for (const b of c.children.filter((x) => x.name === 'Boundary')) {
                const t = listOf(b);
                if (t && t.length > 1) boundaries.push({ name: b.attrs.name ?? '', kind: b.attrs.bndType ?? '', points: t.map((x) => frame.point(x)) });
                else add(notRead, b.name);
            }
        } else if (c.name === 'DataPoints') {
            for (const list of c.children.filter((x) => x.name === 'PntList3D')) {
                const t = readTuples(list.text, 3);
                if (t) pushAll(dataPoints, t.map((x) => frame.point(x)));
                else add(notRead, c.name);
            }
        } else add(notRead, c.name);
    }
    return { boundaries, dataPoints };
}

const dist = (a: Vec3, b: Vec3) => hypot3(a[0] - b[0], a[1] - b[1], a[2] - b[2]);
/** How far `d` lies off the plane through `a`, `b` and `c`. */
function offPlane(a: Vec3, b: Vec3, c: Vec3, d: Vec3): number {
    const u = [b[0] - a[0], b[1] - a[1], b[2] - a[2]], v = [c[0] - a[0], c[1] - a[1], c[2] - a[2]];
    const n = [u[1] * v[2] - u[2] * v[1], u[2] * v[0] - u[0] * v[2], u[0] * v[1] - u[1] * v[0]];
    const len = hypot3(n[0], n[1], n[2]);
    return len > 0 ? Math.abs(n[0] * (d[0] - a[0]) + n[1] * (d[1] - a[1]) + n[2] * (d[2] - a[2])) / len : dist(a, d);
}

/** One Surface: its TIN as triangles about its own center, breaklines kept as edges. */
function readSurface(s: XmlElement, index: number, frame: LandXmlFrame, byId: Map<string, Decimal[]>, notRead: Map<string, number>, precision: number): SurfaceRead {
    const name = s.attrs.name ?? '';
    const def = s.children.find((c) => c.name === 'Definition');
    const base = { name, at: [0, 0, 0] as Vec3, triangles: 0, hidden: 0, missing: 0, breaklineEdges: 0, breaklineSegmentsOff: 0, split: 0, ...sourceData(s, frame, notRead) };
    for (const c of s.children) if (c.name !== 'Definition' && c.name !== 'SourceData' && c.name !== 'Feature') add(notRead, c.name);
    if (!def) return { ...base, notBuilt: 'no-faces' };
    // A Definition may hold its faces in several Faces elements.
    const faces = def.children.filter((c) => c.name === 'Faces').flatMap((c) => c.children);
    // Points in the file's frame, then about the surface's center.
    const placed = new Map<string, Vec3>();
    let lo: Vec3 = [Infinity, Infinity, Infinity], hi: Vec3 = [-Infinity, -Infinity, -Infinity];
    for (const [id, t] of byId) {
        const p = frame.point(t);
        placed.set(id, p);
        lo = [Math.min(lo[0], p[0]), Math.min(lo[1], p[1]), Math.min(lo[2], p[2])];
        hi = [Math.max(hi[0], p[0]), Math.max(hi[1], p[1]), Math.max(hi[2], p[2])];
    }
    const at: Vec3 = placed.size ? [(lo[0] + hi[0]) / 2, (lo[1] + hi[1]) / 2, (lo[2] + hi[2]) / 2] : [0, 0, 0];
    const local = (p: Vec3): Vec3 => [p[0] - at[0], p[1] - at[1], p[2] - at[2]];
    const tris: { ids: string[]; face: ImportFace }[] = [];
    let hidden = 0, missing = 0, split = 0;
    const push = (ids: string[], pts: Vec3[]) => {
        // Faced up: LandXML gives a face no side, and programs write them either way round.
        const ring = pts.map(local);
        let area = 0;
        for (let k = 0; k < ring.length; k++) { const a = ring[k], b = ring[(k + 1) % ring.length]; area += a[0] * b[1] - b[0] * a[1]; }
        tris.push(area < 0 ? { ids: [...ids].reverse(), face: { outer: ring.reverse() } } : { ids, face: { outer: ring } });
    };
    for (const f of faces) {
        if (f.name !== 'F') continue;
        if (f.attrs.i === '1') { hidden++; continue; }
        const ids = f.text.trim().split(/\s+/);
        const pts = ids.map((id) => placed.get(id));
        if (ids.length < 3 || ids.length > 4 || pts.some((p) => !p)) { missing++; continue; }
        const [a, b, c, d] = pts as Vec3[];
        // A grid cell: one face when its corners lie in one plane, else two triangles split along its shorter diagonal.
        if (d && offPlane(a, b, c, d) > precision) {
            split++;
            if (dist(a, c) <= dist(b, d)) { push([ids[0], ids[1], ids[2]], [a, b, c]); push([ids[0], ids[2], ids[3]], [a, c, d]); }
            else { push([ids[0], ids[1], ids[3]], [a, b, d]); push([ids[1], ids[2], ids[3]], [b, c, d]); }
        } else push(ids, pts as Vec3[]);
    }
    if (!tris.length) return { ...base, at, hidden, missing, split, notBuilt: 'no-faces' };
    // Breaklines: each segment between two of the surface's points that is an edge of its triangles keeps the
    // triangles either side from merging there, as an IFC terrain's breaklines do.
    // By plan position: a TIN has one point over each place, and a breakline may be written without heights.
    const key = (p: Vec3) => `${p[0]},${p[1]}`;
    const idAt = new Map<string, string>();
    for (const [id, p] of placed) idAt.set(key(p), id);
    const edgeKey = (a: string, b: string) => (a < b ? `${a}|${b}` : `${b}|${a}`);
    const edges = new Map<string, number[]>();
    tris.forEach((t, k) => t.ids.forEach((a, j) => {
        const e = edgeKey(a, t.ids[(j + 1) % t.ids.length]);
        const list = edges.get(e);
        if (list) list.push(k); else edges.set(e, [k]);
    }));
    const onLine = new Set<number>();
    let breaklineEdges = 0, breaklineSegmentsOff = 0;
    const source = s.children.find((c) => c.name === 'SourceData');
    for (const c of source?.children ?? []) {
        if (c.name !== 'Breaklines') continue;
        for (const b of c.children.filter((x) => x.name === 'Breakline')) {
            const list = b.children.find((x) => x.name === 'PntList3D' || x.name === 'PntList2D');
            const tuples = list && readTuples(list.text, list.name === 'PntList3D' ? 3 : 2);
            if (!tuples) continue;
            const ids = tuples.map((t) => idAt.get(key(frame.point(t))));
            for (let k = 0; k + 1 < ids.length; k++) {
                const a = ids[k], z = ids[k + 1];
                const across = a !== undefined && z !== undefined ? edges.get(edgeKey(a, z)) : undefined;
                if (across) { breaklineEdges++; for (const t of across) onLine.add(t); }
                else breaklineSegmentsOff++;
            }
        }
    }
    let group = 0;
    const definition: ImportDefinition = {
        id: `surface-${index}`,
        name,
        faces: tris.map((t, k) => (onLine.has(k) ? { ...t.face, mergeGroup: ++group } : t.face)),
    };
    return { ...base, definition, at, triangles: tris.length, hidden, missing, breaklineEdges, breaklineSegmentsOff, split };
}
