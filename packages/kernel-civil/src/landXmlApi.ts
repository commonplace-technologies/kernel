/**
 * kernel-civil's LandXML reader: the names it exports, declared here. It
 * reads a LandXML 1.2 file (and its profiles, such as InfraModel) into
 * kernel bodies for its terrain surfaces, kernel-civil alignments for its
 * roads and rails, and its named points.
 */
import type { Alignment, LedgerEntry, Model, PlacedModel, ReadProgress, ReadSignal, Refusal } from '@commonplace-technologies/kernel/step-support';
import { CivilRefusal, loadKernel, ReadTicker, refusalFields, say, sentences } from '@commonplace-technologies/kernel/step-support';
import type { AlignmentProblem, AlignmentRead } from './landXmlAlignment';
import { buildSurfaces } from './landXmlBuild';
import { drawPlan, planCenter, type PlanProblem } from './landXmlPlan';
import { readLandXmlFile, type LandXmlProblem, type PlanRead } from './landXmlRead';
import { buildSolid, solidCenter, type PipePartRead, type PipeProblem } from './landXmlPipes';

/**
 * A terrain surface (a TIN) read: its name, its triangles as a kernel
 * model in meters about the surface's own center, and where that center
 * stands (`matrix`, a column-major 4×4, its translation in meters from
 * the result's `origin`).
 *
 * @since 2027-Q1
 * @stability experimental
 * @experimental — stable-by target: 2027-Q3
 */
export interface LandXmlSurface extends PlacedModel {
    /** The surface's name, as the file states it. */
    readonly name: string;
    /** The surface's triangles, joined where neighbors lie in one plane, breaklines kept as edges. */
    readonly model: Model;
    /** Where the surface stands: a column-major 4×4 matrix, its translation in meters. */
    readonly matrix: readonly number[];
    /** The boundaries the file states for it (the triangles are read as the file gives them, not cut to these). */
    readonly boundaries: readonly LandXmlBoundary[];
    /** The data points it was made from, in meters from `origin`, as the file states them. */
    readonly points: readonly (readonly [number, number, number])[];
}

/**
 * A boundary of a terrain surface, as lines.
 * @since 2027-Q1
 * @stability experimental
 * @experimental — stable-by target: 2027-Q3
 */
export interface LandXmlBoundary extends PlacedModel {
    /** The boundary's name, as the file states it. */
    readonly name: string;
    /** `outer`, `void` or `island`, as LandXML names them. */
    readonly kind: string;
    /** Its lines, in meters about their own center. */
    readonly model: Model;
    /** Where it stands: a column-major 4×4 matrix, its translation in meters. */
    readonly matrix: readonly number[];
}

/**
 * An alignment read: its name, and the alignment (horizontal geometry,
 * stationing and design profile) in meters, east and north from the
 * result's `origin`; or, where it could not be read, `null` and the
 * sentence that says why.
 *
 * @since 2027-Q1
 * @stability experimental
 * @experimental — stable-by target: 2027-Q3
 */
export interface LandXmlAlignment {
    /** The alignment's name, as the file states it. */
    readonly name: string;
    /** The alignment, or null where it was not read. */
    readonly alignment: Alignment | null;
    /** Why it was not read: one plain sentence. */
    readonly refused?: string;
    /**
     * Its other profiles: design profiles after the first, which `alignment` carries, and ground
     * profiles. Each is the same plan with that profile's heights.
     */
    readonly profiles: readonly LandXmlProfile[];
    /** Its cross sections. */
    readonly sections: readonly LandXmlSection[];
    /** Its superelevation, as the file states it: control stations and a full rate, not a cross slope along it. */
    readonly superelevation: readonly LandXmlSuperelevation[];
}

/**
 * A cross section of an alignment: its ground and design lines, drawn
 * upright across the alignment at its station (offsets to the right
 * positive, as LandXML states them).
 * @since 2027-Q1
 * @stability experimental
 * @experimental — stable-by target: 2027-Q3
 */
