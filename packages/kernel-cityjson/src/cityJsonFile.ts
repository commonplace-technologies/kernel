/**
 * Reading a CityJSON file (versions 1.0 to 2.0, and CityJSON Text
 * Sequences: a CityJSON object on the first line, a `CityJSONFeature` on
 * each further one) into the import IR: one definition per surface
 * geometry of a city object (per solid of a MultiSolid or CompositeSolid),
 * each in meters about its own middle and placed by a matrix. The kernel
 * never works at map coordinates: a point is taken relative to the file's
 * origin (its `transform.translate`, or the one the caller gives) while its
 * coordinates are still integers and small differences, before they meet
 * the map's large numbers. See `cityJsonApi.ts` for the package surface.
 * @internal
 */

import type { ImportDefinition, ImportFace, ImportIR, LengthUnit, Said, Vec3 } from '@commonplace-technologies/kernel/step-support';
import { METERS_PER_UNIT, say, sentences } from '@commonplace-technologies/kernel/step-support';

/**
 * Why a file could not be read at all: its catalog sentence (`said`, whose
 * code is `unreadable` or `rejected`).
 * @internal
 */
export class CityJsonReadError extends Error {
    readonly said: Said;
    constructor(said: Said) {
        super(sentences(said));
        this.name = 'CityJsonReadError';
        this.said = said;
    }
}

/** Raise a sentence of the catalog as a {@link CityJsonReadError}. */
function fail(said: Said): never {
    throw new CityJsonReadError(said);
}

/**
 * A semantic surface's type (`RoofSurface`), or null where the file gives none.
 * @internal
 */
export type SurfaceType = string | null;

/**
 * One body of a city object as read: the definition it builds and where it stands.
 * @internal
 */
export interface ReadGeometry {
    /** The geometry's type as the file states it (`Solid`, `MultiSurface`, `GeometryInstance`). */
    readonly type: string;
    /** Its level of detail as the file states it (`2.2`), or null where it states none. */
    readonly lod: string | null;
    /** The definition that builds it (a template's own, for an instance). */
    readonly definition: string;
    /** Where it stands in the file's frame: column-major 4×4, translation in meters. */
    readonly matrix: number[];
}

/**
 * A city object as read.
 * @internal
 */
export interface ReadObject {
    readonly id: string;
    readonly type: string;
    readonly attributes: Readonly<Record<string, unknown>>;
    readonly parents: readonly string[];
    readonly children: readonly string[];
    readonly geometries: ReadGeometry[];
}

/**
 * The file read.
 * @internal
 */
export interface ReadCityJson {
    readonly version: string;
    readonly ir: ImportIR;
    readonly objects: ReadObject[];
    /** Each definition's semantic surface types, by its source face index, where the file gives semantics. */
    readonly surfaceTypes: ReadonlyMap<string, readonly SurfaceType[]>;
    /** The origin of the file's frame in map coordinates, in the file's unit. */
    readonly origin: [number, number, number];
    /** The reference system as the file states it, or null. */
    readonly crs: string | null;
    /** The file's length unit, and whether the caller gave it. */
    readonly unit: LengthUnit;
    readonly unitGiven: boolean;
    /** Geometries left out because they are at another level of detail. */
    readonly otherLod: number;
    /** The definitions the file states as solids. */
    readonly solids: ReadonlySet<string>;
}

/**
 * How to read.
 * @internal
 */
export interface CityJsonReadSpec {
    /** The level of detail to read; each object's highest when left out. */
    readonly lod?: string;
    /** The city object types to read (`Building`); every type when left out. */
    readonly types?: readonly string[];
    /** The city objects to read, by id; every one when left out. */
    readonly ids?: readonly string[];
    /** The origin of the frame the bodies are placed in, in map coordinates; the file's own when left out. */
    readonly origin?: readonly [number, number, number];
    /** The file's length unit; meters when left out. */
    readonly unit?: LengthUnit;
}

/**
 * EPSG codes of geographic systems (positions in degrees) that CityJSON
 * files name. Their coordinates are not lengths, and the kernel does no
 * geodesy, so such a file is refused.
 */
/** RFC 7464's record separator, which may begin each line of a text sequence. */
const RECORD_SEPARATOR = String.fromCharCode(0x1e);

