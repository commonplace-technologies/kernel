/**
 * The trim curves of a Rhino Brep, read from its openNURBS archive
 * (owner ruling 2026-10-18, "Sew and trim", part 2).
 *
 * rhino3dm exposes a Brep's trims (`BrepTrim`: edge, direction, ends) but
 * not the trim's own curve in its face's (u, v): the 2D curve openNURBS
 * keeps for every trim (`ON_BrepTrim::m_c2i` into `ON_Brep::m_C2`). It
 * does write the whole Brep: `CommonObject.encode()` returns the object's
 * openNURBS archive (`ON_BinaryArchive`, written by the version of
 * openNURBS rhino3dm is built on, whatever version the file was). This
 * module reads that archive far enough to recover the 2D curves and the
 * trim, loop and face tables that index them (`ON_Brep::Write` in
 * `opennurbs_brep_io.cpp`), skipping everything else by its chunk length.
 *
 * Curves read: `ON_NurbsCurve`, `ON_LineCurve`, `ON_PolylineCurve`, and an
 * `ON_PolyCurve` of those. Any other class (an arc, a proxy) leaves its
 * slot `null`: a face with such a trim is not held exactly.
 *
 * The archive is untrusted input: every read is bounds-checked, and any
 * inconsistency returns `null` rather than throwing.
 * @internal
 */

/** A B-spline in homogeneous (w·u, w·v, w) coordinates; `knots` is the full vector (`P.length + p + 1`). */
interface HCurve2 { p: number; knots: number[]; P: [number, number, number][] }

/**
 * One piece of a 2D curve: a NURBS curve whose own domain `[knots[p],
 * knots[n]]` is mapped linearly onto `[t0, t1]` of the whole curve.
 * @internal
 */
export interface Curve2Segment { curve: HCurve2; t0: number; t1: number }

/**
 * A 2D curve of a Brep: its segments in order, the domain the union of theirs.
 * @internal
 */
export interface Curve2 { segments: Curve2Segment[] }

/**
 * A trim, as `ON_BrepTrim::Write` stores it.
 * @internal
 */
export interface OnTrim {
    /** Index into `curves`, or −1. */
    curve: number;
    /** The part of the curve the trim uses. */
    proxy: [number, number];
    /** The trim runs the curve from `proxy[1]` to `proxy[0]`. */
    proxyReversed: boolean;
    edge: number;
    vertices: [number, number];
    /** The trim runs against its edge's 3D direction. */
    reversed3d: boolean;
    /** `ON_BrepTrim::TYPE`: 1 boundary, 2 mated, 3 seam, 4 singular, 5 crvonsrf, 6 ptonsrf, 7 slit. */
    type: number;
    /** `ON_Surface::ISO`: 0 not iso; 1 x_iso, 2 y_iso, 3 W, 4 S, 5 E, 6 N. */
    iso: number;
    loop: number;
    tolerance: [number, number];
}

/**
 * What the archive says of a Brep's trims.
 * @internal
 */
export interface OnBrepTrimTable {
    curves: (Curve2 | null)[];
    trims: OnTrim[];
    loops: { trims: number[]; type: number; face: number }[];
    faces: { loops: number[]; surface: number; reversed: boolean }[];
}

// ── the archive's grammar (opennurbs_archive.h) ─────────────────────────

const TCODE_SHORT = 0x80000000;
const TCODE_ANONYMOUS_CHUNK = 0x40008000;
const TCODE_OPENNURBS_CLASS = 0x00027ffa;
const TCODE_OPENNURBS_CLASS_UUID = 0x0002fffb;
const TCODE_OPENNURBS_CLASS_DATA = 0x0002fffc;

const UUID_BREP = '60b5dbc5-e660-11d3-bfe4-0010830122f0';
const UUID_NURBS_CURVE = '4ed7d4dd-e947-11d3-bfe5-0010830122f0';
const UUID_LINE_CURVE = '4ed7d4db-e947-11d3-bfe5-0010830122f0';
const UUID_POLYLINE_CURVE = '4ed7d4e6-e947-11d3-bfe5-0010830122f0';
const UUID_POLY_CURVE = '4ed7d4e0-e947-11d3-bfe5-0010830122f0';