export interface LandXmlSection extends PlacedModel {
    /** The section's name, as the file states it. */
    readonly name: string;
    /** Its station, in meters. */
    readonly station: number;
    /** Its lines, in meters about their own center. */
    readonly model: Model;
    /** Where it stands: a column-major 4×4 matrix, its translation in meters. */
    readonly matrix: readonly number[];
}

/**
 * One superelevated stretch of an alignment, as the file states it. LandXML
 * gives the stations where the cross slope starts and ends changing and the
 * full rate, but not the lane widths or the normal crown that fix the
 * cross slope between them, so the reader builds no cant from it.
 * @since 2027-Q1
 * @stability experimental
 * @experimental — stable-by target: 2027-Q3
 */
export interface LandXmlSuperelevation {
    /** The full superelevation rate, as rise over run (the file's percent over 100). */
    readonly rate: number;
    /** True where the file marks it adverse: sloping down toward the outside of the curve. */
    readonly adverse: boolean;
    /** Its control stations, in meters, each where the file gives it. */
    readonly stations: {
        /** Where the entry starts (`staStart`). */
        readonly start?: number;
        /** Where the entry ends (`staEnd`). */
        readonly end?: number;
        /** Where the runout begins, from the normal crown (`BeginRunoutSta`). */
        readonly beginRunout?: number;
        /** Where the runoff begins, from a level outside lane (`BeginRunoffSta`). */
        readonly beginRunoff?: number;
        /** Where the full superelevation is reached (`FullSuperSta`). */
        readonly fullSuper?: number;
        /** Where the runoff ends, leaving the curve (`RunoffSta`). */
        readonly runoff?: number;
        /** Where the runout starts, leaving the curve (`StartofRunoutSta`). */
        readonly startOfRunout?: number;
        /** Where the runout ends, back at the normal crown (`EndofRunoutSta`). */
        readonly endOfRunout?: number;
    };
}

/**
 * A profile of an alignment beside its first design profile.
 * @since 2027-Q1
 * @stability experimental
 * @experimental — stable-by target: 2027-Q3
 */
export interface LandXmlProfile {
    /** The profile's name, as the file states it. */
    readonly name: string;
    /** True for a ground profile, as surveyed; false for a design profile. */
    readonly ground: boolean;
    /** The alignment with this profile's heights, or null where it was not read. */
    readonly alignment: Alignment | null;
    /** Why it was not read: one plain sentence. */
    readonly refused?: string;
}

/**
 * A plan feature: a guard rail, a tree line, a footprint or any other plan
 * line the file names, as the kernel's own lines and arcs (wires).
 * @since 2027-Q1
 * @stability experimental
 * @experimental — stable-by target: 2027-Q3
 */
export interface LandXmlFeature extends PlacedModel {
    /** The feature's name, as the file states it. */
    readonly name: string;
    /** Its lines and arcs, in meters about their own center. A 2D feature lies at the origin's height. */
    readonly model: Model;
    /** Where it stands: a column-major 4×4 matrix, its translation in meters. */
    readonly matrix: readonly number[];
}

/**
 * A parcel: its outline, and the flat face the outline closes.
 * @since 2027-Q1
 * @stability experimental
 * @experimental — stable-by target: 2027-Q3
 */
export interface LandXmlParcel extends PlacedModel {
    /** The parcel's name, as the file states it. */
    readonly name: string;
    /** Its outline's lines and arcs and the face they close, in meters about their own center. A 2D outline lies at the origin's height. */
    readonly model: Model;
    /** Where it stands: a column-major 4×4 matrix, its translation in meters. */
    readonly matrix: readonly number[];
}

/**
 * A structure of a pipe network (a manhole, an inlet): a cylinder as wide
 * as its outside, from its sump to its rim.
 * @since 2027-Q1
 * @stability experimental
 * @experimental — stable-by target: 2027-Q3
 */
