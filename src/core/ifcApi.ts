/**
 * The IFC package's 0.1 surface: the names the package exports, declared
 * here under the names it gives them. It reads an IFC file's building
 * elements into kernel bodies; the bodies are the kernel package's
 * `HalfEdgeMesh`. The host's own import does not load this file.
 */
import {
    readIfcBodies,
    type IfcBodiesResult as IfcBodiesResultImpl,
    type IfcBody as IfcBodyImpl,
    type IfcCutStats as IfcCutStatsImpl,
    type IfcElement as IfcElementImpl,
    type IfcReadOptions as IfcReadOptionsImpl,
    type IfcSharePart,
} from './io/ifc/ifcBodies';
import type { IfcStats as IfcStatsImpl } from './io/ifc/ifcReader';
import type { IfcCrsInfo as IfcCrsInfoImpl, IfcGeoreference as IfcGeoreferenceImpl, IfcMapConversionInfo as IfcMapConversionInfoImpl } from './io/ifc/ifcGeoreference';
import type { IfcSelect as IfcSelectImpl, IfcSelectCandidate as IfcSelectCandidateImpl, IfcSelectPlace as IfcSelectPlaceImpl } from './io/ifc/ifcSelect';
import { loadKernel } from './kernelLoad';
import { readOnWorker, serveReadsOn, type ReadSpread, type ReadWorkerLike as ReadWorkerLikeImpl, type ReadWorkers as ReadWorkersImpl, type ReadWorkerScope as ReadWorkerScopeImpl } from './io/generated-import/readWorker';
import {
    IfcDocument as IfcDocumentClass,
    readIfcDocument as readIfcDocumentImpl,
    type IfcDocument as IfcDocumentImpl, type IfcDocumentParts, type IfcDocumentResult as IfcDocumentResultImpl, type IfcEntity as IfcEntityImpl,
    type IfcHeader as IfcHeaderImpl, type IfcValue as IfcValueImpl,
} from './io/ifc/ifcDocument';
import type {
    IfcClassificationInfo as IfcClassificationInfoImpl, IfcMaterialInfo as IfcMaterialInfoImpl, IfcMaterialItem as IfcMaterialItemImpl,
    IfcPlace as IfcPlaceImpl, IfcPlainValue as IfcPlainValueImpl, IfcProperty as IfcPropertyImpl,
    IfcPropertySetInfo as IfcPropertySetInfoImpl, IfcQuantity as IfcQuantityImpl, IfcQuantitySetInfo as IfcQuantitySetInfoImpl,
    IfcRootInfo as IfcRootInfoImpl,
} from './io/ifc/ifcLookups';

/**
 * One body of a building element: its mesh in meters, whether it is a
 * sheet that does not close (`open`), and where it stands (`matrix`, a
 * column-major 4×4, its translation in meters). A body of curves and
 * points (terrain contours, survey points) is detached wires and point
 * marks, open, with `sources` naming the IFC entity each wire edge and
 * point came from.
 *
 * @since 2026-Q4
 * @stability experimental
 * @experimental — stable-by target: 2027-Q2
 */
export type IfcBody = IfcBodyImpl;

/**
 * One building element read from an IFC file: its `GlobalId`, its IFC
 * class (`IfcWall`), its name, its bodies, and the openings and clippings
 * cut in it (`cuts.made`) or left uncut because the Boolean refused them
 * (`cuts.refused`).
 *
 * @since 2026-Q4
 * @stability experimental
 * @experimental — stable-by target: 2027-Q2
 */
export type IfcElement = IfcElementImpl;

/**
 * What the reader found: elements, body items by kind, openings and
 * clippings, and the items it did not read, by entity and reason.
 *
 * @since 2026-Q4
 * @stability experimental
 * @experimental — stable-by target: 2027-Q2
 */
export type IfcStats = IfcStatsImpl;