/** The trim table did not parse; the reader falls back to rhino3dm's own trims. */
class TrimTableCorruption extends Error {}

/** A bounds-checked little-endian reader over one byte range. */
class Reader {
    private readonly dv: DataView;
    private readonly bytes: Uint8Array;
    private readonly bigLength: boolean;
    pos: number;
    readonly end: number;
    constructor(bytes: Uint8Array, pos: number, end: number, bigLength: boolean) {
        this.bytes = bytes;
        this.pos = pos;
        this.end = end;
        this.bigLength = bigLength;
        this.dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    }
    private need(n: number): void { if (n < 0 || this.pos + n > this.end) throw new TrimTableCorruption('past the end'); }
    u8(): number { this.need(1); return this.bytes[this.pos++]; }
    u32(): number { this.need(4); const v = this.dv.getUint32(this.pos, true); this.pos += 4; return v; }
    i32(): number { this.need(4); const v = this.dv.getInt32(this.pos, true); this.pos += 4; return v; }
    f64(): number { this.need(8); const v = this.dv.getFloat64(this.pos, true); this.pos += 8; return v; }
    len(): number {
        if (!this.bigLength) return this.u32();
        this.need(8);
        const lo = this.dv.getUint32(this.pos, true), hi = this.dv.getInt32(this.pos + 4, true);
        this.pos += 8;
        if (hi !== 0) throw new TrimTableCorruption('a chunk over 4 GB');
        return lo;
    }
    skip(n: number): void { this.need(n); this.pos += n; }
    count(max: number): number { const n = this.i32(); if (n < 0 || n > max) throw new TrimTableCorruption('a count out of range'); return n; }
    ints(): number[] { const n = this.count((this.end - this.pos) / 4); return Array.from({ length: n }, () => this.i32()); }
    doubles(): number[] { const n = this.count((this.end - this.pos) / 8); return Array.from({ length: n }, () => this.f64()); }
    interval(): [number, number] { return [this.f64(), this.f64()]; }
    /** A chunk's header; returns a reader over its body (big chunks) and moves past it. */
    chunk(): { tcode: number; body: Reader | null; value: number } {
        const tcode = this.u32();
        if ((tcode & TCODE_SHORT) !== 0) {
            const value = this.bigLength ? (this.skip(8), 0) : this.i32();
            return { tcode, body: null, value };
        }
        const n = this.len();
        this.need(n);
        const body = new Reader(this.bytes, this.pos, this.pos + n, this.bigLength);
        this.pos += n;
        return { tcode, body, value: n };
    }
    uuid(): string {
        const d1 = this.u32(), d2 = this.dv.getUint16((this.need(2), this.pos), true); this.pos += 2;
        const d3 = this.dv.getUint16((this.need(2), this.pos), true); this.pos += 2;
        const d4: number[] = [];
        for (let i = 0; i < 8; i++) d4.push(this.u8());
        const h = (x: number, n: number) => x.toString(16).padStart(n, '0');
        return `${h(d1, 8)}-${h(d2, 4)}-${h(d3, 4)}-${d4.slice(0, 2).map((x) => h(x, 2)).join('')}-${d4.slice(2).map((x) => h(x, 2)).join('')}`;
    }
}

/** An object written by `ON_BinaryArchive::WriteObject`: its class id and a reader over its data. */
function readObject(r: Reader): { uuid: string; data: Reader } {
    const c = r.chunk();
    if (c.tcode !== TCODE_OPENNURBS_CLASS || !c.body) throw new TrimTableCorruption('not an object');
    const u = c.body.chunk();
    if (u.tcode !== TCODE_OPENNURBS_CLASS_UUID || !u.body) throw new TrimTableCorruption('no class id');
    const uuid = u.body.uuid();
    const d = c.body.chunk();
    if (d.tcode !== TCODE_OPENNURBS_CLASS_DATA || !d.body) throw new TrimTableCorruption('no class data');
    return { uuid, data: d.body };
}

