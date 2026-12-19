/**
 * An IFC file as kernel bodies, one or more per building element: the
 * reader (`ifcReader.ts`), the import oracle at the file's precision, the
 * builder, and then each opening and clipping cut with the kernel's
 * exact Boolean. A cut the Boolean refuses leaves the element uncut and
 * is reported, with the Boolean's reason; nothing is approximated.
 * @internal
 */
import { loadExactBooleanEngine, meshDifference, meshIntersection, meshUnion, type BooleanResult } from '@commonplace-technologies/kernel/step-support';
import { emptyRefitReport } from '@commonplace-technologies/kernel/step-support';
import { meshUnionOfParts, shellsHaveAnyOverlap, splitDisjointShells } from '@commonplace-technologies/kernel/step-support';
import type { HalfEdgeMesh } from '@commonplace-technologies/kernel/step-support';
import type { CurveSet } from './ifcSweptDisk';
import type { SweptDiskMemo } from './ifcSweptDiskBuild';
import { buildCheckedThreeDm, buildCheckedThreeDmStreamed, checkedFromBuilt, loadShellEvaluator } from '@commonplace-technologies/kernel/step-support';
import type { ReadShare } from '@commonplace-technologies/kernel/step-support';
import { ReadTicker, type ReadControl } from '@commonplace-technologies/kernel/step-support';
import { METERS_PER_UNIT, type ImportDefinition, type ImportIR } from '@commonplace-technologies/kernel/step-support';
import type { BuiltDefinition } from '@commonplace-technologies/kernel/step-support';
import type { LedgerEntry } from '@commonplace-technologies/kernel/step-support';
import { readStepFile } from '@commonplace-technologies/kernel/step-support';
import { IfcDocument } from './ifcDocument';
import { checkElements } from './ifcElementChecks';
import { readIfcFile, type IfcStats } from './ifcReader';
import type { IfcSelect } from './ifcSelect';
import type { LengthUnit } from '@commonplace-technologies/kernel/step-support';
import type { Body, PlacedModel } from '@commonplace-technologies/kernel/step-support';
import { modelOf } from '@commonplace-technologies/kernel/step-support';
import type { Refusal } from '@commonplace-technologies/kernel/step-support';
import { refusalFields } from '@commonplace-technologies/kernel/step-support';
import type { Writable } from '@commonplace-technologies/kernel/step-support';
import { say, sentences } from '@commonplace-technologies/kernel/step-support';

/**
 * How to read: `document: false` reads the bodies alone; `select` builds
 * only the elements it chooses (see `IfcSelect`).
 * @internal
 */
export interface IfcReadOptions extends ReadControl {
    /** Whether to keep the source document in the result. `false` reads the bodies alone. */
    readonly document?: boolean;
    /** Which elements to build. Every element when left out. */
    readonly select?: IfcSelect;
    /**
     * Each body, with its element, once the element is final (built, its
     * swept disks joined, its openings cut), before the read ends. The
     * element is the one the result lists.
     */
    readonly onBody?: (body: IfcBody, element: IfcElement) => void;
}

/**
 * One body of an element: a model in meters (and, until 0.3.0, its mesh), and where it stands (a
 * column-major 4×4 matrix, its translation in meters). `open` when it is
 * a sheet that does not close.
 * @internal
 */
export interface IfcBody extends Body, PlacedModel {
    /** The body's id. */
    readonly id: string;
    /** True when the body is a sheet that does not close. */
    readonly open: boolean;
    /** Where the body stands: a column-major 4×4 matrix, its translation in meters. */
    readonly matrix: readonly number[];
    /**
     * A body of curves and points (`IfcGeometricSet`, `IfcGeometricCurveSet`):
     * the number of the IFC entity each wire edge (by one of its half-edge
     * ids) and each point mark (by vertex id) came from.
     */
    readonly sources?: Record<string, number>;
}

/**
 * One building element read: its IFC identity and class, its name, its
 * number in the file (`entity`), and its bodies. `cuts` counts the
 * openings and clippings made in it, and those the Boolean refused (the
 * body is then uncut there). `refused` says why parts of its body were
 * not read or not built; an element none of whose body was read is here
 * with no bodies and its reasons.
 * @internal
 */
