/**
 * A STEP file as kernel bodies, with no scene and no import gate (plan 132
 * step 6): the reader, the oracle at the file's own uncertainty, the
 * builder, and the file's validation properties checked against what was
 * built. The host's import runs the same steps
 * behind its probe and gate and places the result in a scene.
 * @internal
 */
import { kernelQuery, loadMassProperties } from '../../half-edge/KernelQuery';
import { STEP_VALIDATION_REL } from '../../math/tolerances/io';
import type { BuiltDefinition } from './buildFromImportIR';
import { buildCheckedThreeDm, buildCheckedThreeDmStreamed, checkThreeDm, loadShellEvaluator } from './checkedImport';
import { ReadTicker, type ReadControl } from './readControl';
import { METERS_PER_UNIT, type ImportIR, type ImportLengthUnit } from './ImportIR';
import type { LedgerEntry } from './ledger';
import { readStep, STEP_OBJECTS, type StepStats, type StepValidation } from './readers/stepReader';
import { hypot3 } from '../../math/hypot';
import type { LengthUnit } from '../../kernelShapes';
import type { PlacedModel } from '../../kernelShapes';
import { modelOf, type Model } from '../../Model';
import { readSheet } from '../../analysis/SheetReading';
import { sheetFromPart, type SheetFeature } from '../../analysis/SheetFromPart';
import type { PlainSheetMaterial } from '../../folding/SheetPlate';
import { say, sentences } from '../../messages/say';
import type { Refusal } from '../../kernelShapes';
import { refusalFields } from '../../kernelShapes';

/**
 * One validation property checked (ADR-131 D7): what the file states, what
 * the built bodies measure, in the IR's units.
 *
 * @since 2026-Q4
 * @stability experimental
 * @experimental — stable-by target: 2027-Q2
 */
export interface StepValidationCheck {
    /** The name of the product the file's figure describes. */
    readonly of: string;
    /** Which property the file states. */
    readonly property: 'volume' | 'area' | 'centroid';
    /** The figure the file states: a number for a volume or area, a point for a centroid. */
    readonly stated: number | [number, number, number];
    /** The same property measured on the bodies built, or `null` when it could not be measured. */
    readonly measured: number | [number, number, number] | null;
    /** Whether the measured figure agrees with the stated one. */
    readonly pass: boolean;
}

/**
 * Measure the built bodies each validation property describes, and compare
 * (D7). A volume agrees within {@link STEP_VALIDATION_REL} of itself or the
 * area times the file's uncertainty, whichever is larger; an area within
 * that share of itself; a centroid within that share of the bodies' size
 * or the uncertainty. The writer's figures are its own integrations, not
 * exact, hence the share.
 * @internal
 */
export async function checkStepValidation(
    validation: StepValidation[], built: BuiltDefinition[], unit: ImportLengthUnit, uncertainty: number,
): Promise<StepValidationCheck[]> {
    if (!validation.length) return [];
    await loadMassProperties();
    const k = 1 / METERS_PER_UNIT[unit]; // built in meters
    const meshOf = new Map(built.filter((b) => b.status === 'built' && b.mesh).map((b) => [b.id, b.mesh!]));
    const out: StepValidationCheck[] = [];
    for (const v of validation) {
        let volume = 0, area = 0, missing = false;
        const c = [0, 0, 0];
        const lo = [Infinity, Infinity, Infinity], hi = [-Infinity, -Infinity, -Infinity];
        for (const p of v.placements) {
            const mesh = meshOf.get(p.definition);
            const mp = mesh ? kernelQuery(mesh)?.massProperties() : null;
            if (!mesh || !mp) { missing = true; continue; }
            const t = p.transform;
            const at = (q: readonly number[]) => [0, 1, 2].map((r) => t[r] * q[0] * k + t[4 + r] * q[1] * k + t[8 + r] * q[2] * k + t[12 + r]);
            area += mp.area * k * k;
            for (const sh of mp.shells) {
                if (!sh.closed || sh.volume === null) continue;
                const vol = sh.volume * k ** 3;
                volume += vol;
                if (sh.centroid) at(sh.centroid).forEach((x, r) => (c[r] += x * vol));
            }
            const bb = mesh.boundingBox();
            if (bb) for (const q of [bb.min, bb.max]) at([q.x, q.y, q.z]).forEach((x, r) => { lo[r] = Math.min(lo[r], x); hi[r] = Math.max(hi[r], x); });
        }
        const size = hypot3(hi[0] - lo[0], hi[1] - lo[1], hi[2] - lo[2]) || 1;
        const near = (got: number, want: number, floor: number) => Math.abs(got - want) <= Math.max(STEP_VALIDATION_REL * Math.abs(want), floor);
        if (v.volume !== undefined) out.push({ of: v.of, property: 'volume', stated: v.volume, measured: missing ? null : volume,
            pass: !missing && near(volume, v.volume, area * uncertainty) });
        if (v.area !== undefined) out.push({ of: v.of, property: 'area', stated: v.area, measured: missing ? null : area,
            pass: !missing && near(area, v.area, 0) });
        if (v.centroid) {
            const got: [number, number, number] | null = !missing && volume !== 0 ? [c[0] / volume, c[1] / volume, c[2] / volume] : null;
            out.push({ of: v.of, property: 'centroid', stated: v.centroid, measured: got,
                pass: !!got && hypot3(got[0] - v.centroid[0], got[1] - v.centroid[1], got[2] - v.centroid[2]) <= Math.max(STEP_VALIDATION_REL * size, uncertainty) });
        }
    }
    return out;
}

