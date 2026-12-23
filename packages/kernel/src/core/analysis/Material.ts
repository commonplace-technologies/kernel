/**
 * Material — a cut material described by its properties, for flat
 * patterns of faces that do not develop (the material-aware pattern
 * design, K1).
 *
 * The kernel holds no materials. A {@link MaterialSpec} is data: presets
 * live in external material libraries (JSON) and reach the kernel through
 * {@link validateMaterial} or {@link validateMaterialLibrary}. The kernel
 * never names a material; it reads the limits a spec states and picks
 * the way a face is cut from them ({@link materialRoutes}).
 *
 * Every length is in model units (meters); strains are fractions (0.001
 * is 0.1 %); angles are radians. "Along" and "across" are read against
 * the material's main direction: a sheet's face grain, a fabric's warp.
 * A material with no main direction (`direction: 'none'`) states the same
 * limits both ways.
 * @module
 */
import type { SheetStock } from './SheetStock';
import { refusalKind, type Refusal } from '../kernelShapes';
import { isSaid, say, sentences, type Said } from '../messages/say';
import * as libm from '../math/fdlibm';

/**
 * A K-factor: a finite fraction of the thickness from 0 to ½.
 * @internal
 */
export function isKFactor(x: unknown): x is number {
    return typeof x === 'number' && Number.isFinite(x) && x >= 0 && x <= 0.5;
}

type LibraryCode = 'not-an-object' | 'missing-field' | 'invalid-field' | 'inconsistent-fields' | 'not-a-library' | 'duplicate-id';

/**
 * The largest strain a material takes in one direction: stretched
 * (`tension`) and squeezed (`compression`), each a fraction, 0 or more.
 * A membrane takes no compression (`compression: 0`): it wrinkles.
 * @since 2026-Q4
 * @stability experimental
 * @experimental — stable-by target: 2027-Q2
 */
export interface StrainLimit {
    /** The largest stretch, as a fraction. */
    readonly tension: number;
    /** The largest squeeze, as a fraction. */
    readonly compression: number;
}

/**
 * How two pieces are joined along a seam.
 * @since 2026-Q4
 * @stability experimental
 * @experimental — stable-by target: 2027-Q2
 */
export type SeamType = 'butt' | 'lap' | 'flap' | 'sewn' | 'welded';

/**
 * A seam the material can be joined with, and the material it takes
 * beyond the seam line (`allowance`, model length; 0 for a butt joint).
 * @since 2026-Q4
 * @stability experimental
 * @experimental — stable-by target: 2027-Q2
 */
export interface SeamSpec {
    /** How the pieces are joined. */
    readonly type: SeamType;
    /** The material the seam takes beyond the seam line, in model units; 0 for a butt joint. */
    readonly allowance: number;
}

/**
 * The form the material is bought in: sheets of a size, or a roll of a
 * width (and, if known, a length). The main direction runs along a
 * sheet's `length` and along a roll.
 * @since 2026-Q4
 * @stability experimental
 * @experimental — stable-by target: 2027-Q2
 */
export type StockForm =
    | {
        /** Sold in sheets. */
        readonly form: 'sheet';
        /** The sheet's length, along the main direction. */
        readonly length: number;
        /** The sheet's width. */
        readonly width: number;
    }
    | {
        /** Sold on a roll. */
        readonly form: 'roll';
        /** The roll's width. */
        readonly width: number;
        /** The roll's length, when known. */
        readonly length?: number;
    };

/**
 * One material, by its properties.
 * @since 2026-Q4
 * @stability experimental
 * @experimental — stable-by target: 2027-Q2
 */