export interface IfcElement {
    /** The element's GlobalId. */
    readonly globalId: string;
    /** The element's IFC class, as the schema spells it (`IfcWall`). */
    readonly ifcClass: string;
    /** The element's name. */
    readonly name: string;
    /** The element's number in the file (the `n` of `#n=`). */
    readonly entity: number;
    /** The element's bodies. Empty when none of its body could be read. */
    readonly bodies: readonly IfcBody[];
    /** The openings and clippings cut in the element. */
    readonly cuts: {
        /** Cuts made. */
        readonly made: number;
        /** Cuts the Boolean refused. The body is left uncut there. */
        readonly refused: number;
    };
    /** Why parts of the element's body were not read or not built. */
    readonly refused: readonly string[];
}

/**
 * What the cuts came to, over the whole file.
 * @internal
 */
export interface IfcCutStats {
    /** Cuts made. */
    readonly made: number;
    /** Cutting solids that did not reach the body (nothing to cut). */
    readonly missed: number;
    /** Refused, by the Boolean's reason (or the reason the cutter was not built). */
    readonly refused: Record<string, number>;
    /** Results the exact engine did not make (the BSP engine's, re-fitted). */
    readonly bsp: number;
    /** The time the cuts took, in milliseconds. */
    readonly milliseconds: number;
}

/**
 * What {@link readIfcBodies} read, or why nothing was built. `ledger`
 * says, in sentences, what was kept, changed and left out.
 * @internal
 */
export type IfcBodiesResult =
    | {
        /** The file was read. */
        readonly ok: true;
        /** The schema the file names (`IFC4`). */
        readonly schema: string;
        /** The building elements read, each with its bodies. */
        readonly elements: readonly IfcElement[];
        /** The file's length unit. */
        readonly unit: LengthUnit;
        /** The file's stated precision, in `unit`, or 0 when it states none. */
        readonly precision: number;
        /** What the reader found and did, by kind. */
        readonly stats: IfcStats;
        /** What the openings and clippings came to, over the whole file. */
        readonly cuts: IfcCutStats;
        /** The import ledger: what reading kept, changed or left out of the file. */
        readonly ledger: readonly LedgerEntry[];
        /** Every entity of the file and its header, read-only (absent when the read was asked not to keep it). */
        readonly document?: IfcDocument;
    }
    | {
          ok: false;
          /** Why: its code and the sentence a host may show. */
          readonly error: Refusal<'unreadable' | 'rejected'>;
          /** The same code as `error.code`. @deprecated Read `error.code`; this field goes in 0.2.0. */
          readonly code: 'unreadable' | 'rejected';
          /** The same sentence as `error.message`. @deprecated Read `error.message`; this field goes in 0.2.0. */
          readonly message: string;
          /** The import ledger up to where reading stopped. */
          ledger: LedgerEntry[];
      };

/**
 * The file read into the import IR, and its document. Not in the async
 * function itself: a local there lives across each await, and the parsed
 * file (its text and every entity parsed for the document) would stay in
 * memory through the whole build.
 */
function parse(bytes: Uint8Array, withDocument: boolean, select?: IfcSelect): { read: ReturnType<typeof readIfcFile>; document?: IfcDocument } {
    const file = readStepFile(new TextDecoder().decode(bytes), { keep: false });
    const read = readIfcFile(file, select);
    return withDocument ? { read, document: new IfcDocument(file) } : { read };
}

/**
 * Lets each definition's geometry go once its body is built: a large
 * file's IR and its meshes are then not both whole at once. The oracle's
 * copies of a definition and the reader's own are emptied alike.
 */
function release(ir: ImportIR): (input: ImportDefinition) => void {
    const byId = new Map(ir.definitions.map((d) => [d.id, d]));
    const empty = (d: ImportDefinition | undefined) => {
        if (!d) return;
        d.faces = [];
        delete d.shells;
        delete d.surfaces;
    };
    return (input) => { empty(input); empty(byId.get(input.id)); byId.delete(input.id); };
}

/**
 * `host` less a cutter of several overlapping shells, cut by each shell in
 * turn with the exact Boolean: the result, as one Boolean's would be
 * (`disjoint` when every shell misses), or null when the cutter is one
 * shell, its shells do not overlap, or any cut is refused or comes out
 * of the BSP fallback (the caller then cuts by the whole cutter).
 */