const GEOGRAPHIC_EPSG = new Set([4326, 4258, 4269, 4283, 4617, 4937, 4979, 4936, 7843, 7844, 6318, 6319, 4167, 4959, 4490, 4612, 6668]);

/**
 * The EPSG code a reference system's URL, URN or name carries, or null.
 * @internal
 */
export function epsgCode(crs: string | null): number | null {
    if (!crs) return null;
    // The code is the number the name ends with (EPSG:7415, …/EPSG/0/7415, urn:ogc:def:crs:EPSG::7415), read without a regular expression.
    if (!crs.toUpperCase().includes('EPSG')) return null;
    const text = crs.trimEnd();
    let start = text.length;
    while (start > 0 && text.charCodeAt(start - 1) >= 48 && text.charCodeAt(start - 1) <= 57) start--;
    return start < text.length ? Number(text.slice(start)) : null;
}

type Json = Record<string, unknown>;
const isObj = (v: unknown): v is Json => typeof v === 'object' && v !== null && !Array.isArray(v);

/** The text as its CityJSON object and features (a text sequence's further lines). */
function parseText(text: string): { head: Json; features: Json[] } {
    const trimmed = text.replace(/^\uFEFF/, '').trim();
    let whole: unknown;
    try {
        whole = JSON.parse(trimmed);
    } catch {
        // A text sequence: one JSON object per line (RFC 7464's record separator allowed).
        const lines = trimmed.split(/\r?\n/).map((l) => (l.startsWith(RECORD_SEPARATOR) ? l.slice(1) : l).trim()).filter((l) => l.length);
        if (lines.length < 2) fail(say('unreadable#cityjson-not-json'));
        const docs = lines.map((l) => {
            try { return JSON.parse(l) as unknown; } catch { return fail(say('unreadable#cityjson-not-json')); }
        });
        if (!isObj(docs[0])) fail(say('unreadable#cityjson-not-cityjson'));
        docs.slice(1).forEach((d, k) => { if (!isObj(d) || d.type !== 'CityJSONFeature') fail(say('unreadable#cityjson-feature', { line: k + 2 })); });
        return { head: docs[0] as Json, features: docs.slice(1) as Json[] };
    }
    if (!isObj(whole)) fail(say('unreadable#cityjson-not-cityjson'));
    return { head: whole, features: [] };
}

/** A level of detail as text, as the file states it (1.0 wrote numbers). */
const lodText = (lod: unknown): string | null => (typeof lod === 'number' ? String(lod) : typeof lod === 'string' ? lod : null);
/** Its order: CityJSON's levels are 0 to 3 with one digit after the point. */
const lodKey = (lod: string | null): number => (lod === null ? -1 : Number.isFinite(Number(lod)) ? Number(lod) : -1);

/** One geometry's surfaces (each its rings of vertex numbers) and the semantic surface each names. */
function surfacesOf(id: string, boundaries: unknown, values: unknown, depth: number): { rings: number[][][]; sem: (number | null)[] } {
    const rings: number[][][] = [];
    const sem: (number | null)[] = [];
    const walk = (b: unknown, v: unknown, d: number) => {
        if (!Array.isArray(b)) fail(say('unreadable#cityjson-boundaries', { id }));
        if (d === 0) {
            b.forEach((s, k) => {
                if (!Array.isArray(s) || !s.every((r) => Array.isArray(r) && r.every((i) => Number.isInteger(i) && i >= 0))) fail(say('unreadable#cityjson-boundaries', { id }));
                rings.push(s as number[][]);
                const x = Array.isArray(v) ? v[k] : null;
                sem.push(typeof x === 'number' ? x : null);
            });
            return;
        }
        b.forEach((x, k) => walk(x, Array.isArray(v) ? v[k] : null, d - 1));
    };
    walk(boundaries, values, depth);
    return { rings, sem };
}

/** How deep a surface geometry's surfaces lie in its boundaries. */
const SURFACE_DEPTH: Readonly<Record<string, number>> = { MultiSurface: 0, CompositeSurface: 0, Solid: 1 };

/** A part of the file with its own vertex list: the CityJSON object, or one feature. */
interface Chunk { readonly vertices: unknown; readonly objects: Json }

/** The three numbers of `v`, or null. */
const triple = (v: unknown): [number, number, number] | null =>
    (Array.isArray(v) && v.length === 3 && v.every((x) => typeof x === 'number' && Number.isFinite(x)) ? [v[0], v[1], v[2]] : null);