/** The 3D points of an `ON_3dPointArray`, as (x, y). */
function points2(r: Reader): [number, number][] {
    const n = r.count((r.end - r.pos) / 24);
    return Array.from({ length: n }, () => { const x = r.f64(), y = r.f64(); r.f64(); return [x, y] as [number, number]; });
}

/** A degree-1 curve through `pts` at parameters `ts`. */
function polyline(pts: [number, number][], ts: number[]): Curve2 | null {
    if (pts.length < 2 || ts.length !== pts.length) return null;
    for (let i = 1; i < ts.length; i++) if (!(ts[i] > ts[i - 1])) return null;
    return { segments: [{ curve: { p: 1, knots: [ts[0], ...ts, ts[ts.length - 1]], P: pts.map(([x, y]) => [x, y, 1]) }, t0: ts[0], t1: ts[ts.length - 1] }] };
}

/** One curve object, or `null` when it is a class this reader does not read. */
function readCurve(uuid: string, r: Reader, depth: number): Curve2 | null {
    if (uuid === UUID_NURBS_CURVE) {
        const version = r.u8();
        if (version >> 4 !== 1) return null;
        const dim = r.i32(), isRat = r.i32(), order = r.i32(), cvCount = r.i32();
        r.i32(); r.i32();
        r.skip(48); // the bounding box
        const knots = r.doubles();
        const n = r.count(cvCount);
        if (dim < 2 || order < 2 || cvCount < order || n !== cvCount || knots.length !== order + cvCount - 2) return null;
        const size = dim + (isRat ? 1 : 0);
        const P: [number, number, number][] = [];
        for (let i = 0; i < n; i++) {
            const cv = Array.from({ length: size }, () => r.f64());
            // A rational CV is stored weighted: (w·x, w·y, …, w).
            const w = isRat ? cv[dim] : 1;
            if (!(w > 0) || !cv.every(Number.isFinite)) return null;
            P.push([cv[0], cv[1], w]);
        }
        const p = order - 1;
        // openNURBS leaves out the two end knots.
        const full = [knots[0], ...knots, knots[knots.length - 1]];
        for (let i = 1; i < full.length; i++) if (!(full[i] >= full[i - 1])) return null;
        if (!(full[n] > full[p])) return null;
        return { segments: [{ curve: { p, knots: full, P }, t0: full[p], t1: full[n] }] };
    }
    if (uuid === UUID_LINE_CURVE) {
        if (r.u8() >> 4 !== 1) return null;
        const a: [number, number] = [r.f64(), r.f64()]; r.f64();
        const b: [number, number] = [r.f64(), r.f64()]; r.f64();
        const [t0, t1] = r.interval();
        return polyline([a, b], [t0, t1]);
    }
    if (uuid === UUID_POLYLINE_CURVE) {
        if (r.u8() >> 4 !== 1) return null;
        const pts = points2(r);
        return polyline(pts, r.doubles());
    }
    if (uuid === UUID_POLY_CURVE) {
        if (r.u8() >> 4 !== 1 || depth > 4) return null;
        const count = r.count(1 << 16);
        r.i32(); r.i32();
        r.skip(48);
        const t = r.doubles();
        if (t.length !== count + 1) return null;
        const segments: Curve2Segment[] = [];
        for (let i = 0; i < count; i++) {
            const o = readObject(r);
            const c = readCurve(o.uuid, o.data, depth + 1);
            if (!c || !(t[i + 1] > t[i])) return null;
            // Each segment's own domain is mapped onto [t[i], t[i + 1]].
            const lo = c.segments[0].t0, hi = c.segments[c.segments.length - 1].t1;
            for (const s of c.segments) {
                segments.push({ curve: s.curve, t0: t[i] + ((s.t0 - lo) / (hi - lo)) * (t[i + 1] - t[i]), t1: t[i] + ((s.t1 - lo) / (hi - lo)) * (t[i + 1] - t[i]) });
            }
        }
        return segments.length ? { segments } : null;
    }
    return null;
}