function cutEachShell(host: HalfEdgeMesh, cutter: HalfEdgeMesh, refitReport: ReturnType<typeof emptyRefitReport>): BooleanResult | null {
    if (!shellsHaveAnyOverlap(cutter)) return null;
    const pieces = splitDisjointShells(cutter);
    if (pieces.length < 2) return null;
    let mesh = host, made = false;
    for (const piece of pieces) {
        const r = meshDifference(mesh, piece, { exactFirst: true, refitCurvedFaces: true, refitReport });
        if (!r.ok) {
            if (r.reason === 'disjoint') continue;
            return null;
        }
        if (r.engine?.used === 'bsp' || r.engine?.used === 'refitted') return null;
        mesh = r.mesh;
        made = true;
    }
    if (!made) return meshDifference(host, pieces[0], { exactFirst: true, refitCurvedFaces: true, refitReport });
    return { ok: true, mesh };
}

/**
 * The streamed build's hand-over for `readIfcBodies`: an element none of
 * whose definitions is cut, cuts, or takes a swept disk is final once each
 * of its definitions is built, and goes to `onBody` then, recorded in
 * `early` (by its index) for the result to list as it is.
 */
function handOverBuilt(
    kept: ImportIR | undefined, elements: ReturnType<typeof readIfcFile>['elements'], cuts: ReturnType<typeof readIfcFile>['cuts'],
    sweeps: ReturnType<typeof readIfcFile>['sweeps'], early: Map<number, IfcElement>, onBody: IfcReadOptions['onBody'],
): (b: BuiltDefinition) => void {
    if (!kept || !onBody) return () => {};
    const busy = new Set([...cuts.flatMap((c) => [c.host, c.cutter]), ...sweeps.map((s) => s.id)]);
    const scale = METERS_PER_UNIT[kept.units.unit];
    const placed = new Map<string, number[]>();
    for (const inst of kept.instances) {
        const m = [...inst.transform];
        m[12] *= scale; m[13] *= scale; m[14] *= scale;
        placed.set(inst.definition, m);
    }
    const waiting = new Map<string, number[]>();
    for (const [i, el] of elements.entries()) {
        if (!el.definitions.length || el.definitions.some((id) => busy.has(id))) continue;
        for (const id of el.definitions) waiting.set(id, [...(waiting.get(id) ?? []), i]);
    }
    const built = new Map<string, BuiltDefinition>();
    return (b) => {
        if (!b.mesh) return;
        built.set(b.id, b);
        for (const i of waiting.get(b.id) ?? []) {
            const el = elements[i];
            if (early.has(i) || !el.definitions.every((id) => built.has(id))) continue;
            const bodies = el.definitions.map((id): IfcBody => ({
                id, model: modelOf(built.get(id)!.mesh!), mesh: built.get(id)!.mesh!, open: built.get(id)!.open === true, matrix: placed.get(id) ?? [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1],
            }));
            const e: IfcElement = { globalId: el.globalId, ifcClass: el.ifcClass, name: el.name, entity: el.step, bodies, cuts: { made: 0, refused: 0 }, refused: [...el.refused] };
            early.set(i, e);
            for (const body of e.bodies) onBody(body, e);
        }
    };
}

/**
 * What one worker's share of a read spread over several came to: its
 * elements (by their place in the file's list), what it built (meshes
 * left out), its cuts, and the swept disks it refused. The first share
 * adds the others' to its ledger, cuts and counts; the asker joins the
 * elements.
 * @internal
 */
export interface IfcSharePart {
    elements: [number, IfcElement][];
    built: Omit<BuiltDefinition, 'mesh'>[];
    cuts: IfcCutStats;
    sweepRefused: Record<string, number>;
}

/**
 * The share each definition and element goes to when a read is spread
 * over `of` workers: definitions an element joins, or an opening joins
 * to its host, go together (a host is cut where its openings are built),
 * each such group to the share with the least work so far, heaviest
 * first. Every worker parses the same file and so splits it alike.
 */