/** A MultiSolid's or CompositeSolid's solids as one Solid's shells (a template's, placed whole). */
function asOneSolid(g: Json): Json {
    const values = isObj(g.semantics) && Array.isArray(g.semantics.values) ? g.semantics.values : null;
    return { ...g, type: 'Solid', boundaries: Array.isArray(g.boundaries) ? g.boundaries.flat(1) : g.boundaries, ...(values ? { semantics: { ...(g.semantics as Json), values: values.flat(1) } } : {}) };
}

/**
 * Read a CityJSON file's text into the import IR (see the module comment).
 * @internal
 */
export function readCityJsonFile(text: string, spec: CityJsonReadSpec = {}): ReadCityJson {
    const { head, features } = parseText(text);
    if (head.type !== 'CityJSON') fail(say('unreadable#cityjson-not-cityjson'));
    const version = typeof head.version === 'string' ? head.version : head.version === undefined ? '' : String(head.version);
    if (!/^(1\.[01]|2\.0)(\.\d+)?$/.test(version)) fail(say('unreadable#cityjson-version', { version: version || '(none)' }));
    const metadata = isObj(head.metadata) ? head.metadata : {};
    const crs = typeof metadata.referenceSystem === 'string' ? metadata.referenceSystem : null;
    const code = epsgCode(crs);
    if (code !== null && GEOGRAPHIC_EPSG.has(code)) fail(say('rejected#cityjson-degrees', { crs: crs ?? `EPSG:${code}` }));
    const unit: LengthUnit = spec.unit ?? 'm';
    const toMeters = METERS_PER_UNIT[unit];

    const transform = isObj(head.transform) ? head.transform : null;
    const scale = transform ? triple(transform.scale) : [1, 1, 1] as [number, number, number];
    const translate = transform ? triple(transform.translate) : [0, 0, 0] as [number, number, number];
    if (!scale || !translate) fail(say('unreadable#cityjson-transform'));
    if (features.length && !transform) fail(say('unreadable#cityjson-sequence-transform'));

    const chunks: Chunk[] = [];
    if (isObj(head.CityObjects) && Object.keys(head.CityObjects).length) chunks.push({ vertices: head.vertices, objects: head.CityObjects });
    features.forEach((f) => chunks.push({ vertices: f.vertices, objects: isObj(f.CityObjects) ? f.CityObjects : {} }));

    // The origin: the caller's, the file's translation, or (no transform)
    // the lower corner of the points' box, rounded down to a whole 100 units.
    let origin: [number, number, number];
    if (spec.origin) origin = [spec.origin[0], spec.origin[1], spec.origin[2]];
    else if (transform) origin = [translate[0], translate[1], translate[2]];
    else {
        const lo = [Infinity, Infinity, Infinity];
        for (const c of chunks) if (Array.isArray(c.vertices)) for (const v of c.vertices) {
            const p = triple(v);
            if (p) for (let a = 0; a < 3; a++) if (p[a] < lo[a]) lo[a] = p[a];
        }
        origin = lo.map((x) => (Number.isFinite(x) ? Math.floor(x / 100) * 100 : 0)) as [number, number, number];
    }
    // A point in the file's frame, in the file's unit: integers scaled, then
    // the difference of translation and origin added (both stated exactly).
    const shift = [translate[0] - origin[0], translate[1] - origin[1], translate[2] - origin[2]];

    const typesWanted = spec.types ? new Set(spec.types) : null;
    const idsWanted = spec.ids ? new Set(spec.ids) : null;
    const definitions: ImportDefinition[] = [];
    const surfaceTypes = new Map<string, SurfaceType[]>();
    const solids = new Set<string>();
    const objects: ReadObject[] = [];
    // What the file holds and is not read, counted by kind (the ledger names each).
    let unselected = 0, emptyTemplates = 0;
    const otherTypes = new Map<string, number>();
    let otherLod = 0;

    /**
     * One surface geometry's definition: its faces in meters about its box's
     * middle rounded to a whole unit (so the matrix places it exactly), or
     * about the file frame's origin (a template's, which its instance places).
     */
    const define = (id: string, name: string, g: Json, objectId: string, point: (i: number) => Vec3, about: 'middle' | 'origin'): { def: ImportDefinition; middle: Vec3 } | null => {
        const type = String(g.type);
        const semantics = isObj(g.semantics) ? g.semantics : null;
        const read = surfacesOf(objectId, g.boundaries, semantics?.values, SURFACE_DEPTH[type]);
        const lo = [Infinity, Infinity, Infinity], hi = [-Infinity, -Infinity, -Infinity];
        const at = new Map<number, Vec3>();
        for (const s of read.rings) for (const r of s) for (const i of r) {
            if (at.has(i)) continue;
            const p = point(i);
            at.set(i, p);
            for (let a = 0; a < 3; a++) { if (p[a] < lo[a]) lo[a] = p[a]; if (p[a] > hi[a]) hi[a] = p[a]; }
        }
        if (!at.size) return null;
        const middle: Vec3 = about === 'origin' ? [0, 0, 0] : [0, 1, 2].map((a) => Math.round((lo[a] + hi[a]) / 2)) as Vec3;
        const local = (i: number): Vec3 => { const p = at.get(i)!; return [(p[0] - middle[0]) * toMeters, (p[1] - middle[1]) * toMeters, (p[2] - middle[2]) * toMeters]; };
        const named = semantics && Array.isArray(semantics.surfaces) ? semantics.surfaces : [];
        const faces: ImportFace[] = [];
        const types: SurfaceType[] = [];
        read.rings.forEach((s, k) => {
            if (!s.length) return;
            const sem = read.sem[k];
            const holes = s.slice(1).filter((h) => h.length);
            faces.push({ outer: s[0].map(local), ...(holes.length ? { holes: holes.map((h) => h.map(local)) } : {}), ...(sem !== null ? { mergeGroup: sem } : {}) });
            const t = sem !== null && isObj(named[sem]) ? (named[sem] as Json).type : undefined;
            types.push(typeof t === 'string' ? t : null);
        });
        const def: ImportDefinition = { id, name, faces };
        if (semantics) surfaceTypes.set(id, types);
        return { def, middle };
    };

    const placedAt = (t: Vec3): number[] => [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, t[0] * toMeters, t[1] * toMeters, t[2] * toMeters, 1];

    // Templates: their own vertices, in the file's unit about the template's origin (no transform); each built once.
    const block = isObj(head['geometry-templates']) ? head['geometry-templates'] : null;
    const templateVerts: unknown[] = block && Array.isArray(block['vertices-templates']) ? block['vertices-templates'] : [];
    const templates: unknown[] = block && Array.isArray(block.templates) ? block.templates : [];
    const templateDefs = new Map<number, { id: string; lod: string | null } | null>();
    const template = (ti: number, objectId: string): { id: string; lod: string | null } | null | undefined => {
        if (templateDefs.has(ti)) return templateDefs.get(ti);
        const tg = templates[ti];
        if (!isObj(tg)) return undefined;
        const g = tg.type === 'MultiSolid' || tg.type === 'CompositeSolid' ? asOneSolid(tg) : tg;
        let made: { id: string; lod: string | null } | null = null;
        if (String(g.type) in SURFACE_DEPTH) {
            const built = define(`template-${ti}`, `template ${ti}`, g, objectId, (i) => triple(templateVerts[i]) ?? fail(say('unreadable#cityjson-instance', { id: objectId })), 'origin');
            if (built) { definitions.push(built.def); made = { id: built.def.id, lod: lodText(tg.lod) }; }
        }
        templateDefs.set(ti, made);
        return made;
    };

    for (const chunk of chunks) {
        const verts: unknown[] = Array.isArray(chunk.vertices) ? chunk.vertices : [];
        for (const [id, raw] of Object.entries(chunk.objects)) {
            if (!isObj(raw)) fail(say('unreadable#cityjson-object', { id }));
            const point = (i: number): Vec3 => {
                const v = triple(verts[i]) ?? fail(say('unreadable#cityjson-vertex', { id, index: i }));
                return transform ? [v[0] * scale[0] + shift[0], v[1] * scale[1] + shift[1], v[2] * scale[2] + shift[2]] : [v[0] - origin[0], v[1] - origin[1], v[2] - origin[2]];
            };
            const type = String(raw.type);
            if ((typesWanted && !typesWanted.has(type)) || (idsWanted && !idsWanted.has(id))) { unselected++; continue; }
            const geoms = Array.isArray(raw.geometry) ? raw.geometry.filter(isObj) : [];
            const lods = geoms.map((g) => {
                if (g.type !== 'GeometryInstance') return lodText(g.lod);
                const tg = typeof g.template === 'number' ? templates[g.template] : undefined;
                return isObj(tg) ? lodText(tg.lod) : null;
            });
            // The level of detail read: the one asked for, or the object's highest.
            const pick = spec.lod ?? lods.reduce<string | null>((best, l) => (lodKey(l) > lodKey(best) ? l : best), null);
            const read: ReadGeometry[] = [];
            geoms.forEach((g, k) => {
                const gtype = String(g.type);
                const same = spec.lod === undefined ? lodKey(lods[k]) === lodKey(pick) : lods[k] === pick;
                if (!same) { otherLod++; return; }
                if (gtype === 'GeometryInstance') {
                    const t = typeof g.template === 'number' ? template(g.template, id) : undefined;
                    const ref = Array.isArray(g.boundaries) && Number.isInteger(g.boundaries[0]) ? point(g.boundaries[0] as number) : null;
                    const tm: unknown = g.transformationMatrix;
                    const m = Array.isArray(tm) && tm.length === 16 && tm.every((x) => typeof x === 'number' && Number.isFinite(x)) ? tm as number[] : null;
                    if (t === undefined || !ref || !m) fail(say('unreadable#cityjson-instance', { id }));
                    if (!t) { emptyTemplates++; return; }
                    // CityJSON's matrix is row-major, its translation in the file's unit; the reference point adds to it.
                    const u = toMeters;
                    read.push({ type: gtype, lod: t.lod, definition: t.id,
                        matrix: [m[0], m[4], m[8], m[12], m[1], m[5], m[9], m[13], m[2], m[6], m[10], m[14], (m[3] + ref[0]) * u, (m[7] + ref[1]) * u, (m[11] + ref[2]) * u, m[15]] });
                    return;
                }
                if (gtype === 'MultiSolid' || gtype === 'CompositeSolid') {
                    // Each solid a body: solids that share a face touch, and stay apart.
                    const parts: unknown[] = Array.isArray(g.boundaries) ? g.boundaries : fail(say('unreadable#cityjson-boundaries', { id }));
                    const values = isObj(g.semantics) && Array.isArray(g.semantics.values) ? g.semantics.values : null;
                    parts.forEach((b, s) => {
                        const part: Json = { ...g, type: 'Solid', boundaries: b, ...(values ? { semantics: { ...(g.semantics as Json), values: values[s] } } : {}) };
                        const built = define(`${id}#${k}.${s}`, id, part, id, point, 'middle');
                        if (!built) return;
                        definitions.push(built.def);
                        solids.add(built.def.id);
                        read.push({ type: gtype, lod: lods[k], definition: built.def.id, matrix: placedAt(built.middle) });
                    });
                    return;
                }
                if (!(gtype in SURFACE_DEPTH)) { otherTypes.set(gtype, (otherTypes.get(gtype) ?? 0) + 1); return; }
                const built = define(`${id}#${k}`, id, g, id, point, 'middle');
                if (!built) return;
                definitions.push(built.def);
                if (gtype === 'Solid') solids.add(built.def.id);
                read.push({ type: gtype, lod: lods[k], definition: built.def.id, matrix: placedAt(built.middle) });
            });
            const strings = (v: unknown) => (Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string') : []);
            objects.push({ id, type, attributes: isObj(raw.attributes) ? raw.attributes : {}, parents: strings(raw.parents), children: strings(raw.children), geometries: read });
        }
    }
    const ir: ImportIR = {
        irVersion: 1,
        units: { unit: 'm', basis: crs ?? 'CityJSON' },
        format: `CityJSON ${version}`,
        definitions,
        instances: [],
        notLoaded: [
            ...(unselected ? [{ what: 'city objects not selected', count: unselected }] : []),
            ...(emptyTemplates ? [{ what: 'geometry instances of templates with no surfaces', count: emptyTemplates }] : []),
            ...[...otherTypes].map(([type, count]) => ({ what: `${type} geometries`, count })),
            ...(isObj(head.appearance) ? [{ what: 'appearances (materials and textures)', count: 1 }] : []),
        ],
    };
    return { version, ir, objects, surfaceTypes, origin, crs, unit, unitGiven: spec.unit !== undefined, otherLod, solids };
}