export interface MaterialSpec {
    /** Stable key a document or library stores (`'ply-birch-6'`). */
    readonly id: string;
    /** What the user reads. */
    readonly name: string;
    /** The material's main direction: a sheet's face grain, a fabric's warp, or none (isotropic). */
    readonly direction: 'grain' | 'warp' | 'none';
    /** In-plane strain limits along and across the main direction. */
    readonly stretch: {
        /** The limits along the main direction. */
        readonly along: StrainLimit;
        /** The limits across the main direction. */
        readonly across: StrainLimit;
    };
    /**
     * The largest shear (bias) angle between the two directions.
     * Absent: shear is limited only through `stretch`, as in a sheet.
     */
    readonly bias?: {
        /** The largest shear angle, in degrees. */
        readonly maxShearDegrees: number;
    };
    /**
     * Strain along the fibers themselves (woven cloth, laths): about 0
     * for a material that shears rather than stretches. Absent: not a
     * fiber material.
     */
    readonly fiberStrain?: number;
    /**
     * The smallest radius the material bends to, about an axis along the
     * main direction and across it. Absent: limp (cloth, membrane), no
     * bend limit.
     */
    readonly bend?: {
        /** The smallest bend radius about an axis along the main direction. */
        readonly axisAlong: number;
        /** The smallest bend radius about an axis across the main direction. */
        readonly axisAcross: number;
    };
    /**
     * The smallest inside radius the material folds to without cracking,
     * about an axis along the main direction and across it: a fold takes
     * a set, where a bend within `bend` springs back. Absent: the material
     * does not fold (plywood), or folds anywhere without a limit worth
     * stating (cloth, membrane).
     */
    readonly fold?: {
        /** The smallest fold radius about an axis along the main direction. */
        readonly axisAlong: number;
        /** The smallest fold radius about an axis across the main direction. */
        readonly axisAcross: number;
    };
    /**
     * Pre-stress compensation: the fraction a flat piece is cut short
     * along and across, so it is in tension once installed; and whether
     * edges fixed to rigid hardware keep their true length.
     */
    readonly compensation?: {
        /** The fraction a piece is cut short along the main direction. */
        readonly along: number;
        /** The fraction a piece is cut short across the main direction. */
        readonly across: number;
        /** Whether edges fixed to rigid hardware keep their true length. */
        readonly decompensateFixedEdges: boolean;
    };
    /** The seams the material may be joined with; at least one. */
    readonly seams: readonly SeamSpec[];
    /** The form the material is bought in. */
    readonly stock: StockForm;
    /** The material's thickness, in model units. */
    readonly thickness: number;
    /** The width of material the cut removes. */
    readonly kerf: number;
    /**
     * Where the neutral layer lies in a bend, as a fraction of the
     * thickness from the inside (0 to ½): the shop's own value. Absent:
     * DIN 6935 from the bend's radius.
     */
    readonly kFactor?: number;
    /**
     * The yield strength, in pascals: with `elasticModulus`, what
     * `springback` reads. Absent: no springback reading (not a metal).
     */
    readonly yieldStrength?: number;
    /** The elastic (Young's) modulus, in pascals; see `yieldStrength`. */
    readonly elasticModulus?: number;
    /** Where the numbers come from. */
    readonly source?: string;
}

/**
 * The ways a face that does not develop can be cut from a material:
 * `strips` between rulings (sheets), a Chebyshev `net` (fabric with
 * inextensible fibers and a bias limit), or compensated `membrane`
 * strips.
 * @internal
 */
export type MaterialRoute = 'strips' | 'net' | 'membrane';

/** Fiber strain at or under this reads as inextensible: 0.1 %. */
const INEXTENSIBLE_FIBER = 0.001;

/**
 * The routes `m` can be cut by, most specific first. A material may fit
 * more than one; the planner tries each and keeps the fewest pieces.
 * - a bias limit with inextensible fibers: `net`;
 * - compensation, or no compression either way: `membrane`;
 * - anything with a bend limit, or nothing else: `strips`.
 * @internal
 */
export function materialRoutes(m: MaterialSpec): MaterialRoute[] {
    const out: MaterialRoute[] = [];
    if (m.bias && m.fiberStrain !== undefined && m.fiberStrain <= INEXTENSIBLE_FIBER) out.push('net');
    if (m.compensation || (m.stretch.along.compression === 0 && m.stretch.across.compression === 0)) out.push('membrane');
    if (m.bend || out.length === 0) out.push('strips');
    return out;
}

/**
 * The strain limit `m` allows at `grain.grainDegrees` from its main
 * direction: the along and across limits blended by `cos²` and `sin²`,
 * each of tension and compression. With `null` (direction not known), the
 * stricter of the two.
 * @since 2026-Q4
 * @stability experimental
 * @experimental — stable-by target: 2027-Q2
 */
export function strainLimitAt(m: MaterialSpec, grain: {
    /** The axis angle from the main direction, in degrees. */
    readonly grainDegrees: number;
} | null): StrainLimit {
    return strainLimitAtRadians(m, grain === null ? null : grain.grainDegrees / 180 * Math.PI);
}