/**
 * Which elements `readIfc` builds, chosen before any is built: by class
 * (`IfcWall` also takes `IfcWallStandardCase`), by GlobalId, by the
 * story, space, building, site or whole element it stands in (GlobalId
 * or name), by a box in model meters, and by a test of the caller's own.
 * Each criterion given must hold. The box test reads an element's body
 * box from the file before the build; it never leaves out an element the
 * box reaches, and a body swept along a path is always kept. An opening
 * in a chosen element is cut whether or not openings are chosen.
 * Elements not chosen are counted in `stats.unselected` and are not in
 * `elements`.
 *
 * @since 2026-Q4
 * @stability experimental
 * @experimental — stable-by target: 2027-Q2
 */
export type IfcSelect = IfcSelectImpl;

/**
 * What a `where` test in `IfcSelect` is shown of an element: its
 * GlobalId, class and name, and where it stands, nearest first.
 *
 * @since 2026-Q4
 * @stability experimental
 * @experimental — stable-by target: 2027-Q2
 */
export type IfcSelectCandidate = IfcSelectCandidateImpl;

/**
 * A place an element stands in, as an `IfcSelectCandidate` shows it.
 *
 * @since 2026-Q4
 * @stability experimental
 * @experimental — stable-by target: 2027-Q2
 */
export type IfcSelectPlace = IfcSelectPlaceImpl;

/**
 * Where the model stands on the earth, as the file states it
 * (`document.georeference()`): its map conversion to a projected
 * coordinate system, that system, the site's latitude, longitude and
 * elevation, and the model context's world coordinate system and true
 * north. None of it is applied to the bodies, which stay in the model's
 * own coordinates.
 *
 * @since 2026-Q4
 * @stability experimental
 * @experimental — stable-by target: 2027-Q2
 */
export type IfcGeoreference = IfcGeoreferenceImpl;

/**
 * An `IfcMapConversion` as `IfcGeoreference` gives it: the eastings,
 * northings and height of the model's origin, the map direction of its
 * x axis, and its scale.
 *
 * @since 2026-Q4
 * @stability experimental
 * @experimental — stable-by target: 2027-Q2
 */
export type IfcMapConversionInfo = IfcMapConversionInfoImpl;

/**
 * The projected coordinate system a map conversion targets: its name
 * (often an EPSG code), datums, projection, zone and map unit.
 *
 * @since 2026-Q4
 * @stability experimental
 * @experimental — stable-by target: 2027-Q2
 */
export type IfcCrsInfo = IfcCrsInfoImpl;

/**
 * What the openings and clippings came to: cut, missed (the cutting solid
 * did not reach the body), refused by reason, and the time they took.
 *
 * @since 2026-Q4
 * @stability experimental
 * @experimental — stable-by target: 2027-Q2
 */
export type IfcCutStats = IfcCutStatsImpl;

/**
 * What `readIfc` read (`ok`, with the elements, the file's schema, unit
 * and precision, what was read and cut, and a ledger of what was kept,
 * changed and left out), or why nothing was built (`code`, `message`).
 *
 * @since 2026-Q4
 * @stability experimental
 * @experimental — stable-by target: 2027-Q2
 */
export type IfcReadResult = IfcBodiesResultImpl;

/**
 * The source document of an IFC file: every entity in the file and its
 * header, read-only, so an import loses nothing the kernel's bodies do
 * not hold. `entity(n)`, `byGlobalId(g)`, `ofType(t)` and
 * `referencedBy(n)` reach the raw graph; `propertySets(g)`,
 * `quantities(g)`, `materials(g)`, `typeOf(g)`, `containedIn(g)` and
 * `classifications(g)` follow IFC's relationships for one element and
 * return plain values. `toPart21()` writes the entities back out, the
 * same entities, numbers and values. The document does not keep the
 * file's bytes: whitespace, comments, entity order and each number's
 * exact spelling are not kept, and an application that needs the bytes
 * keeps the ones it read.
 *
 * @since 2026-Q4
 * @stability experimental
 * @experimental — stable-by target: 2027-Q2
 */