export interface LandXmlStructure extends PlacedModel {
    /** The structure's name, as the file states it. */
    readonly name: string;
    /** Its solid, in meters about its own center. */
    readonly model: Model;
    /** Where it stands: a column-major 4×4 matrix, its translation in meters. */
    readonly matrix: readonly number[];
}

/**
 * A pipe of a pipe network: a cylinder as wide as its outside, from its
 * invert at one structure's center to its invert at the other's.
 * @since 2027-Q1
 * @stability experimental
 * @experimental — stable-by target: 2027-Q3
 */
export interface LandXmlPipe extends PlacedModel {
    /** The pipe's name, as the file states it. */
    readonly name: string;
    /** Its solid, in meters about its own center. */
    readonly model: Model;
    /** Where it stands: a column-major 4×4 matrix, its translation in meters. */
    readonly matrix: readonly number[];
    /** The name of the structure it runs from. */
    readonly from: string;
    /** The name of the structure it runs to. */
    readonly to: string;
}

/**
 * A pipe network: its structures and the pipes between them.
 * @since 2027-Q1
 * @stability experimental
 * @experimental — stable-by target: 2027-Q3
 */
export interface LandXmlPipeNetwork {
    /** The network's name, as the file states it. */
    readonly name: string;
    /** What it carries, as the file states it (storm, sanitary, water, other), or empty. */
    readonly kind: string;
    /** The pipes built. */
    readonly pipes: readonly LandXmlPipe[];
    /** The structures built. */
    readonly structures: readonly LandXmlStructure[];
}

/**
 * A named point (a LandXML CgPoint): its name, code and description as
 * the file states them, and where it is, in meters east, north and up
 * from the result's `origin` (two numbers for a point the file gives no
 * height).
 *
 * @since 2027-Q1
 * @stability experimental
 * @experimental — stable-by target: 2027-Q3
 */
export interface LandXmlPoint {
    /** The point's name, as the file states it. */
    readonly name: string;
    /** The point's code (what it marks), when the file gives one. */
    readonly code?: string;
    /** The point's description, when the file gives one. */
    readonly description?: string;
    /** East, north and (when given) height, in meters from `origin`. */
    readonly position: readonly [number, number, number] | readonly [number, number];
}

/**
 * How `readLandXml` reads: `origin` (east, north, height, in the file's
 * unit) is taken off every coordinate, in place of the one the reader
 * chooses; give two files of one site the same origin and they line up.
 * `signal` stops the read (the promise rejects with its reason) and
 * `onProgress` hears the `parse` and `build` stages.
 *
 * @since 2027-Q1
 * @stability experimental
 * @experimental — stable-by target: 2027-Q3
 */
export interface LandXmlReadOptions {
    /** East, north and height, in the file's unit, taken off every coordinate. */
    readonly origin?: readonly [number, number, number];
    /** Stops the read: the promise rejects with the signal's reason. */
    readonly signal?: ReadSignal;
    /** Called as the read goes, and when it is done. */
    readonly onProgress?: (progress: ReadProgress) => void;
}

/**
 * What `readLandXml` read (`ok`): the surfaces, alignments and points, in
 * meters from `origin`; `origin` itself, in the file's unit, which `unit`
 * names (`meter`, `USSurveyFoot`, `foot` …); the coordinate system as the
 * file states it (`crs`, such as `EPSG:3878`, or null), not applied; and
 * a ledger of what was kept, changed and left out. Or why nothing was
 * read (`error`): `unreadable` for a file that is not LandXML or states
 * no unit, `rejected` for one in latitudes and longitudes.
 *
 * @since 2027-Q1
 * @stability experimental
 * @experimental — stable-by target: 2027-Q3
 */
