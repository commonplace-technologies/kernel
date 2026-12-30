/**
 * The CityJSON package's surface: the names the package exports, declared
 * here under the names it gives them. It reads a CityJSON file (the JSON
 * encoding of the OGC CityGML data model; https://www.cityjson.org) into
 * kernel bodies: each city object's surfaces at one level of detail, placed
 * about a map point the file states. The host's own import does not load
 * this file.
 */
import type { AdapterLedgerEntry, BuiltDefinition, HalfEdgeMesh, ImportIR, LedgerEntry, LengthUnit, Model, PlacedModel, Refusal } from '@commonplace-technologies/kernel/step-support';
import {
    buildDefinitions, buildLedger, faceFillTriangles, hypot3, loadKernel, modelOf, ReadTicker, refusalFields, runOracle, say, sentences,
    type ReadProgress, type ReadSignal,
} from '@commonplace-technologies/kernel/step-support';
import { CityJsonReadError, readCityJsonFile, type ReadCityJson, type SurfaceType } from './cityJsonFile';
import { definitionTolerance, flatFaces, type FlatFaceCounts } from './cityJsonFaces';

/**
 * One body of a city object: its model in meters, about a point near its
 * middle, and where it stands (`matrix`, a column-major 4×4 whose
 * translation, in meters, is from the read's `origin`). `open` when it is a
 * sheet that does not close. `lod` is its level of detail as the file states
 * it (`2.2`). `surfaceTypes` names each face's semantic surface (`RoofSurface`,
 * `WallSurface`, `GroundSurface`) by face id, where the file gives one.
 * Instances of one geometry template share one model.
 *
 * @since 2027-Q1
 * @stability experimental
 * @experimental — stable-by target: 2027-Q3
 */
export interface CityJsonBody extends PlacedModel {
    /** The body's id: its city object's id, then the geometry's place in it. */
    readonly id: string;
    /** The body's model, in meters, about a point near its middle. */
    readonly model: Model;
    /** Where it stands: column-major 4×4, its translation in meters from the read's `origin`. */
    readonly matrix: readonly number[];
    /** True when the body is a sheet that does not close. */
    readonly open: boolean;
    /** Its level of detail as the file states it, or null where it states none. */
    readonly lod: string | null;
    /** Each face's semantic surface type, by face id, where the file gives semantics. */
    readonly surfaceTypes?: Readonly<Record<string, string>>;
}

/**
 * One city object of the file: its id, its type (`Building`,
 * `BuildingPart`, `TINRelief`), its attributes as the file states them,
 * the ids of its parents and children, and its bodies at the level of detail
 * read (none for an object with no surfaces there, such as a building whose
 * parts carry its geometry).
 *
 * @since 2027-Q1
 * @stability experimental
 * @experimental — stable-by target: 2027-Q3
 */
export interface CityJsonObject {
    /** The object's id in the file. */
    readonly id: string;
    /** Its type, as the file writes it. */
    readonly type: string;
    /** Its attributes, as the file states them. */
    readonly attributes: Readonly<Record<string, unknown>>;
    /** The ids of the objects it is part of. */
    readonly parents: readonly string[];
    /** The ids of its parts. */
    readonly children: readonly string[];
    /** Its bodies at the level of detail read. */
    readonly bodies: readonly CityJsonBody[];
}

/**
 * How `readCityJson` reads: the level of detail, which city objects, the
 * map point the bodies are placed about, and the file's length unit.
 *
 * @since 2027-Q1
 * @stability experimental
 * @experimental — stable-by target: 2027-Q3
 */
export interface CityJsonReadOptions {
    /** The level of detail to read (`'2.2'`). Default: each object's highest. */
    readonly lod?: string;
    /** Which city objects to read: by type (`'Building'`), by id. Each one given must hold. Default: every one. */
    readonly select?: {
        /** City object types, as the file writes them. */
        readonly types?: readonly string[];
        /** City object ids. */
        readonly ids?: readonly string[];
    };
    /**
     * The map point the bodies are placed about (easting, northing, height in
     * the file's unit). Give two files of one site the same origin to read
     * them into one frame. Default: the file's own (its transform's
     * translation, or the lower corner of its points rounded down to a whole
     * 100 units).
     */
    readonly origin?: readonly [number, number, number];
    /** The file's length unit, when its reference system is not in meters (New York's files are in feet). Default meters. */
    readonly unit?: LengthUnit;
    /** Stops the read: the promise rejects with the signal's reason. */
    readonly signal?: ReadSignal;
    /** Called as the read goes, and when it is done. */
    readonly onProgress?: (progress: ReadProgress) => void;
}