export type IfcDocument = IfcDocumentImpl;

/**
 * One entity of the file: its number (the `n` of `#n=`), its type as the file
 * writes it (`IFCWALL`), and its attributes by position; a complex
 * instance also has its partial types in `parts`.
 *
 * @since 2026-Q4
 * @stability experimental
 * @experimental — stable-by target: 2027-Q2
 */
export type IfcEntity = IfcEntityImpl;

/**
 * A value in an entity as the file states it: null (`$`), derived (`*`),
 * a reference by entity number, a string, a number (`int` when written
 * as an integer), an enumeration, a binary, a typed value or a list,
 * each tagged by `k`.
 *
 * @since 2026-Q4
 * @stability experimental
 * @experimental — stable-by target: 2027-Q2
 */
export type IfcValue = IfcValueImpl;

/**
 * The file's header: description, name, time stamp, author,
 * organization, preprocessor, originating system, authorization and
 * schemas as plain strings, and every header entry as parsed.
 *
 * @since 2026-Q4
 * @stability experimental
 * @experimental — stable-by target: 2027-Q2
 */
export type IfcHeader = IfcHeaderImpl;

/**
 * A value as plain JSON, as the lookup functions return it: a number, a
 * string, a boolean, null, a list, or `{ entity }` for a reference.
 *
 * @since 2026-Q4
 * @stability experimental
 * @experimental — stable-by target: 2027-Q2
 */
export type IfcPlainValue = IfcPlainValueImpl;

/**
 * One property of a property set: its name, kind and value, the measure
 * a single value is written in, and the entity it came from.
 *
 * @since 2026-Q4
 * @stability experimental
 * @experimental — stable-by target: 2027-Q2
 */
export type IfcProperty = IfcPropertyImpl;

/**
 * One property set of an element or of its type (`source`), with its
 * properties.
 *
 * @since 2026-Q4
 * @stability experimental
 * @experimental — stable-by target: 2027-Q2
 */
export type IfcPropertySetInfo = IfcPropertySetInfoImpl;

/**
 * One quantity of a quantity set: its name, kind (length, area,
 * volume, …) and value, in the file's units.
 *
 * @since 2026-Q4
 * @stability experimental
 * @experimental — stable-by target: 2027-Q2
 */
export type IfcQuantity = IfcQuantityImpl;

/**
 * One quantity set (`IfcElementQuantity`) of an element or of its type.
 *
 * @since 2026-Q4
 * @stability experimental
 * @experimental — stable-by target: 2027-Q2
 */
export type IfcQuantitySetInfo = IfcQuantitySetInfoImpl;

/**
 * One material in a material association, with the layer thickness,
 * constituent fraction or profile the association gives it.
 *
 * @since 2026-Q4
 * @stability experimental
 * @experimental — stable-by target: 2027-Q2
 */
export type IfcMaterialItem = IfcMaterialItemImpl;

/**
 * One material association of an element or of its type: a material,
 * a list, a layer set, a profile set or a constituent set.
 *
 * @since 2026-Q4
 * @stability experimental
 * @experimental — stable-by target: 2027-Q2
 */
export type IfcMaterialInfo = IfcMaterialInfoImpl;

/**
 * An entity with a GlobalId: its GlobalId, class, name and number.
 *
 * @since 2026-Q4
 * @stability experimental
 * @experimental — stable-by target: 2027-Q2
 */
export type IfcRootInfo = IfcRootInfoImpl;

/**
 * One step from an element toward the project: what it is contained in
 * or part of, and how (`via`).
 *
 * @since 2026-Q4
 * @stability experimental
 * @experimental — stable-by target: 2027-Q2
 */
export type IfcPlace = IfcPlaceImpl;