function shareOf(read: ReturnType<typeof readIfcFile>, of: number): { definition: (id: string) => number; element: number[] } {
    const parent = new Map<string, string>();
    const find = (a: string): string => {
        let r = a;
        while (parent.get(r) !== undefined && parent.get(r) !== r) r = parent.get(r)!;
        parent.set(a, r);
        return r;
    };
    const join = (a: string, b: string) => { const ra = find(a), rb = find(b); if (ra !== rb) parent.set(rb, ra); };
    for (const d of read.ir.definitions) find(d.id);
    for (const el of read.elements) for (const id of el.definitions.slice(1)) join(el.definitions[0], id);
    for (const c of read.cuts) join(c.host, c.cutter);
    const weight = new Map<string, number>();
    const add = (id: string, w: number) => { const r = find(id); weight.set(r, (weight.get(r) ?? 0) + w); };
    for (const d of read.ir.definitions) add(d.id, 1 + d.faces.length + (d.shells ?? []).reduce((n, sh) => n + sh.faces.length, 0));
    for (const c of read.cuts) add(c.host, 200);
    for (const sw of read.sweeps) add(sw.id, 100);
    const load = new Array<number>(of).fill(0);
    const group = new Map<string, number>();
    for (const [r, w] of [...weight].sort((a, b) => b[1] - a[1])) {
        const k = load.indexOf(Math.min(...load));
        group.set(r, k);
        load[k] += w;
    }
    const definition = (id: string) => group.get(find(id)) ?? 0;
    return { definition, element: read.elements.map((el) => (el.definitions.length ? definition(el.definitions[0]) : 0)) };
}

/**
 * Read an IFC file into kernel bodies (see the module comment). `share`
 * reads one worker's share of a read spread over several (see
 * {@link IfcSharePart}).
 * @internal
 */