/**
 * {@link strainLimitAt} with the angle in radians.
 * @internal
 */
export function strainLimitAtRadians(m: MaterialSpec, angle: number | null): StrainLimit {
    const { along, across } = m.stretch;
    if (m.direction === 'none' || angle === null) {
        return { tension: Math.min(along.tension, across.tension), compression: Math.min(along.compression, across.compression) };
    }
    const c = libm.cos(angle);
    const c2 = c * c;
    return {
        tension: along.tension * c2 + across.tension * (1 - c2),
        compression: along.compression * c2 + across.compression * (1 - c2),
    };
}

/**
 * The smallest radius `m` bends to about an axis at `grain.grainDegrees`
 * from its main direction, blended like {@link strainLimitAt}; `0` for a
 * limp material (no limit). With `null`, the stricter radius.
 * @since 2026-Q4
 * @stability experimental
 * @experimental — stable-by target: 2027-Q2
 */
export function bendRadiusAt(m: MaterialSpec, grain: {
    /** The axis angle from the main direction, in degrees. */
    readonly grainDegrees: number;
} | null): number {
    return bendRadiusAtRadians(m, grain === null ? null : grain.grainDegrees / 180 * Math.PI);
}

/**
 * {@link bendRadiusAt} with the angle in radians.
 * @internal
 */
export function bendRadiusAtRadians(m: MaterialSpec, angle: number | null): number {
    if (!m.bend) return 0;
    const { axisAlong, axisAcross } = m.bend;
    if (m.direction === 'none' || angle === null) return Math.max(axisAlong, axisAcross);
    const c = libm.cos(angle);
    const c2 = c * c;
    return axisAlong * c2 + axisAcross * (1 - c2);
}

/**
 * A {@link SheetStock} as a material: a rigid sheet with its grain, its
 * twist tolerance as the stretch limit both ways, its bend radii, and a
 * butt seam.
 * @since 2026-Q4
 * @stability experimental
 * @experimental — stable-by target: 2027-Q2
 */
export function materialFromSheetStock(s: SheetStock): MaterialSpec {
    const limit: StrainLimit = { tension: s.allowedStrain, compression: s.allowedStrain };
    return {
        id: s.id, name: s.name,
        direction: s.grain === 'length' ? 'grain' : 'none',
        stretch: { along: limit, across: limit },
        bend: { axisAlong: s.minBendRadius.axisAlongGrain, axisAcross: s.minBendRadius.axisAcrossGrain },
        ...(s.minFoldRadius ? { fold: { axisAlong: s.minFoldRadius.axisAlongGrain, axisAcross: s.minFoldRadius.axisAcrossGrain } } : {}),
        seams: [{ type: 'butt', allowance: 0 }],
        stock: { form: 'sheet', length: s.length, width: s.width },
        thickness: s.thickness, kerf: s.kerf,
        ...(s.kFactor !== undefined ? { kFactor: s.kFactor } : {}),
        ...(s.yieldStrength !== undefined ? { yieldStrength: s.yieldStrength } : {}),
        ...(s.elasticModulus !== undefined ? { elasticModulus: s.elasticModulus } : {}),
        ...(s.source !== undefined ? { source: s.source } : {}),
    };
}

/**
 * What a material or stock field check found wrong: a code and its
 * values, written as a sentence where it is returned.
 * @internal
 */
export type StockFault = Said<'not-an-object' | 'missing-field' | 'invalid-field' | 'inconsistent-fields'>;

/**
 * What is read: a material, a sheet stock or a linear stock.
 * @internal
 */
export type StockKind = 'material' | 'sheet-stock' | 'linear-stock';

/**
 * The field faults a stock or material check raises, for `kind`.
 * @internal
 */
export function stockFaults(kind: StockKind) {
    const k = `term.${kind}` as const;
    return {
        notAnObject: () => say('not-an-object', { thing: `term.a-${kind}` }),
        noId: () => say('missing-field#id', { thing: `term.a-${kind}` }),
        missing: (id: string, field: string) => say('missing-field', { kind: k, id, field }),
        invalid: (id: string, field: string, rule: `term.rule-${string}`) => say('invalid-field', { kind: k, id, field, rule }),
    };
}

/**
 * A fault as the {@link Refusal} a public check answers with.
 * @internal
 */
