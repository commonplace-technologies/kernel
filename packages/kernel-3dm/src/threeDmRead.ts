/**
 * Reads a Rhino `.3dm` file into kernel bodies: rhino3dm parses it
 * (`rhino3dmReader.ts` turns its objects into an ImportIR), and the
 * import checker and the kernel builder decide what becomes geometry, as
 * for a STEP file:
 *
 *     header → rhino3dm → ImportIR → checker → build → bodies
 *
 * rhino3dm is McNeel's own reader, so there is one reading and no
 * cross-check; the ledger says so. A face the checker refuses is left out
 * and counted, up to 1% of the faces; past that the model is refused.
 * @internal
 */
import {
    buildCheckedThreeDm, buildCheckedThreeDmStreamed, checkThreeDm, loadShellEvaluator,
    modelOf, placementsOf, ReadTicker, refusalFields, say, sentences,
    type BuiltDefinition, type LedgerEntry, type LengthUnit, type ReadControl, type Refusal,
    type StepBody, type StepBodyPlacement,
} from '@commonplace-technologies/kernel/step-support';
import { ThreeDmDamaged, ThreeDmTooLarge, readThreeDm, type ThreeDmCounts, type ThreeDmRead } from './rhino3dmReader';

/**

 * What every `.3dm` file starts with (openNURBS, `ON_BinaryArchive::Read3dmStartSection`).

 * @internal

 */
export const THREEDM_SIGNATURE = '3D Geometry File Format ';

/**

 * The name the ledger gives the file's objects.

 * @internal

 */
export const THREEDM_OBJECTS = 'Rhino objects';

/** @internal */
export interface ThreeDmReadControl extends ReadControl {
    /** Called with each body once it is final, and where it stands, before the read ends. */
    readonly onBody?: (body: StepBody, placements: StepBodyPlacement[]) => void;
}

/** @internal */
export type ThreeDmReadResult =
    | {
        /** The file was read. */
        readonly ok: true;
        /** The bodies read, in meters, ready to load into a model. */
        readonly bodies: readonly StepBody[];
        /** Where each body stands: one placement per object or block instance. */
        readonly placements: readonly StepBodyPlacement[];
        /** The length unit the file states (millimeters when it states none). */
        readonly unit: LengthUnit;
        /** The file's absolute tolerance, in `unit`: the band the checker judged the model by. */
        readonly tolerance: number;
        /** How the file's faces came in: held exactly, or as facets and why. */
        readonly stats: ThreeDmCounts;
        /** The import ledger: what reading kept, changed or left out of the file. */
        readonly ledger: readonly LedgerEntry[];
    }
    | {
        /** The file was not read. */
        readonly ok: false;
        /** Why: its code and the sentence a host may show. */
        readonly error: Refusal<'unreadable' | 'rejected' | 'too-large'>;
        /** The import ledger up to where reading stopped. */
        readonly ledger: readonly LedgerEntry[];
    };

/**

 * Whether `bytes` start as a `.3dm` file does.

 * @internal

 */
export function isThreeDm(bytes: Uint8Array): boolean {
    if (bytes.length < THREEDM_SIGNATURE.length) return false;
    for (let i = 0; i < THREEDM_SIGNATURE.length; i++) if (bytes[i] !== THREEDM_SIGNATURE.charCodeAt(i)) return false;
    return true;
}

/**
 * Read a `.3dm` file into kernel bodies.
 * @internal
 */
export async function readThreeDmBodies(bytes: Uint8Array, control?: ThreeDmReadControl): Promise<ThreeDmReadResult> {
    if (!isThreeDm(bytes)) return { ok: false, ...refusalFields('unreadable', sentences(say('unreadable#3dm-not-3dm'))), ledger: [] };
    const ticker = new ReadTicker(control);
    if (control) await ticker.step('parse', 0, 1);
    let read: ThreeDmRead;
    try {
        read = await readThreeDm(bytes);
    } catch (e) {
        if (e instanceof ThreeDmDamaged) return { ok: false, ...refusalFields('unreadable', sentences(say('unreadable#3dm-damaged', { at: e.at }))), ledger: [] };
        if (e instanceof ThreeDmTooLarge) return { ok: false, ...refusalFields('too-large', sentences(say('too-large#3dm-memory', { megabytes: Math.round(e.cap / 2 ** 20) }))), ledger: [] };
        const why = e instanceof Error ? e.message.split('\n')[0] : String(e);
        return { ok: false, ...refusalFields('unreadable', sentences(say('unreadable#3dm-unparsed', { why }))), ledger: [] };
    }
    const { ir, absoluteTolerance, stats } = read;
    if (ir.definitions.length === 0) {
        // Nothing the kernel reads as a body: say what the file holds instead.
        const held = ir.notLoaded.filter((n) => n.count > 0 && n.what !== 'materials').map((n) => n.what);
        const what = held.length > 1 ? `${held.slice(0, -1).join(', ')} and ${held[held.length - 1]}` : held[0];
        const message = what ? sentences(say('rejected#3dm-no-bodies', { what })) : sentences(say('rejected#3dm-empty'));
        return { ok: false, ...refusalFields('rejected', message), ledger: [] };
    }
    // A shell's NURBS faces are measured through the lazy surface evaluator: have it loaded before the checks.
    if (ir.definitions.some((d) => d.shells?.length)) await loadShellEvaluator();
    if (control) await ticker.step('parse', 1, 1);
    const checked0 = checkThreeDm(ir, absoluteTolerance);
    const onBody = control?.onBody;
    const bodyOf = new Map<string, StepBody>();
    const body = (b: BuiltDefinition): StepBody => {
        let out = bodyOf.get(b.id);
        if (!out) { out = { id: b.id, name: b.name, model: modelOf(b.mesh!), open: b.open === true }; bodyOf.set(b.id, out); }
        return out;
    };
    const checked = control
        ? await buildCheckedThreeDmStreamed(checked0, ticker, (b) => {
            if (!onBody || !b.mesh || !checked0.kept) return;
            onBody(body(b), placementsOf(checked0.kept, b.id));
        }, { objects: THREEDM_OBJECTS })
        : buildCheckedThreeDm(checked0, { stats, objects: THREEDM_OBJECTS });
    if (!checked.kept) {
        return { ok: false, ...refusalFields('rejected', checked.ledger.map((e) => e.detail).join(' ')), ledger: checked.ledger };
    }
    const bodies: StepBody[] = [];
    for (const b of checked.built) if (b.status === 'built' && b.mesh) bodies.push(body(b));
    const built = new Set(bodies.map((b) => b.id));
    const placements = placementsOf(checked.kept, (id) => built.has(id));
    return { ok: true, bodies, placements, unit: checked.kept.units.unit, tolerance: absoluteTolerance, stats, ledger: checked.ledger };
}