/** An `ON_ObjectArray` of curves in its anonymous chunk. */
function readCurveArray(r: Reader): (Curve2 | null)[] {
    const c = r.chunk();
    if (c.tcode !== TCODE_ANONYMOUS_CHUNK || !c.body) throw new TrimTableCorruption('no curve array');
    const b = c.body;
    if (b.u8() >> 4 !== 1) throw new TrimTableCorruption('curve array version');
    const n = b.count(1 << 22);
    const out: (Curve2 | null)[] = [];
    for (let i = 0; i < n; i++) {
        if (b.i32() === 0) { out.push(null); continue; }
        const o = readObject(b);
        let curve: Curve2 | null = null;
        try { curve = readCurve(o.uuid, o.data, 0); } catch (e) { if (!(e instanceof TrimTableCorruption)) throw e; curve = null; }
        out.push(curve);
    }
    return out;
}

/** A table of version 1 in its anonymous chunk: the count, then each record. */
function readTable<T>(r: Reader, record: (b: Reader) => T): T[] {
    const c = r.chunk();
    if (c.tcode !== TCODE_ANONYMOUS_CHUNK || !c.body) throw new TrimTableCorruption('no table');
    const b = c.body;
    if (b.u8() >> 4 !== 1) throw new TrimTableCorruption('table version');
    const n = b.count(1 << 22);
    return Array.from({ length: n }, () => record(b));
}

/**
 * The trim table of a Brep from its archive (`encode().data`, base64
 * decoded) and the archive's 3dm version (`encode().archive3dm`), or
 * `null` when it does not read as one.
 * @internal
 */
export function readOnBrepTrimTable(bytes: Uint8Array, archive3dm: number): OnBrepTrimTable | null {
    try {
        const top = new Reader(bytes, 0, bytes.length, archive3dm >= 50);
        const brep = readObject(top);
        if (brep.uuid !== UUID_BREP) return null;
        const r = brep.data;
        if (r.u8() >> 4 !== 3) return null;
        const curves = readCurveArray(r);
        r.chunk(); // m_C3
        r.chunk(); // m_S
        r.chunk(); // m_V
        r.chunk(); // m_E
        const trims = readTable(r, (b): OnTrim => {
            b.i32();
            const curve = b.i32();
            const proxy = b.interval();
            const edge = b.i32();
            const vertices: [number, number] = [b.i32(), b.i32()];
            const reversed3d = b.i32() !== 0;
            const type = b.i32(), iso = b.i32(), loop = b.i32();
            const tolerance: [number, number] = [b.f64(), b.f64()];
            if (archive3dm < 3) { b.skip(48); return { curve, proxy, proxyReversed: false, edge, vertices, reversed3d, type, iso, loop, tolerance }; }
            b.interval(); // the trim's own domain
            const flags: number[] = [];
            for (let i = 0; i < 8; i++) flags.push(b.u8());
            b.skip(24);
            b.f64(); b.f64(); // legacy tolerances
            return { curve, proxy, proxyReversed: flags[0] === 1, edge, vertices, reversed3d, type, iso, loop, tolerance };
        });
        const loops = readTable(r, (b) => {
            b.i32();
            const ti = b.ints();
            const type = b.i32(), face = b.i32();
            return { trims: ti, type, face };
        });
        const faces = readTable(r, (b) => {
            b.i32();
            const li = b.ints();
            const surface = b.i32(), reversed = b.i32() !== 0;
            b.i32(); // material channel
            // Later versions append more to each face; nothing is read after the faces.
            return { loops: li, surface, reversed };
        });
        return { curves, trims, loops, faces };
    } catch (e) {
        if (e instanceof TrimTableCorruption) return null;
        throw e;
    }
}