export type LandXmlReadResult =
    | {
          /** The file was read. */
          readonly ok: true;
          /** The terrain surfaces built. */
          readonly surfaces: readonly LandXmlSurface[];
          /** The alignments, each read or with why it was not. */
          readonly alignments: readonly LandXmlAlignment[];
          /** The named points. */
          readonly points: readonly LandXmlPoint[];
          /** The plan features. */
          readonly features: readonly LandXmlFeature[];
          /** The parcels. */
          readonly parcels: readonly LandXmlParcel[];
          /** The pipe networks. */
          readonly pipeNetworks: readonly LandXmlPipeNetwork[];
          /** The point every result coordinate is measured from: east, north and height, in the file's unit. */
          readonly origin: readonly [number, number, number];
          /** The file's length unit, as LandXML names it. */
          readonly unit: string;
          /** The file's coordinate system as it states it, or null. */
          readonly crs: string | null;
          /** What the read kept, changed and left out. */
          readonly ledger: readonly LedgerEntry[];
      }
    | {
          readonly ok: false;
          /** Why: its code and the sentence a host may show. */
          readonly error: Refusal<'unreadable' | 'rejected'>;
      };

/** A file-level problem's sentence. */
function problemSentence(p: LandXmlProblem): string {
    switch (p.why) {
        case 'not-xml': return sentences(say('landxml.not-xml', { line: p.line }));
        case 'not-landxml': return sentences(say('landxml.not-landxml', { root: p.root }));
        case 'no-unit': return sentences(say('landxml.no-unit'));
        case 'unknown-unit': return sentences(say('landxml.unknown-unit', { unit: p.unit }));
        case 'geographic': return sentences(say('landxml.geographic', { crs: p.crs }));
    }
}

/** An alignment problem's sentence. */
function alignmentSentence(p: AlignmentProblem): string {
    const segment = p.index ?? 0, element = p.element ?? '';
    switch (p.why) {
        case 'element-not-read': return sentences(say('landxml.alignment-element', { element, segment }));
        case 'spiral-not-read': return sentences(say('landxml.alignment-spiral', { segment, type: element }));
        case 'bad-number': return sentences(say('landxml.alignment-number', { element, segment, fields: p.detail ?? '' }));
        case 'missing-point': return sentences(say('landxml.alignment-point', { element, segment }));
        case 'misses-end': return sentences(say('landxml.alignment-misses', { miss: p.miss ?? 0 }));
        case 'no-segments': return sentences(say('landxml.alignment-empty'));
        // kernel-civil's own refusal, already a catalog sentence.
        case 'civil': return p.detail ?? '';
    }
}

/** The term for each length unit LandXML names. */
const UNIT_TERMS: Readonly<Record<string, string>> = {
    millimeter: 'mm', centimeter: 'cm', meter: 'm', kilometer: 'km', foot: 'ft', USSurveyFoot: 'ftUS', inch: 'in', mile: 'mi',
};
/** Where a LandXML file states its unit. */
const UNITS_BASIS = /* internal */ 'LandXML Units';

/** A plan problem's sentence. */
function planSentence(p: PlanProblem): string {
    const segment = p.index, element = p.element;
    switch (p.why) {
        case 'spiral': return sentences(say('landxml.plan-spiral', { segment }));
        case 'arc-not-level': return sentences(say('landxml.plan-arc-not-level', { segment }));
        case 'arc-radius': return sentences(say('landxml.plan-arc-radius', { segment }));
        case 'missing-point': return sentences(say('landxml.alignment-point', { element, segment }));
        case 'element-not-read': return sentences(say('landxml.alignment-element', { element, segment }));
    }
}