export function refusalOf<C extends string>(fault: Said<C>): { readonly ok: false; readonly error: Refusal<C> } {
    return { ok: false, error: { code: fault.code, message: sentences(fault), kind: refusalKind(fault.code) } };
}

/**
 * A sheet material as a {@link SheetStock}, the inverse of
 * {@link materialFromSheetStock}: its sheet size, grain, bend radii and
 * kerf, with the smallest of its four stretch limits as the twist
 * tolerance. A material on a roll (`not-a-sheet`), or without a bend
 * limit (`no-bend-limit`), is not a sheet stock: the answer is then a
 * refusal.
 * @since 2026-Q4
 * @stability experimental
 * @experimental — stable-by target: 2027-Q2
 */
export function sheetStockFromMaterial(m: MaterialSpec):
    | {
        /** The material is a sheet stock. */
        readonly ok: true;
        /** The sheet stock. */
        readonly stock: SheetStock;
    }
    | {
        /** It is not. */
        readonly ok: false;
        /** Why: `not-a-sheet` or `no-bend-limit`. */
        readonly error: Refusal<'not-a-sheet' | 'no-bend-limit'>;
    } {
    if (m.stock.form !== 'sheet') return refusalOf(say('not-a-sheet', { id: m.id }));
    if (!m.bend) return refusalOf(say('no-bend-limit', { id: m.id }));
    const { along, across } = m.stretch;
    return { ok: true, stock: {
        id: m.id, name: m.name,
        length: m.stock.length, width: m.stock.width, thickness: m.thickness,
        grain: m.direction === 'none' ? 'none' : 'length',
        minBendRadius: { axisAlongGrain: m.bend.axisAlong, axisAcrossGrain: m.bend.axisAcross },
        ...(m.fold ? { minFoldRadius: { axisAlongGrain: m.fold.axisAlong, axisAcrossGrain: m.fold.axisAcross } } : {}),
        kerf: m.kerf,
        allowedStrain: Math.min(along.tension, along.compression, across.tension, across.compression),
        ...(m.kFactor !== undefined ? { kFactor: m.kFactor } : {}),
        ...(m.yieldStrength !== undefined ? { yieldStrength: m.yieldStrength } : {}),
        ...(m.elasticModulus !== undefined ? { elasticModulus: m.elasticModulus } : {}),
        ...(m.source !== undefined ? { source: m.source } : {}),
    } };
}

const SEAM_TYPES: readonly SeamType[] = ['butt', 'lap', 'flap', 'sewn', 'welded'];

type Fields = Record<string, unknown>;

function isObject(x: unknown): x is Fields {
    return typeof x === 'object' && x !== null && !Array.isArray(x);
}

function isLength(x: unknown): x is number {
    return typeof x === 'number' && Number.isFinite(x) && x > 0;
}

function isFraction(x: unknown): x is number {
    return typeof x === 'number' && Number.isFinite(x) && x >= 0 && x < 1;
}

const fault = stockFaults('material');

function readStrainLimit(id: string, key: string, x: unknown): StrainLimit | StockFault {
    if (!isObject(x)) return fault.invalid(id, `stretch.${key}`, 'term.rule-strain-limit');
    if (!isFraction(x.tension)) return fault.invalid(id, `stretch.${key}.tension`, 'term.rule-strain');
    if (!isFraction(x.compression)) return fault.invalid(id, `stretch.${key}.compression`, 'term.rule-strain');
    return { tension: x.tension, compression: x.compression };
}

function readStock(id: string, x: unknown): StockForm | StockFault {
    if (!isObject(x)) return fault.missing(id, 'stock');
    if (x.form === 'sheet') {
        if (!isLength(x.length) || !isLength(x.width)) return fault.invalid(id, 'stock', 'term.rule-sheet-size');
        if (x.width > x.length) return say('inconsistent-fields#short-side', { kind: 'term.material', id });
        return { form: 'sheet', length: x.length, width: x.width };
    }
    if (x.form === 'roll') {
        if (!isLength(x.width)) return fault.invalid(id, 'stock', 'term.rule-roll-width');
        if (x.length !== undefined && !isLength(x.length)) return fault.invalid(id, 'stock.length', 'term.rule-roll-length');
        return x.length === undefined ? { form: 'roll', width: x.width } : { form: 'roll', width: x.width, length: x.length };
    }
    return fault.invalid(id, 'stock.form', 'term.rule-stock-form');
}