/**
 * What `readCityJson` read: the city objects with their bodies, the map
 * point the bodies stand about (`origin`, in the file's `unit`), the file's
 * reference system as it names it (`crs`, not interpreted), the CityJSON
 * version, and a ledger of what was kept, changed, assumed and left out. Or
 * why nothing was built (`error`).
 *
 * @since 2027-Q1
 * @stability experimental
 * @experimental — stable-by target: 2027-Q3
 */
export type CityJsonReadResult =
    | {
          /** The file was read. */
          readonly ok: true;
          /** The city objects read, each with its bodies. */
          readonly objects: readonly CityJsonObject[];
          /** The map point the bodies stand about: easting, northing, height in `unit`. */
          readonly origin: readonly [number, number, number];
          /** The reference system as the file names it, or null. */
          readonly crs: string | null;
          /** The file's length unit. */
          readonly unit: LengthUnit;
          /** The CityJSON version the file states. */
          readonly version: string;
          /** What was kept, changed, assumed and left out, in sentences. */
          readonly ledger: readonly LedgerEntry[];
      }
    | {
          readonly ok: false;
          /** Why: its code and the sentence a host may show. */
          readonly error: Refusal<'unreadable' | 'rejected'>;
          /** What was read before the file was refused, in sentences. */
          readonly ledger: readonly LedgerEntry[];
      };

/** The semantic type of each face of a built mesh, found by the source surface that holds a point inside it. */
function facesTypes(mesh: HalfEdgeMesh, faces: ImportIR['definitions'][number]['faces'], typeOf: readonly SurfaceType[], tol: number): Record<string, string> {
    // Each source face's plane, for the faces it may hold.
    const planes = faces.map((f) => {
        const r = f.outer;
        let x = 0, y = 0, z = 0;
        for (let i = 0; i < r.length; i++) {
            const a = r[i], b = r[(i + 1) % r.length];
            x += (a[1] - b[1]) * (a[2] + b[2]); y += (a[2] - b[2]) * (a[0] + b[0]); z += (a[0] - b[0]) * (a[1] + b[1]);
        }
        const l = hypot3(x, y, z) || 1;
        const n = [x / l, y / l, z / l];
        const ax = Math.abs(n[0]) >= Math.abs(n[1]) && Math.abs(n[0]) >= Math.abs(n[2]) ? 0 : Math.abs(n[1]) >= Math.abs(n[2]) ? 1 : 2;
        return { n, d: n[0] * r[0][0] + n[1] * r[0][1] + n[2] * r[0][2], i: ax === 0 ? 1 : 0, j: ax === 2 ? 1 : 2 };
    });
    const inside = (p: number[], ring: readonly number[][], i: number, j: number) => {
        let c = false;
        for (let a = 0, b = ring.length - 1; a < ring.length; b = a++) {
            const pa = ring[a], pb = ring[b];
            if ((pa[j] > p[j]) !== (pb[j] > p[j]) && p[i] < ((pb[i] - pa[i]) * (p[j] - pa[j])) / (pb[j] - pa[j]) + pa[i]) c = !c;
        }
        return c;
    };
    const out: Record<string, string> = {};
    for (const face of mesh.faces.values()) {
        const tri = faceFillTriangles(mesh, face);
        if (!tri || tri.length < 9) continue;
        const p = [(tri[0] + tri[3] + tri[6]) / 3, (tri[1] + tri[4] + tri[7]) / 3, (tri[2] + tri[5] + tri[8]) / 3];
        for (let k = 0; k < faces.length; k++) {
            const t = typeOf[k];
            if (!t) continue;
            const { n, d, i, j } = planes[k];
            if (Math.abs(n[0] * p[0] + n[1] * p[1] + n[2] * p[2] - d) > tol) continue;
            const f = faces[k];
            if (!inside(p, f.outer, i, j) || (f.holes ?? []).some((h) => inside(p, h, i, j))) continue;
            out[face.id] = t;
            break;
        }
    }
    return out;
}