/** Plan features or parcels drawn, each refused one in the ledger with why. */
async function drawPlans(reads: readonly PlanRead[], faces: boolean, ledger: LedgerEntry[]): Promise<{ name: string; model: Model; matrix: number[] }[]> {
    const out: { name: string; model: Model; matrix: number[] }[] = [];
    const refuse = (name: string, why: string) => ledger.push({ stage: 'adapter', effect: 'lost', subject: name || (faces ? 'parcel' : 'feature'), count: 1, reversible: 'from-source', detail: sentences(say('ledger.read.landxml-alignment-refused', { why })) });
    for (const r of reads) {
        if (!r.pieces) { refuse(r.name, planSentence(r.problem!)); continue; }
        const at = planCenter(r.pieces);
        const drawn = await drawPlan(r.pieces, at, faces);
        if ('refused' in drawn) { refuse(r.name, sentences(say('landxml.plan-not-drawn', { code: drawn.refused }))); continue; }
        if (drawn.welded > 0) ledger.push({ stage: 'adapter', effect: 'changed', subject: r.name || (faces ? 'parcel' : 'feature'), count: drawn.welded, reversible: 'from-source', detail: sentences(say('ledger.read.landxml-welded')) });
        out.push({ name: r.name, model: drawn.model, matrix: [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, at[0], at[1], at[2], 1] });
    }
    return out;
}

/** A structure or pipe problem's sentence. */
function pipeSentence(p: PipeProblem): string {
    switch (p.why) {
        case 'shape':
            if (p.shape === 'RectStruct') return sentences(say('landxml.pipe-box-structure'));
            if (p.shape === 'EggPipe') return sentences(say('landxml.pipe-egg'));
            return sentences(say('landxml.pipe-shape', { shape: p.shape }));
        case 'curved': return sentences(say('landxml.pipe-curved'));
        case 'missing': return sentences(say('landxml.pipe-missing', { what: p.what }));
        case 'unit': return sentences(say('landxml.unknown-unit', { unit: p.unit }));
        case 'oversize': return sentences(say('landxml.pipe-oversize', { size: p.size, unit: p.unit, length: p.length }));
    }
}

/** Each structure or pipe built about its own center, each refused one in the ledger with why. */
async function buildPipeParts(reads: readonly PipePartRead[], subject: string, ledger: LedgerEntry[]): Promise<{ name: string; model: Model; matrix: number[]; from?: string; to?: string }[]> {
    const out: { name: string; model: Model; matrix: number[]; from?: string; to?: string }[] = [];
    const refuse = (name: string, why: string) => ledger.push({ stage: 'adapter', effect: 'lost', subject: name || subject, count: 1, reversible: 'from-source', detail: sentences(say('ledger.read.landxml-alignment-refused', { why })) });
    for (const r of reads) {
        if (r.connection) continue;
        if (!r.solid) { refuse(r.name, pipeSentence(r.problem!)); continue; }
        const at = solidCenter(r.solid);
        const built = await buildSolid(r.solid, at);
        if ('refused' in built) { refuse(r.name, sentences(say('landxml.plan-not-drawn', { code: built.refused }))); continue; }
        out.push({ name: r.name, model: built.model, matrix: [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, at[0], at[1], at[2], 1], ...(r.from !== undefined ? { from: r.from, to: r.to } : {}) });
    }
    return out;
}