function readSeams(id: string, x: unknown): SeamSpec[] | StockFault {
    if (!Array.isArray(x) || x.length === 0) return fault.missing(id, 'seams');
    const out: SeamSpec[] = [];
    for (const s of x) {
        if (!isObject(s) || !SEAM_TYPES.includes(s.type as SeamType)) return fault.invalid(id, 'seams.type', 'term.rule-seam-type');
        if (!(typeof s.allowance === 'number' && Number.isFinite(s.allowance) && s.allowance >= 0)) {
            return fault.invalid(id, 'seams.allowance', 'term.rule-length-or-zero');
        }
        out.push({ type: s.type as SeamType, allowance: s.allowance });
    }
    return out;
}

const isFault = (x: unknown): x is StockFault => isSaid(x);

/**
 * `value` read as a {@link MaterialSpec}, or the fault that stops it.
 * @internal
 */
export function readMaterial(value: unknown): MaterialSpec | StockFault {
    if (!isObject(value)) return fault.notAnObject();
    const o = value;
    if (typeof o.id !== 'string' || o.id === '') return fault.noId();
    const id = o.id;
    if (typeof o.name !== 'string' || o.name === '') return fault.missing(id, 'name');
    if (o.direction !== 'grain' && o.direction !== 'warp' && o.direction !== 'none') return fault.invalid(id, 'direction', 'term.rule-direction');
    if (!isObject(o.stretch)) return fault.missing(id, 'stretch');
    const along = readStrainLimit(id, 'along', o.stretch.along);
    if (isFault(along)) return along;
    const across = readStrainLimit(id, 'across', o.stretch.across);
    if (isFault(across)) return across;
    const spec: { -readonly [K in keyof MaterialSpec]: MaterialSpec[K] } = {
        id, name: o.name, direction: o.direction, stretch: { along, across },
        seams: [], stock: { form: 'roll', width: 1 }, thickness: 0, kerf: 0,
    };
    if (o.direction === 'none' && (along.tension !== across.tension || along.compression !== across.compression)) {
        return say('inconsistent-fields#limits-equal', { id });
    }
    if (o.bias !== undefined) {
        const b = o.bias;
        const degrees = isObject(b) ? (b as { maxShearDegrees?: unknown }).maxShearDegrees : undefined;
        if (!(typeof degrees === 'number' && degrees > 0 && degrees < 90)) return fault.invalid(id, 'bias.maxShearDegrees', 'term.rule-shear-angle');
        spec.bias = { maxShearDegrees: degrees };
    }
    // `fibreStrain` is the key's earlier spelling, still read so a library
    // written before the rename loads.
    const fiberStrain = o.fiberStrain ?? o.fibreStrain;
    if (fiberStrain !== undefined) {
        if (!isFraction(fiberStrain)) return fault.invalid(id, 'fiberStrain', 'term.rule-strain');
        spec.fiberStrain = fiberStrain;
    }
    if (o.bend !== undefined) {
        const b = o.bend;
        if (!isObject(b) || !isLength(b.axisAlong) || !isLength(b.axisAcross)) return fault.invalid(id, 'bend', 'term.rule-bend');
        if (o.direction === 'none' && b.axisAlong !== b.axisAcross) return say('inconsistent-fields#radii-equal', { kind: 'term.material', id });
        spec.bend = { axisAlong: b.axisAlong, axisAcross: b.axisAcross };
    }
    if (o.fold !== undefined) {
        const f = o.fold;
        const radius = (x: unknown) => typeof x === 'number' && Number.isFinite(x) && x >= 0;
        if (!isObject(f) || !radius(f.axisAlong) || !radius(f.axisAcross)) return fault.invalid(id, 'fold', 'term.rule-fold');
        if (o.direction === 'none' && f.axisAlong !== f.axisAcross) return say('inconsistent-fields#radii-equal', { kind: 'term.material', id });
        spec.fold = { axisAlong: f.axisAlong as number, axisAcross: f.axisAcross as number };
    }
    if (o.compensation !== undefined) {
        const c = o.compensation;
        if (!isObject(c) || !isFraction(c.along) || !isFraction(c.across) || typeof c.decompensateFixedEdges !== 'boolean') {
            return fault.invalid(id, 'compensation', 'term.rule-compensation');
        }
        spec.compensation = { along: c.along, across: c.across, decompensateFixedEdges: c.decompensateFixedEdges };
    }
    const seams = readSeams(id, o.seams);
    if (isFault(seams)) return seams;
    spec.seams = seams;
    const stock = readStock(id, o.stock);
    if (isFault(stock)) return stock;
    spec.stock = stock;
    if (!isLength(o.thickness)) return fault.invalid(id, 'thickness', 'term.rule-positive-length');
    spec.thickness = o.thickness;
    if (!(typeof o.kerf === 'number' && Number.isFinite(o.kerf) && o.kerf >= 0)) return fault.invalid(id, 'kerf', 'term.rule-length-or-zero');
    if (2 * o.kerf >= stock.width) return say('inconsistent-fields#kerf', { kind: 'term.material', id });
    spec.kerf = o.kerf;
    if (o.kFactor !== undefined) {
        if (!isKFactor(o.kFactor)) return fault.invalid(id, 'kFactor', 'term.rule-k-factor');
        spec.kFactor = o.kFactor;
    }
    for (const k of ['yieldStrength', 'elasticModulus'] as const) {
        const v = o[k];
        if (v === undefined) continue;
        if (!isLength(v)) return fault.invalid(id, k, 'term.rule-stress');
        spec[k] = v;
    }
    if (o.source !== undefined) {
        if (typeof o.source !== 'string') return fault.invalid(id, 'source', 'term.rule-text');
        spec.source = o.source;
    }
    return spec;
}