/**
 * One body read from a STEP file: a model in meters. `open` when it holds
 * a sheet that does not close. It has no `matrix`: a STEP body may stand
 * in several places, each one of the read's `placements`.
 * @internal
 */
export interface StepBody extends PlacedModel {
    /** The body's id, which its placements name. */
    readonly id: string;
    /** The body's name, from the file. */
    readonly name: string;
    /** True when the body is a sheet that does not close. */
    readonly open: boolean;
    /**
     * The body read as a sheet-metal part: the sheet it folds from and its
     * material, when that sheet's plate is the body (ADR-135). Absent for
     * every other body, and when `sheets` is false.
     */
    readonly sheet?: StepSheet;
}

/**
 * A body read as a sheet-metal part: the zero-thickness sheet, folded as
 * the body is, its creases marked; the material whose plate (thickness,
 * side, bends) is the body; and how far that plate lies from the body.
 * @internal
 */
export interface StepSheet {
    /** The sheet, folded as the body is, each crease marked with its fold. */
    readonly model: Model;
    /** Its thickness, side, joint, inside bend radius and K-factor. */
    readonly material: PlainSheetMaterial;
    /** The farthest the sheet's plate lies from the body, in meters. */
    readonly deviation: number;
    /** The countersinks and engravings cut into its thickness, each on its panel; empty when there are none. */
    readonly features: readonly SheetFeature[];
}

/**
 * Where a body stands: a column-major 4×4 matrix, its translation in
 * meters. A body with no placement stands at the origin.
 * @internal
 */
export interface StepBodyPlacement {
    /** The id of the body placed. */
    readonly bodyId: string;
    /** The occurrence's name, from the file, when it has one. */
    readonly name?: string;
    /** The placement as a column-major 4×4 matrix, its translation in meters. */
    readonly matrix: readonly number[];
}

/**
 * What {@link readStepBodies} read, or why nothing was built. `ledger`
 * says, in sentences, what was kept, changed and left out.
 * @internal
 */
export type StepBodiesResult =
    | {
        /** The file was read. */
        readonly ok: true;
        /** The bodies read, ready to load into a model. */
        readonly bodies: readonly StepBody[];
        /** Where each body stands. A body may stand in several places. */
        readonly placements: readonly StepBodyPlacement[];
        /** The file's length unit, and its uncertainty in that unit. */
        readonly unit: LengthUnit;
        /** The file's stated uncertainty, in `unit`: the distance within which two points are the same point. */
        readonly uncertainty: number;
        /** What the reader found, by kind. */
        readonly stats: StepStats;
        /** The file's own volume, area and centroid figures against the bodies built. */
        readonly validation: readonly StepValidationCheck[];
        /** The import ledger: what reading kept, changed or left out of the file. */
        readonly ledger: readonly LedgerEntry[];
    }
    | {
          ok: false;
          /** Why: its code and the sentence a host may show. */
          readonly error: Refusal<'unreadable' | 'rejected'>;
          /** The import ledger up to where reading stopped. */
          ledger: LedgerEntry[];
      };

/**
 * {@link ReadControl} for a STEP read: `onBody` gets each body once it is
 * final, with where it stands, before the read ends (the result holds
 * them all again).
 * @internal
 */
export interface StepReadControl extends ReadControl {
    /** Called with each body once it is final, and where it stands, before the read ends. */
    readonly onBody?: (body: StepBody, placements: StepBodyPlacement[]) => void;
    /**
     * Read each closed body that is a sheet-metal part as a sheet too
     * (`StepBody.sheet`). Default true. Given the shop's `kFactor` or
     * `bendTable`, the sheet's flat pattern takes the shop's allowances
     * (and its material carries them); otherwise DIN 6935's.
     */
    readonly sheets?: boolean | Pick<PlainSheetMaterial, 'kFactor' | 'bendTable'>;
}