/** The ledger of what the reader itself noticed, before the build's. */
function readerLedger(read: Extract<ReturnType<typeof readLandXmlFile>, { ok: true }>, alignments: readonly AlignmentRead[]): LedgerEntry[] {
    const out: LedgerEntry[] = [];
    const unit = UNIT_TERMS[read.unit] ?? 'm';
    out.push(unit === 'm'
        ? { stage: 'build', effect: 'kept', subject: 'units', reversible: 'exact', detail: sentences(say('ledger.read.units-meters', { basis: UNITS_BASIS })) }
        : { stage: 'build', effect: 'changed', subject: 'units', reversible: 'exact', detail: sentences(say('ledger.read.units-converted', { unit: `term.unit-${unit}`, basis: UNITS_BASIS })) });
    const sum = (f: (s: (typeof read.surfaces)[number]) => number) => read.surfaces.reduce((n, s) => n + f(s), 0);
    const entry = (e: Pick<LedgerEntry, 'effect' | 'subject' | 'detail'> & { count: number }): void => {
        if (e.count > 0) out.push({ stage: 'adapter', reversible: 'from-source', ...e });
    };
    entry({ effect: 'kept', subject: 'triangles', count: sum((s) => s.hidden), detail: sentences(say('ledger.read.landxml-hidden')) });
    entry({ effect: 'lost', subject: 'triangles', count: sum((s) => s.missing), detail: sentences(say('ledger.read.landxml-missing')) });
    entry({ effect: 'kept', subject: 'breakline segments', count: sum((s) => s.breaklineEdges), detail: sentences(say('ledger.read.landxml-breaklines')) });
    entry({ effect: 'lost', subject: 'breakline segments', count: sum((s) => s.breaklineSegmentsOff), detail: sentences(say('ledger.read.landxml-breaklines-off')) });
    entry({ effect: 'changed', subject: 'grid cells', count: sum((s) => s.split), detail: sentences(say('ledger.read.landxml-grid-split')) });
    const readOnes = alignments.filter((a) => !a.problem);
    entry({ effect: 'kept', subject: 'alignment segments', count: readOnes.reduce((n, a) => n + a.segments, 0), detail: sentences(say('ledger.read.landxml-segments', { miss: readOnes.reduce((m, a) => Math.max(m, a.worstMiss), 0) })) });
    entry({ effect: 'changed', subject: 'alignment segments', count: readOnes.reduce((n, a) => n + a.stationsOff, 0), detail: sentences(say('ledger.read.landxml-stations', { off: readOnes.reduce((m, a) => Math.max(m, a.worstStationOff), 0) })) });
    for (const a of alignments) {
        if (a.problem) entry({ effect: 'lost', subject: a.name || 'alignment', count: 1, detail: sentences(say('ledger.read.landxml-alignment-refused', { why: alignmentSentence(a.problem) })) });
        for (const p of a.profiles) {
            if (p.problem) entry({ effect: 'lost', subject: p.name || 'profile', count: 1, detail: sentences(say('ledger.read.landxml-alignment-refused', { why: alignmentSentence(p.problem) })) });
        }
    }
    const notRead = new Map(read.notRead);
    for (const a of alignments) for (const [k, n] of a.notRead) notRead.set(k, (notRead.get(k) ?? 0) + n);
    for (const [what, count] of notRead) entry({ effect: 'lost', subject: what, count: count, detail: sentences(say('ledger.read.not-read')) });
    return out;
}

/**
 * Read a LandXML file (version 1.2, and profiles of it such as InfraModel)
 * into kernel bodies and alignments: each terrain surface (a TIN) as its
 * triangles, joined where neighbors lie in one plane, with the faces the
 * file hides left out and its breaklines kept as edges; each alignment's
 * lines, arcs and spirals with its stationing and design profile, as a
 * kernel-civil `Alignment`; and its named points. Pipe networks, parcels,
 * cross sections and the rest are not read; the ledger counts them.
 *
 * Survey coordinates lie far from zero, so every coordinate is read less
 * an `origin` (east, north and height in the file's unit), the
 * subtraction done on the digits the file writes, and then turned into
 * meters. The reader chooses the origin (the lower corner of the file's
 * points, rounded down to a whole 100 units) unless one is given. The
 * file's coordinate system is reported, not applied: the kernel does no
 * map projection.
 *
 * It loads the kernel's lazily loaded parts first (`loadKernel`).
 *
 * @since 2027-Q1
 * @stability experimental
 * @experimental — stable-by target: 2027-Q3
 */
export async function readLandXml(file: string | Uint8Array, options: LandXmlReadOptions = {}): Promise<LandXmlReadResult> {
    try {
        return await readLandXmlChecked(file, options);
    } catch (e) {
        // A number the file holds that the civil math cannot take (one
        // past the largest double reads as infinite): the file's fault.
        if (e instanceof CivilRefusal) return { ok: false, ...refusalFields('unreadable', e.message) };
        throw e;
    }
}