export async function readIfcBodies(bytes: Uint8Array, options: IfcReadOptions = {}, share?: ReadShare): Promise<IfcBodiesResult & { part?: IfcSharePart }> {
    const control = options.signal || options.onProgress || options.onBody || share ? options : undefined;
    const ticker = new ReadTicker(control);
    if (control) await ticker.step('parse', 0, 1);
    let read;
    let document: IfcDocument | undefined;
    try {
        ({ read, document } = parse(bytes, options.document !== false, options.select));
    } catch (e) {
        const message = e instanceof Error ? e.message.split('\n')[0] : String(e);
        return { ok: false, ...refusalFields('unreadable', message), ledger: [] };
    }
    if (control) await ticker.step('parse', 1, 1);
    const split = share ? shareOf(read, share.of) : undefined;
    const mine = (id: string) => !split || split.definition(id) === share!.index;
    const { ir, absoluteTolerance, stats } = read;
    const places = read.elements.map((_, i) => i).filter((i) => !split || split.element[i] === share!.index);
    const elements = places.map((i) => read.elements[i]);
    const cuts = read.cuts.filter((c) => mine(c.host));
    const sweeps = read.sweeps.filter((sw) => mine(sw.id));
    const sweptBefore = { ...stats.refused };
    const unit = ir.units.unit;
    if (!ir.definitions.length && !read.sweeps.length) {
        // Nothing to build: the counts say why (no element with a body, or none the reader reads).
        const ledger: LedgerEntry[] = [...(ir.ledger ?? []).map((e) => ({ ...e, stage: 'adapter' as const })), ...ir.notLoaded.map((n) => ({ stage: 'adapter' as const, effect: 'lost' as const, subject: n.what, count: n.count, reversible: 'from-source' as const, detail: sentences(say('ledger.read.not-read')) }))];
        const bare = elements.map((el): IfcElement => ({ globalId: el.globalId, ifcClass: el.ifcClass, name: el.name, entity: el.step, bodies: [], cuts: { made: 0, refused: 0 }, refused: el.refused }));
        const noCuts = { made: 0, missed: 0, refused: {}, bsp: 0, milliseconds: 0 };
        const part = share ? { part: { elements: bare.map((e, i): [number, IfcElement] => [places[i], e]), built: [], cuts: noCuts, sweepRefused: {} } } : {};
        return { ok: true, schema: read.schema, elements: bare, unit, precision: absoluteTolerance, stats, cuts: noCuts, ledger, ...(document ? { document } : {}), ...part };
    }
    if (ir.definitions.some((d) => d.shells?.length)) await loadShellEvaluator();
    // Swept disks alone leave the IR empty: nothing for the oracle to check or the builder to build.
    // Elements handed over as soon as their bodies are built (no cut, swept disk or cutter among them).
    const early = new Map<number, IfcElement>();
    const { oracle, failedChecks } = ir.definitions.length ? checkElements(ir, absoluteTolerance) : { oracle: undefined, failedChecks: new Map<string, string>() };
    // With a read control, built one definition at a time: the read gives the page turns and stops between them.
    const checked = !oracle
        // Without an oracle (swept bodies and wires alone) the reader's own ledger still stands.
        ? { kept: failedChecks.size ? { ...ir, definitions: [] } : ir, built: [], ledger: (ir.ledger ?? []).map((e): LedgerEntry => ({ ...e, stage: 'adapter' })) }
        : control
            ? await buildCheckedThreeDmStreamed(oracle, ticker, handOverBuilt(oracle.kept, elements, cuts, sweeps, early, options.onBody), {
                objects: 'IFC body items', built: release(ir),
                share: share && { builds: (d) => mine(d.id), largest: async (m) => (await share.exchange('largest', m)) as number },
            })
            : buildCheckedThreeDm(oracle, { objects: 'IFC body items', built: release(ir) });
    if (!checked.kept) {
        return { ok: false, ...refusalFields('rejected', checked.ledger.map((e) => e.detail).join(' ')), ledger: checked.ledger };
    }
    const kept = checked.kept;
    const meshes = new Map<string, { mesh: HalfEdgeMesh; open: boolean }>();
    const notBuilt = new Map<string, string>(failedChecks);
    for (const b of checked.built ?? []) {
        if (b.status === 'built' && b.mesh) meshes.set(b.id, { mesh: b.mesh, open: b.open === true });
        else notBuilt.set(b.id, `not built (${b.reason ?? 'refused'}${b.detail ? `: ${b.detail}` : ''})`);
    }

    // Swept disks, swept by the kernel and joined to what the IR built for the same definition.
    const sweptRefused = new Map<string, string[]>();
    const sweptPlaced = new Map<string, number[]>();
    const wires = new Map<string, { mesh: HalfEdgeMesh; sources: Record<string, number> }>();
    if (sweeps.length) {
        // A hollow disk is cut, and a ring's two halves joined, by the exact Boolean.
        await loadExactBooleanEngine();
        const { buildSweptDisks } = await import('./ifcSweptDiskBuild');
        const builtDisks: SweptDiskMemo = new Map();
        for (const [i, s] of sweeps.entries()) {
            if (control) await ticker.step('sweep', i, sweeps.length);
            // Curves and points come in as a body of wires of their own beside the solids.
            const sets = s.disks.filter((d): d is CurveSet => 'wires' in d);
            if (sets.length) {
                const { buildCurveSets } = await import('./ifcCurveSetBuild');
                const drawn = await buildCurveSets(sets, METERS_PER_UNIT[unit]);
                if (drawn.refused.length) sweptRefused.set(s.id, [...(sweptRefused.get(s.id) ?? []), ...drawn.refused]);
                if (drawn.mesh) { wires.set(s.id, { mesh: drawn.mesh, sources: drawn.sources }); notBuilt.delete(s.id); }
                if (!meshes.has(s.id)) sweptPlaced.set(s.id, s.transform);
            }
            const solids = s.disks.filter((d) => !('wires' in d)) as Exclude<(typeof s.disks)[number], CurveSet>[];
            if (!solids.length) continue;
            const made = await buildSweptDisks(solids, METERS_PER_UNIT[unit], builtDisks);
            if (made.refused.length) {
                sweptRefused.set(s.id, made.refused);
                for (const why of made.refused) stats.refused[why] = (stats.refused[why] ?? 0) + 1;
            }
            if (!made.mesh) continue;
            const had = meshes.get(s.id);
            meshes.set(s.id, { mesh: had ? meshUnionOfParts(had.mesh, [made.mesh]) : made.mesh, open: had?.open ?? false });
            notBuilt.delete(s.id);
            if (!had) sweptPlaced.set(s.id, s.transform);
        }
        ticker.progress('sweep', sweeps.length, sweeps.length);
    }

    // Each opening and clipping, cut by `cutOne` (the order is below).
    const cutStats: Writable<IfcCutStats> = { made: 0, missed: 0, refused: {}, bsp: 0, milliseconds: 0 };
    const perHost = new Map<string, { made: number; refused: number }>();
    if (cuts.length) await loadExactBooleanEngine();
    const t0 = Date.now();
    // A difference whose result would touch itself only along an edge (two clippings meeting at a corner of
    // the body, one cut after the other): held, and its cutter joined to the host's next difference, since
    // A − B − C = A − (B ∪ C) and the later cut takes the pinch away. `later` counts each host's differences to come.
    const later = new Map<string, number>();
    for (const c of cuts) if (!c.op) later.set(c.host, (later.get(c.host) ?? 0) + 1);
    const held = new Map<string, { mesh: HalfEdgeMesh; count: number }>();
    const cutOne = (c: (typeof cuts)[number]): void => {
        const tally = perHost.get(c.host) ?? { made: 0, refused: 0 };
        perHost.set(c.host, tally);
        const host = meshes.get(c.host), cutter = meshes.get(c.cutter);
        const refuse = (why: string, n = 1) => { cutStats.refused[why] = (cutStats.refused[why] ?? 0) + n; tally.refused += n; };
        const pending = c.op ? undefined : held.get(c.host);
        if (!c.op) { later.set(c.host, later.get(c.host)! - 1); held.delete(c.host); }
        const dropHeld = () => { if (pending) refuse('non-manifold-result', pending.count); };
        if (!host) return; // the body itself was not built: reported by the build
        if (!cutter) { dropHeld(); refuse(`the ${c.kind}'s solid was not built`); return; }
        if (host.open) { dropHeld(); refuse('the body is not closed'); return; }
        if (cutter.open) { dropHeld(); refuse(`the ${c.kind}'s solid is not closed`); return; }
        const refitReport = emptyRefitReport();
        let operand = cutter.mesh, count = 1;
        if (pending) {
            const joined = meshUnion(pending.mesh, cutter.mesh, { exactFirst: true, refitCurvedFaces: true, refitReport });
            if (joined.ok) { operand = joined.mesh; count += pending.count; } else dropHeld();
        }
        let result;
        try {
            const boolean = c.op === 'union' ? meshUnion : c.op === 'intersection' ? meshIntersection : meshDifference;
            // An opening of several overlapping solids (a through box and its reveals): the exact Boolean
            // takes no operand whose shells overlap, so cut by each solid in turn, the opening counted once.
            result = (c.op ? null : cutEachShell(host.mesh, operand, refitReport))
                ?? boolean(host.mesh, operand, { exactFirst: true, refitCurvedFaces: true, refitReport });
        } catch (e) {
            refuse(`the Boolean failed (${e instanceof Error ? e.message.split('\n')[0] : String(e)})`, count);
            return;
        }
        if (!result.ok) {
            if (result.reason === 'disjoint') { cutStats.missed += count; return; }
            if (result.reason === 'non-manifold-result' && !c.op && later.get(c.host)! > 0) { held.set(c.host, { mesh: operand, count }); return; }
            refuse(result.reason, count);
            return;
        }
        if (result.engine?.used === 'bsp' || result.engine?.used === 'refitted') cutStats.bsp++;
        host.mesh = result.mesh;
        cutStats.made += count;
        tally.made += count;
    };
    const cutters = new Set(cuts.map((c) => c.cutter));
    const scale = METERS_PER_UNIT[kept.units.unit];
    const placed = new Map<string, number[]>();
    for (const [id, t] of sweptPlaced) {
        const m = [...t];
        m[12] *= scale; m[13] *= scale; m[14] *= scale;
        placed.set(id, m);
    }
    for (const inst of kept.instances) {
        const m = [...inst.transform];
        m[12] *= scale; m[13] *= scale; m[14] *= scale;
        placed.set(inst.definition, m);
    }
    const elementOf = (el: (typeof elements)[number]): IfcElement => {
        const bodies: IfcBody[] = [];
        const tally = { made: 0, refused: 0 };
        const refused = [...el.refused];
        for (const id of el.definitions) {
            const b = cutters.has(id) ? undefined : meshes.get(id);
            const t = perHost.get(id);
            if (t) { tally.made += t.made; tally.refused += t.refused; }
            const matrix = placed.get(id) ?? [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1];
            if (b) bodies.push({ id, model: modelOf(b.mesh), mesh: b.mesh, open: b.open, matrix });
            const w = wires.get(id);
            if (w) bodies.push({ id: `${id}.wires`, model: modelOf(w.mesh), mesh: w.mesh, open: true, matrix, sources: w.sources });
            if (!b && !w && !sweptRefused.has(id)) refused.push(notBuilt.get(id) ?? 'not built');
            refused.push(...(sweptRefused.get(id) ?? []));
        }
        return { globalId: el.globalId, ifcClass: el.ifcClass, name: el.name, entity: el.step, bodies, cuts: tally, refused };
    };

    // Cuts, host by host, in the order the file gives them. With a read control, the hosts are cut element by
    // element, and each element handed over once its own cuts are made (a host's cuts stay in file order; cuts on
    // different hosts do not touch), unless a cutter is itself cut, when every cut is made first.
    let out: IfcElement[];
    const hosts = new Set(cuts.map((c) => c.host));
    if (control && ![...cutters].some((id) => hosts.has(id))) {
        const byHost = new Map<string, typeof cuts>();
        for (const c of cuts) byHost.set(c.host, [...(byHost.get(c.host) ?? []), c]);
        let done = 0;
        const cutHost = async (id: string) => {
            for (const c of byHost.get(id) ?? []) { await ticker.step('cut', done++, cuts.length); cutOne(c); }
            byHost.delete(id);
        };
        out = [];
        for (const [i, el] of elements.entries()) {
            const handed = early.get(i);
            if (handed) { out.push(handed); continue; }
            for (const id of el.definitions) await cutHost(id);
            const e = elementOf(el);
            out.push(e);
            for (const b of e.bodies) options.onBody?.(b, e);
        }
        for (const id of [...byHost.keys()]) await cutHost(id);
        ticker.progress('cut', cuts.length, cuts.length);
    } else {
        for (const [i, c] of cuts.entries()) { if (control) await ticker.step('cut', i, cuts.length); cutOne(c); }
        if (control) ticker.progress('cut', cuts.length, cuts.length);
        out = elements.map((el, i) => early.get(i) ?? elementOf(el));
        for (const [i, e] of out.entries()) if (!early.has(i)) for (const b of e.bodies) options.onBody?.(b, e);
    }
    cutStats.milliseconds = Date.now() - t0;
    for (const c of cuts) meshes.delete(c.cutter);
    ticker.check();

    let ledger: LedgerEntry[] = [...checked.ledger];
    const checksLedger: LedgerEntry[] = failedChecks.size ? [{ stage: 'oracle', effect: 'lost', subject: 'IFC body items', count: failedChecks.size, reversible: 'from-source',
        detail: sentences(say('ledger.read.ifc-failed-checks')) }] : [];
    let part: IfcSharePart | undefined;
    if (share) {
        const sweepRefused: Record<string, number> = {};
        for (const [why, n] of Object.entries(stats.refused)) if (n !== (sweptBefore[why] ?? 0)) sweepRefused[why] = n - (sweptBefore[why] ?? 0);
        part = { elements: out.map((e, i): [number, IfcElement] => [places[i], e]), built: (checked.built ?? []).map(({ mesh: _, ...b }) => b), cuts: { ...cutStats }, sweepRefused };
        if (share.index === 0) {
            // The first share: the others' builds, cuts and refusals join its own, in the file's order, for the ledger.
            const others = (await share.exchange('parts', null)) as Omit<IfcSharePart, 'elements'>[];
            if (oracle) {
                const byId = new Map([part, ...others].flatMap((p) => p.built.map((b) => [b.id, b] as const)));
                const built = kept.definitions.map((d) => byId.get(d.id)).filter((b): b is BuiltDefinition => b !== undefined);
                ledger = checkedFromBuilt(oracle, kept, built, { objects: 'IFC body items' }).ledger;
            }
            for (const p of others) {
                cutStats.made += p.cuts.made; cutStats.missed += p.cuts.missed; cutStats.bsp += p.cuts.bsp;
                cutStats.milliseconds = Math.max(cutStats.milliseconds, p.cuts.milliseconds);
                for (const [why, n] of Object.entries(p.cuts.refused)) cutStats.refused[why] = (cutStats.refused[why] ?? 0) + n;
                for (const [why, n] of Object.entries(p.sweepRefused)) stats.refused[why] = (stats.refused[why] ?? 0) + n;
            }
        }
    }
    if (cutStats.made) ledger.push({ stage: 'build', effect: 'kept', subject: 'openings and clippings', count: cutStats.made, reversible: 'exact',
        detail: sentences(say('ledger.read.ifc-cuts')) });
    const refusedCuts = Object.entries(cutStats.refused);
    if (refusedCuts.length) {
        const n = refusedCuts.reduce((k, [, v]) => k + v, 0);
        ledger.push({ stage: 'build', effect: 'lost', subject: 'openings and clippings', count: n, reversible: 'from-source',
            detail: sentences(say('ledger.read.ifc-cuts-refused', { why: refusedCuts.map(([why, k]) => `${k} ${why}`) })) });
    }
    ledger.push(...checksLedger);
    return { ok: true, schema: read.schema, elements: out, unit: kept.units.unit, precision: absoluteTolerance, stats, cuts: cutStats, ledger, ...(document ? { document } : {}), ...(part ? { part } : {}) };
}