/**
 * Read a STEP file (AP203, AP214, AP242) into kernel bodies. A shell that
 * fails its checks comes in as its flat faces; a model that fails them as
 * a whole is `rejected` and nothing is built.
 * @internal
 */
export async function readStepBodies(bytes: Uint8Array, control?: StepReadControl): Promise<StepBodiesResult> {
    const ticker = new ReadTicker(control);
    if (control) await ticker.step('parse', 0, 1);
    let read;
    try {
        read = readStep(bytes);
    } catch (e) {
        const message = e instanceof Error ? e.message.split('\n')[0] : String(e);
        return { ok: false, ...refusalFields('unreadable', message), ledger: [] };
    }
    const { ir, absoluteTolerance, stats, validation } = read;
    if (ir.definitions.some((d) => d.shells?.length)) await loadShellEvaluator();
    if (control) await ticker.step('parse', 1, 1);
    const oracle = checkThreeDm(ir, absoluteTolerance);
    const onBody = control?.onBody;
    const sheetNotes: LedgerEntry[] = [];
    const read1 = new Map<string, StepBody>();
    const bodyOf = (b: BuiltDefinition, sheets: NonNullable<StepReadControl['sheets']>, notes: LedgerEntry[]): StepBody => {
        let body = read1.get(b.id);
        if (!body) { body = stepBody(b, sheets, notes); read1.set(b.id, body); }
        return body;
    };
    const checked = control
        ? await buildCheckedThreeDmStreamed(oracle, ticker, (b) => {
            if (!onBody || !b.mesh || !oracle.kept) return;
            onBody(bodyOf(b, control?.sheets ?? true, sheetNotes), placementsOf(oracle.kept, b.id));
        }, { objects: STEP_OBJECTS })
        : buildCheckedThreeDm(oracle, { objects: STEP_OBJECTS });
    if (!checked.kept) {
        return { ok: false, ...refusalFields('rejected', checked.ledger.map((e) => e.detail).join(' ')), ledger: checked.ledger };
    }
    const bodies: StepBody[] = [];
    for (const b of checked.built) {
        if (b.status === 'built' && b.mesh) bodies.push(bodyOf(b, control?.sheets ?? true, sheetNotes));
    }
    const built = new Set(bodies.map((b) => b.id));
    const placements = placementsOf(checked.kept, (id) => built.has(id));
    if (control) await ticker.step('check', 0, 1);
    const checks = await checkStepValidation(validation, checked.built, checked.kept.units.unit, absoluteTolerance);
    if (control) await ticker.step('check', 1, 1);
    return {
        ok: true, bodies, placements, unit: checked.kept.units.unit, uncertainty: absoluteTolerance, stats,
        validation: checks, ledger: [...checked.ledger, ...sheetNotes],
    };
}

/** A built body, read as a sheet too where it is one; what that reading found goes in `notes`. */
function stepBody(b: BuiltDefinition, sheets: NonNullable<StepReadControl['sheets']>, notes: LedgerEntry[]): StepBody {
    const mesh = b.mesh!;
    const body = { id: b.id, name: b.name, model: modelOf(mesh), open: b.open === true };
    if (sheets === false || body.open) return body;
    const reading = readSheet(mesh);
    if (!reading.ok) return body;
    const thickness = reading.sheet.thickness;
    const s = sheetFromPart(mesh, reading.sheet, sheets === true ? undefined : sheets);
    if (!s.ok) {
        notes.push({ stage: 'build', effect: 'kept', subject: 'bodies', count: 1, reversible: 'exact', detail: sentences(say('ledger.read.nearly-sheet', { name: b.name, thickness })) });
        return body;
    }
    notes.push({
        stage: 'build', effect: 'gained', subject: 'sheets', count: 1, reversible: 'exact',
        detail: sentences(say('ledger.read.sheet', { name: b.name, thickness, bends: s.creaseEdgeIds.length, deviation: s.miss })),
    });
    return { ...body, sheet: { model: modelOf(s.mesh), material: s.material, deviation: s.miss, features: s.features } };
}

/**
 * Where the bodies `which` picks (an id, or a test of one) stand, in meters.
 * @internal
 */
export function placementsOf(ir: ImportIR, which: string | ((id: string) => boolean)): StepBodyPlacement[] {
    const scale = METERS_PER_UNIT[ir.units.unit];
    const picks = typeof which === 'string' ? (id: string) => id === which : which;
    const placements: StepBodyPlacement[] = [];
    for (const inst of ir.instances) {
        if (!picks(inst.definition)) continue;
        const matrix = [...inst.transform];
        matrix[12] *= scale; matrix[13] *= scale; matrix[14] *= scale;
        placements.push({ bodyId: inst.definition, ...(inst.name ? { name: inst.name } : {}), matrix });
    }
    return placements;
}