/**
 * One classification reference of an element or of its type: its code,
 * name, location and system.
 *
 * @since 2026-Q4
 * @stability experimental
 * @experimental — stable-by target: 2027-Q2
 */
export type IfcClassificationInfo = IfcClassificationInfoImpl;

/**
 * How `readIfc` reads: `document: false` reads the bodies alone; `select`
 * builds only the elements it chooses (see `IfcSelect`). For a long read,
 * `signal` stops it between steps (the promise rejects with the signal's
 * reason); `onProgress` hears where it stands (stages `'parse'`,
 * `'build'`, `'sweep'`, `'cut'`), at most about every 100 ms and whenever
 * a stage ends; `onBody` gets each body with its element as soon as the
 * element is final (built and its openings cut), before the read ends.
 * Given any of these three, the read gives the event loop a turn about
 * every 16 ms. `workers` runs the read on a worker (see `Workers`).
 * The result is the same with or without them.
 *
 * @since 2026-Q4
 * @stability experimental
 * @experimental — stable-by target: 2027-Q2
 */
export type IfcReadOptions = IfcReadOptionsImpl;

/**
 * Read an IFC file (IFC2X3, IFC4, IFC4X3; the ISO 10303-21 encoding) into
 * kernel bodies, one or more per building element. Extruded profiles come
 * in as exact solids (a circle extruded is a cylinder), faceted B-reps and
 * surface models as their flat faces, and each opening and clipping is
 * cut with the kernel's Boolean. What the reader does not read is left
 * out and counted with a reason; it is never approximated. Every element
 * with a shape is in `elements`, with no bodies and its reasons where
 * none was read.
 *
 * The result's `document` holds every other entity of the file
 * (property sets, materials, types, spatial structure …), joined to the
 * elements by GlobalId. `{ document: false }` reads the bodies alone.
 * `{ select }` builds only the elements it chooses (see `IfcSelect`);
 * the document is still the whole file.
 *
 * It loads the kernel's lazily loaded parts first (`loadKernel`), so a
 * read never finds an operation still loading.
 *
 * @since 2026-Q4
 * @stability experimental
 * @experimental — stable-by target: 2027-Q2
 */
export async function readIfc(bytes: Uint8Array, options: IfcReadOptions = {}): Promise<IfcReadResult> {
    await loadKernel();
    if (options.workers) return readOnWorker(options.workers, 'ifc', bytes, options, [IFC_DOCUMENT_CODEC], IFC_SPREAD);
    return readIfcBodies(bytes, options);
}

/**
 * An IFC read spread over workers: every share parses the file, the first
 * alone keeps its document; the shares' elements join in the file's order.
 */
const IFC_SPREAD: ReadSpread<IfcReadResult> = {
    optionsFor: (index, options) => (index === 0 ? options : { ...options, document: false }),
    partOf: (result) => {
        const part = (result as { part?: IfcSharePart }).part;
        return part && { built: part.built, cuts: part.cuts, sweepRefused: part.sweepRefused };
    },
    join: (results) => {
        const [first, ...rest] = results as (IfcReadResult & { part?: IfcSharePart })[];
        if (!first.ok || !first.part) return first;
        const elements = [first, ...rest].flatMap((r) => (r.ok && r.part ? r.part.elements : [])).sort((a, b) => a[0] - b[0]).map(([, e]) => e);
        const { part: _, ...result } = first;
        return { ...result, elements };
    },
};

/** An IFC document crosses from a worker as its parts. */
const IFC_DOCUMENT_CODEC = {
    tag: 'IfcDocument',
    is: (v: unknown) => v instanceof IfcDocumentClass,
    toParts: (v: unknown) => (v as IfcDocumentClass).toParts(),
    fromParts: (parts: unknown) => new IfcDocumentClass(parts as IfcDocumentParts),
};