/**
 * `value` read as a {@link MaterialSpec} (one entry of a material
 * library, from JSON), or a refusal saying what stops it:
 * `not-an-object`, `missing-field`, `invalid-field` (a field's value is
 * not what the field takes) or `inconsistent-fields` (two fields
 * disagree).
 * @since 2026-Q4
 * @stability experimental
 * @experimental — stable-by target: 2027-Q2
 */
export function validateMaterial(value: unknown):
    | {
        /** The value is a material. */
        readonly ok: true;
        /** The material. */
        readonly material: MaterialSpec;
    }
    | {
        /** It is not. */
        readonly ok: false;
        /** Why: the field that stops it, as a code and a sentence. */
        readonly error: Refusal<'not-an-object' | 'missing-field' | 'invalid-field' | 'inconsistent-fields'>;
    } {
    const m = readMaterial(value);
    return isFault(m) ? refusalOf(m) : { ok: true, material: m };
}

/**
 * A material library validated from parsed JSON: `{ "materials": [ … ] }`
 * or a bare array. Each entry that validates is kept; each that does not
 * is reported with its index and reason, so one bad preset does not hide
 * the rest. A repeated id keeps the first and reports the others.
 * @since 2026-Q4
 * @stability experimental
 * @experimental — stable-by target: 2027-Q2
 */
export function validateMaterialLibrary(json: unknown): {
    /** The entries that validated, in order. */
    readonly materials: readonly MaterialSpec[];
    /** The entries that did not, each with why. */
    readonly errors: readonly {
        /** The entry's index in the library. */
        readonly index: number;
        /** Why, as a code: a field code of {@link validateMaterial}, `not-a-library` or `duplicate-id`. */
        readonly code: 'not-an-object' | 'missing-field' | 'invalid-field' | 'inconsistent-fields' | 'not-a-library' | 'duplicate-id';
        /** Why it did not validate, in a sentence. */
        readonly reason: string;
    }[];
} {
    const list = Array.isArray(json) ? json : isObject(json) && Array.isArray(json.materials) ? json.materials : null;
    const entryError = (index: number, f: Said<LibraryCode>) => ({ index, code: f.code, reason: sentences(f) });
    if (!list) return { materials: [], errors: [entryError(-1, say('not-a-library'))] };
    const materials: MaterialSpec[] = [];
    const errors: { index: number; code: LibraryCode; reason: string }[] = [];
    const seen = new Set<string>();
    list.forEach((entry, index) => {
        const m = readMaterial(entry);
        if (isFault(m)) { errors.push(entryError(index, m)); return; }
        if (seen.has(m.id)) { errors.push(entryError(index, say('duplicate-id', { id: m.id }))); return; }
        seen.add(m.id);
        materials.push(m);
    });
    return { materials, errors };
}