/** {@link readLandXml}, which may throw a {@link CivilRefusal} for a number the file holds. */
async function readLandXmlChecked(file: string | Uint8Array, options: LandXmlReadOptions): Promise<LandXmlReadResult> {
    await loadKernel();
    const ticker = new ReadTicker(options);
    await ticker.step('parse', 0, 1);
    const read = readLandXmlFile(file, options.origin ? { origin: options.origin } : {});
    ticker.check();
    ticker.progress('parse', 1, 1);
    if (!read.ok) return { ok: false, ...refusalFields(read.problem.why === 'geographic' ? 'rejected' : 'unreadable', problemSentence(read.problem)) };
    await ticker.step('build', 0, 1);
    const built = buildSurfaces(read.surfaces, read.precision);
    ticker.check();
    ticker.progress('build', 1, 1);
    const ledger = [
        ...readerLedger(read, read.alignments),
        // Each surface is placed by its matrix, so the builder's note that none was read does not apply;
        // and the builder sees meters only, so the reader's own units entry stands in for its.
        ...built.ledger.filter((e) => e.subject !== 'placement' && e.subject !== 'units'),
    ];
    const alignments: LandXmlAlignment[] = [];
    for (const a of read.alignments) {
        const profiles = a.profiles.map((p): LandXmlProfile => (p.alignment
            ? { name: p.name, ground: p.ground, alignment: p.alignment }
            : { name: p.name, ground: p.ground, alignment: null, refused: alignmentSentence(p.problem!) }));
        const sections: LandXmlSection[] = [];
        for (const x of a.sections.filter((x) => x.lines.length)) {
            const [drawn] = await drawPlans([{ name: x.name, pieces: x.lines.map((points) => ({ kind: 'line' as const, points })) }], false, ledger);
            if (drawn) sections.push({ ...drawn, station: x.station });
        }
        const rest = { profiles, sections, superelevation: a.superelevation };
        alignments.push(a.alignment
            ? { name: a.name, alignment: a.alignment, ...rest }
            : { name: a.name, alignment: null, refused: alignmentSentence(a.problem!), ...rest });
    }
    const surfaces: LandXmlSurface[] = [];
    for (const s of built.built) {
        const boundaries: LandXmlBoundary[] = [];
        for (const b of s.read.boundaries) {
            const first = b.points[0], last = b.points[b.points.length - 1];
            const closed = first.every((v, k) => v === last[k]) ? b.points : [...b.points, first];
            const [drawn] = await drawPlans([{ name: b.name, pieces: [{ kind: 'line', points: closed }] }], false, ledger);
            if (drawn) boundaries.push({ ...drawn, kind: b.kind });
        }
        surfaces.push({ name: s.name, model: s.model, matrix: s.matrix, boundaries, points: s.read.dataPoints });
    }
    const features = await drawPlans(read.features, false, ledger);
    const parcels = await drawPlans(read.parcels, true, ledger);
    const pipeNetworks: LandXmlPipeNetwork[] = [];
    for (const n of read.pipeNetworks) {
        const joins = n.structures.filter((s) => s.connection).length;
        if (joins > 0) ledger.push({ stage: 'adapter', effect: 'kept', subject: 'connections', count: joins, reversible: 'from-source', detail: sentences(say('ledger.read.landxml-connections')) });
        const channels = n.pipes.filter((p) => p.channel && p.solid).length;
        if (channels > 0) ledger.push({ stage: 'adapter', effect: 'changed', subject: 'channels', count: channels, reversible: 'from-source', detail: sentences(say('ledger.read.landxml-channels')) });
        const structures = await buildPipeParts(n.structures, 'structure', ledger);
        const pipes = (await buildPipeParts(n.pipes, 'pipe', ledger)).map((p) => ({ ...p, from: p.from ?? '', to: p.to ?? '' }));
        pipeNetworks.push({ name: n.name, kind: n.kind, pipes, structures });
    }
    return {
        ok: true,
        features,
        parcels,
        pipeNetworks,
        surfaces,
        alignments,
        points: read.points,
        origin: read.origin,
        unit: read.unit,
        crs: read.crs,
        ledger,
    };
}