/**
 * Serve `readIfc` on a worker (see `Workers`).
 * Run in a worker script, it answers the reads the `readIfc` settings'
 * `workers` send it: one script, `serveIfcReads()` and nothing else, and
 * `workers: { count, create: () => new Worker(url, { type: 'module' }) }`
 * on the page, `url` the script's own (your bundler resolves it).
 * It loads the kernel first. `scope` is where it listens and answers:
 * the worker's own global scope unless given (a Node `worker_threads`
 * worker passes one around its `parentPort`).
 *
 * @since 2026-Q4
 * @stability experimental
 * @experimental — stable-by target: 2027-Q2
 */
export function serveIfcReads(scope: ReadWorkerScopeImpl = globalThis as unknown as ReadWorkerScopeImpl): void {
    serveReadsOn(scope, { ifc: (bytes, options, share) => readIfcBodies(bytes, options, share) }, [IFC_DOCUMENT_CODEC]);
}

/**
 * Workers a call may share its work with (the `workers` setting of the
 * readers and of `paperFit`): `create` makes a worker whose script calls
 * the package's server (`serveStlReads`, `servePaperFits` and their kin),
 * and `count` is how many it may make. A read keeps the page live through
 * the whole read, parse included, and a cancel ends the workers at once.
 * An IFC read is spread over up to `count` workers, each parsing the file
 * and building and cutting its share of the elements; a STEP or STL read
 * runs on one; `paperFit` shares its chart fits among all of them. Every
 * other option must cross to the worker, so a function among them (an
 * `IfcSelect`'s `where`) is refused there.
 *
 * @since 2026-Q4
 * @stability experimental
 * @experimental — stable-by target: 2027-Q2
 */
export type Workers = ReadWorkersImpl;

/**
 * What a call needs of a worker: a browser `Worker` is one.
 *
 * @since 2026-Q4
 * @stability experimental
 * @experimental — stable-by target: 2027-Q2
 */
export type WorkerLike = ReadWorkerLikeImpl;

/**
 * Where a worker's server listens and answers (`serveStepReads`,
 * `servePaperFits` and their kin): a worker's global scope is one.
 *
 * @since 2026-Q4
 * @stability experimental
 * @experimental — stable-by target: 2027-Q2
 */
export type WorkerScope = ReadWorkerScopeImpl;

/**
 * The earlier name of `Workers`.
 *
 * @deprecated Use `Workers`; this name goes in 0.2.0.
 * @since 2026-Q4
 * @stability experimental
 * @experimental — stable-by target: 2027-Q2
 */
export type ReadWorkers = Workers;

/**
 * The earlier name of `WorkerLike`.
 *
 * @deprecated Use `WorkerLike`; this name goes in 0.2.0.
 * @since 2026-Q4
 * @stability experimental
 * @experimental — stable-by target: 2027-Q2
 */
export type ReadWorkerLike = WorkerLike;

/**
 * The earlier name of `WorkerScope`.
 *
 * @deprecated Use `WorkerScope`; this name goes in 0.2.0.
 * @since 2026-Q4
 * @stability experimental
 * @experimental — stable-by target: 2027-Q2
 */
export type ReadWorkerScope = WorkerScope;


/**
 * What `readIfcDocument` read: `ok` with the document, or `unreadable`
 * with why the bytes are not an ISO 10303-21 file.
 *
 * @since 2026-Q4
 * @stability experimental
 * @experimental — stable-by target: 2027-Q2
 */
export type IfcDocumentResult = IfcDocumentResultImpl;

/**
 * Read an IFC file's source document alone (every entity and the header;
 * see `IfcDocument`), building no geometry: for an application that
 * wants the file's data, or reads the bodies another way.
 *
 * @since 2026-Q4
 * @stability experimental
 * @experimental — stable-by target: 2027-Q2
 */
export function readIfcDocument(bytes: Uint8Array): IfcDocumentResult {
    return readIfcDocumentImpl(bytes);
}