/**
 * Read a CityJSON file (versions 1.0, 1.1 and 2.0, or a CityJSON text
 * sequence) into kernel bodies. Each city object's surfaces at one level of
 * detail come in as one body per geometry, a solid per solid of a MultiSolid
 * or CompositeSolid; a geometry template is built once and each instance
 * places it. Every body is built near the kernel's origin and placed by its
 * matrix about `origin`, so a model at map coordinates keeps its precision.
 * A surface that bends comes in as triangles on its own corners; a solid
 * that does not close in the file comes in as a sheet; points and lines,
 * materials and textures are counted, not read. A file whose reference system
 * gives degrees is refused (`rejected`): the kernel does no geodesy.
 *
 * @since 2027-Q1
 * @stability experimental
 * @experimental — stable-by target: 2027-Q3
 */
export async function readCityJson(file: string | Uint8Array, options: CityJsonReadOptions = {}): Promise<CityJsonReadResult> {
    await loadKernel();
    const ticker = new ReadTicker(options);
    await ticker.step('parse', 0, 1);
    let read: ReadCityJson;
    try {
        read = readCityJsonFile(typeof file === 'string' ? file : new TextDecoder().decode(file), {
            ...(options.lod !== undefined ? { lod: options.lod } : {}),
            ...(options.select?.types ? { types: options.select.types } : {}),
            ...(options.select?.ids ? { ids: options.select.ids } : {}),
            ...(options.origin ? { origin: options.origin } : {}),
            ...(options.unit ? { unit: options.unit } : {}),
        });
    } catch (err) {
        if (err instanceof CityJsonReadError) {
            const code = err.said.code === 'rejected' ? 'rejected' as const : 'unreadable' as const;
            return { ok: false, ...refusalFields(code, err.message), ledger: [] };
        }
        throw err;
    }
    ticker.progress('parse', 1, 1);

    // Each surface flat, without moving a corner; what changed is counted.
    const counts: FlatFaceCounts = { bent: 0, triangles: 0, repeated: 0, degenerate: 0 };
    const sources = new Map<string, number[]>();
    for (const d of read.ir.definitions) {
        const flat = flatFaces(d, counts);
        d.faces = flat.faces;
        sources.set(d.id, flat.surfaceOf);
    }
    const adapter: AdapterLedgerEntry[] = [];
    if (counts.bent) adapter.push({ effect: 'changed', subject: 'surfaces', count: counts.bent, reversible: 'from-source', detail: sentences(say('ledger.read.cityjson-bent')) });
    if (counts.repeated) adapter.push({ effect: 'changed', subject: 'corners', count: counts.repeated, reversible: 'from-source', detail: sentences(say('ledger.read.cityjson-repeated')) });
    if (counts.degenerate) adapter.push({ effect: 'lost', subject: 'surfaces', count: counts.degenerate, reversible: 'from-source', detail: sentences(say('ledger.read.cityjson-degenerate')) });
    if (read.otherLod) adapter.push({ effect: 'lost', subject: 'geometries at other levels of detail', count: read.otherLod, reversible: 'from-source', detail: sentences(say('ledger.read.not-read')) });
    const [easting, northing, height] = read.origin;
    adapter.push({ effect: 'kept', subject: 'origin', reversible: 'exact', detail: sentences(say('ledger.read.cityjson-origin', { easting, northing, height })) });
    const ir: ImportIR = { ...read.ir, ledger: adapter };

    if (!ir.definitions.some((d) => d.faces.length)) {
        return { ok: false, ...refusalFields('rejected', sentences(say('rejected#nothing-built'))), ledger: buildLedger(ir, { pass: false, checks: [], stats: { definitions: 0, faces: 0, loops: 0, vertices: 0 } }, []) };
    }
    // The oracle judges what was read; a face it finds crossed is left out, never the file.
    const oracle = runOracle(ir, { maxBadFaceFraction: 1 });
    if (!oracle.pass) {
        const checks = oracle.checks.filter((c) => c.status === 'fail').map((c) => `term.import-check-${c.id}`);
        return { ok: false, ...refusalFields('rejected', sentences(say('rejected#checks', { checks }))), ledger: [] };
    }
    const bad = oracle.badFaces ?? new Set<string>();
    const kept: ImportIR = bad.size
        ? { ...ir, definitions: ir.definitions.map((d) => {
            const src = sources.get(d.id)!;
            const keep = d.faces.map((_, k) => !bad.has(`${d.id}#${k}`));
            sources.set(d.id, src.filter((_, k) => keep[k]));
            return { ...d, faces: d.faces.filter((_, k) => keep[k]) };
        }) }
        : ir;

    await ticker.step('build', 0, 1);
    const built = buildDefinitions(kept, { allowOpen: true });
    ticker.check();
    ticker.progress('build', 1, 1);
    // The build's units entry keeps its choice and says where the unit came from; each body is placed by its matrix, not at the origin.
    const ledger: LedgerEntry[] = buildLedger(kept, oracle, built).flatMap((e) => {
        if (e.stage === 'build' && e.subject === 'placement') return [];
        if (e.stage !== 'build' || e.subject !== 'units') return [e];
        if (read.unitGiven) return [{ ...e, effect: 'kept' as const, detail: sentences(say('ledger.read.cityjson-units-given', { unit: `term.unit-${read.unit}` })) }];
        return [{ ...e, effect: 'assumed' as const, detail: read.crs
            ? sentences(say('ledger.read.cityjson-units-assumed', { crs: read.crs }))
            : sentences(say('ledger.read.cityjson-units-unstated')) }];
    });
    if (bad.size) ledger.push({ stage: 'oracle', effect: 'lost', subject: 'faces', count: bad.size, reversible: 'from-source', detail: sentences(say('ledger.read.bad-faces')) });
    const openSolids = built.filter((b) => b.status === 'built' && b.open && read.solids.has(b.id)).length;
    if (openSolids) ledger.push({ stage: 'build', effect: 'changed', subject: 'solids', count: openSolids, reversible: 'from-source', detail: sentences(say('ledger.read.cityjson-open-solids')) });

    // Each definition's body, its faces' semantic types found once (an instance shares its template's).
    const byId = new Map<string, BuiltDefinition>(built.map((b) => [b.id, b]));
    const defs = new Map(kept.definitions.map((d) => [d.id, d]));
    const shared = new Map<string, { model: Model; open: boolean; surfaceTypes?: Record<string, string> } | null>();
    const bodyOf = (id: string) => {
        if (shared.has(id)) return shared.get(id)!;
        const b = byId.get(id);
        let made: { model: Model; open: boolean; surfaceTypes?: Record<string, string> } | null = null;
        if (b?.status === 'built' && b.mesh && b.mesh.faces.size) {
            const types = read.surfaceTypes.get(id);
            const def = defs.get(id)!;
            const surfaceTypes = types ? facesTypes(b.mesh, def.faces, sources.get(id)!.map((k) => types[k] ?? null), definitionTolerance(def)) : undefined;
            made = { model: modelOf(b.mesh), open: b.open === true, ...(surfaceTypes ? { surfaceTypes } : {}) };
        }
        shared.set(id, made);
        return made;
    };
    const objects: CityJsonObject[] = read.objects.map((o) => ({
        id: o.id, type: o.type, attributes: o.attributes, parents: o.parents, children: o.children,
        bodies: o.geometries.flatMap((g, k) => {
            const b = bodyOf(g.definition);
            return b ? [{ id: `${o.id}#${k}`, model: b.model, matrix: g.matrix, open: b.open, lod: g.lod, ...(b.surfaceTypes ? { surfaceTypes: b.surfaceTypes } : {}) }] : [];
        }),
    }));
    return { ok: true, objects, origin: read.origin, crs: read.crs, unit: read.unit, version: read.version, ledger };
}
