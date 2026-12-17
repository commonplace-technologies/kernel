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
import { grainRadians } from '../deprecatedNames';
import { radiansOperand, toDegrees, withEarlierValues } from '../deprecatedNames';
import type { SheetStock } from './SheetStock';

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
        /** The earlier name of `maxShearDegrees`, in radians, kept until 0.2.0. @deprecated Use `maxShearDegrees`. */
        readonly maxShear: number;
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
} | null): StrainLimit;
/**
 * The earlier form, the angle in radians, read until 0.2.0.
 * @deprecated Give `{ grainDegrees }`.
 * @since 2026-Q4
 * @stability experimental
 * @experimental — stable-by target: 2027-Q2
 */
export function strainLimitAt(m: MaterialSpec, angle: number | null): StrainLimit;
export function strainLimitAt(m: MaterialSpec, grain: { readonly grainDegrees: number } | number | null): StrainLimit {
    const angle = grainRadians(grain);
    const { along, across } = m.stretch;
    if (m.direction === 'none' || angle === null) {
        return { tension: Math.min(along.tension, across.tension), compression: Math.min(along.compression, across.compression) };
    }
    const c = Math.cos(angle);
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
} | null): number;
/**
 * The earlier form, the angle in radians, read until 0.2.0.
 * @deprecated Give `{ grainDegrees }`.
 * @since 2026-Q4
 * @stability experimental
 * @experimental — stable-by target: 2027-Q2
 */
export function bendRadiusAt(m: MaterialSpec, angle: number | null): number;
export function bendRadiusAt(m: MaterialSpec, grain: { readonly grainDegrees: number } | number | null): number {
    const angle = grainRadians(grain);
    if (!m.bend) return 0;
    const { axisAlong, axisAcross } = m.bend;
    if (m.direction === 'none' || angle === null) return Math.max(axisAlong, axisAcross);
    const c = Math.cos(angle);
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
        seams: [{ type: 'butt', allowance: 0 }],
        stock: { form: 'sheet', length: s.length, width: s.width },
        thickness: s.thickness, kerf: s.kerf,
        ...(s.source !== undefined ? { source: s.source } : {}),
    };
}

/**
 * A sheet material as a {@link SheetStock}, the inverse of
 * {@link materialFromSheetStock}: its sheet size, grain, bend radii and
 * kerf, with the smallest of its four stretch limits as the twist
 * tolerance. A material on a roll, or without a bend limit, is not a
 * sheet stock; the reason is returned.
 * @since 2026-Q4
 * @stability experimental
 * @experimental — stable-by target: 2027-Q2
 */
export function sheetStockFromMaterial(m: MaterialSpec): SheetStock | string {
    if (m.stock.form !== 'sheet') return `Material ${m.id} comes on a roll, not in sheets.`;
    if (!m.bend) return `Material ${m.id} has no bend limit, so it is not a sheet stock.`;
    const { along, across } = m.stretch;
    return {
        id: m.id, name: m.name,
        length: m.stock.length, width: m.stock.width, thickness: m.thickness,
        grain: m.direction === 'none' ? 'none' : 'length',
        minBendRadius: { axisAlongGrain: m.bend.axisAlong, axisAcrossGrain: m.bend.axisAcross },
        kerf: m.kerf,
        allowedStrain: Math.min(along.tension, along.compression, across.tension, across.compression),
        ...(m.source !== undefined ? { source: m.source } : {}),
    };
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

function readStrainLimit(id: string, key: string, x: unknown): StrainLimit | string {
    if (!isObject(x)) return `Material ${id}: stretch.${key} is an object with tension and compression.`;
    if (!isFraction(x.tension)) return `Material ${id}: stretch.${key}.tension must be a strain from 0 to below 1.`;
    if (!isFraction(x.compression)) return `Material ${id}: stretch.${key}.compression must be a strain from 0 to below 1.`;
    return { tension: x.tension, compression: x.compression };
}

function readStock(id: string, x: unknown): StockForm | string {
    if (!isObject(x)) return `Material ${id} needs a stock.`;
    if (x.form === 'sheet') {
        if (!isLength(x.length) || !isLength(x.width)) return `Material ${id}: a sheet stock needs a positive length and width.`;
        if (x.width > x.length) return `Material ${id}: a sheet's width is its short side, and is longer than its length.`;
        return { form: 'sheet', length: x.length, width: x.width };
    }
    if (x.form === 'roll') {
        if (!isLength(x.width)) return `Material ${id}: a roll stock needs a positive width.`;
        if (x.length !== undefined && !isLength(x.length)) return `Material ${id}: a roll's length, if given, must be positive.`;
        return x.length === undefined ? { form: 'roll', width: x.width } : { form: 'roll', width: x.width, length: x.length };
    }
    return `Material ${id}: stock form is 'sheet' or 'roll'.`;
}

function readSeams(id: string, x: unknown): SeamSpec[] | string {
    if (!Array.isArray(x) || x.length === 0) return `Material ${id} needs at least one seam.`;
    const out: SeamSpec[] = [];
    for (const s of x) {
        if (!isObject(s) || !SEAM_TYPES.includes(s.type as SeamType)) {
            return `Material ${id}: a seam's type is one of ${SEAM_TYPES.join(', ')}.`;
        }
        if (!(typeof s.allowance === 'number' && Number.isFinite(s.allowance) && s.allowance >= 0)) {
            return `Material ${id}: a seam's allowance must be a length of 0 or more.`;
        }
        out.push({ type: s.type as SeamType, allowance: s.allowance });
    }
    return out;
}

/**
 * `value` read as a {@link MaterialSpec} (one entry of a material
 * library, from JSON), or the reason it is not one.
 * @since 2026-Q4
 * @stability experimental
 * @experimental — stable-by target: 2027-Q2
 */
export function validateMaterial(value: unknown): MaterialSpec | string {
    if (!isObject(value)) return 'A material is an object.';
    const o = value;
    if (typeof o.id !== 'string' || o.id === '') return 'A material needs an id.';
    const id = o.id;
    if (typeof o.name !== 'string' || o.name === '') return `Material ${id} needs a name.`;
    if (o.direction !== 'grain' && o.direction !== 'warp' && o.direction !== 'none') {
        return `Material ${id}: direction is 'grain', 'warp' or 'none'.`;
    }
    if (!isObject(o.stretch)) return `Material ${id} needs stretch limits.`;
    const along = readStrainLimit(id, 'along', o.stretch.along);
    if (typeof along === 'string') return along;
    const across = readStrainLimit(id, 'across', o.stretch.across);
    if (typeof across === 'string') return across;
    const spec: { -readonly [K in keyof MaterialSpec]: MaterialSpec[K] } = {
        id, name: o.name, direction: o.direction, stretch: { along, across },
        seams: [], stock: { form: 'roll', width: 1 }, thickness: 0, kerf: 0,
    };
    if (o.direction === 'none' && (along.tension !== across.tension || along.compression !== across.compression)) {
        return `Material ${id} has no main direction, so its along and across limits must be equal.`;
    }
    if (o.bias !== undefined) {
        const b = o.bias;
        // `maxShear` (radians) is the key's earlier name, still read so a library written before it loads.
        const shear = isObject(b) ? radiansOperand(b, 'maxShearDegrees', 'maxShear') : undefined;
        if (!(shear !== undefined && shear > 0 && shear < Math.PI / 2)) {
            return `Material ${id}: bias.maxShearDegrees must be an angle between 0 and 90 degrees.`;
        }
        const degrees = (b as { maxShearDegrees?: unknown }).maxShearDegrees;
        spec.bias = withEarlierValues({ maxShearDegrees: typeof degrees === 'number' ? degrees : toDegrees(shear) }, { maxShear: shear });
    }
    // `fibreStrain` is the key's earlier spelling, still read so a library
    // written before the rename loads.
    const fiberStrain = o.fiberStrain ?? o.fibreStrain;
    if (fiberStrain !== undefined) {
        if (!isFraction(fiberStrain)) return `Material ${id}: fiberStrain must be a strain from 0 to below 1.`;
        spec.fiberStrain = fiberStrain;
    }
    if (o.bend !== undefined) {
        const b = o.bend;
        if (!isObject(b) || !isLength(b.axisAlong) || !isLength(b.axisAcross)) {
            return `Material ${id}: bend needs positive axisAlong and axisAcross radii.`;
        }
        if (o.direction === 'none' && b.axisAlong !== b.axisAcross) {
            return `Material ${id} has no main direction, so its two bend radii must be equal.`;
        }
        spec.bend = { axisAlong: b.axisAlong, axisAcross: b.axisAcross };
    }
    if (o.compensation !== undefined) {
        const c = o.compensation;
        if (!isObject(c) || !isFraction(c.along) || !isFraction(c.across) || typeof c.decompensateFixedEdges !== 'boolean') {
            return `Material ${id}: compensation needs along and across fractions and decompensateFixedEdges.`;
        }
        spec.compensation = { along: c.along, across: c.across, decompensateFixedEdges: c.decompensateFixedEdges };
    }
    const seams = readSeams(id, o.seams);
    if (typeof seams === 'string') return seams;
    spec.seams = seams;
    const stock = readStock(id, o.stock);
    if (typeof stock === 'string') return stock;
    spec.stock = stock;
    if (!isLength(o.thickness)) return `Material ${id}: thickness must be a positive length.`;
    spec.thickness = o.thickness;
    if (!(typeof o.kerf === 'number' && Number.isFinite(o.kerf) && o.kerf >= 0)) return `Material ${id}: kerf must be a length of 0 or more.`;
    if (2 * o.kerf >= stock.width) return `Material ${id}: the kerf leaves no stock.`;
    spec.kerf = o.kerf;
    if (o.source !== undefined) {
        if (typeof o.source !== 'string') return `Material ${id}: source is text.`;
        spec.source = o.source;
    }
    return spec;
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
        /** Why it did not validate, in a sentence. */
        readonly reason: string;
    }[];
} {
    const list = Array.isArray(json) ? json : isObject(json) && Array.isArray(json.materials) ? json.materials : null;
    if (!list) return { materials: [], errors: [{ index: -1, reason: 'A material library is an array, or an object with a materials array.' }] };
    const materials: MaterialSpec[] = [];
    const errors: { index: number; reason: string }[] = [];
    const seen = new Set<string>();
    list.forEach((entry, index) => {
        const m = validateMaterial(entry);
        if (typeof m === 'string') { errors.push({ index, reason: m }); return; }
        if (seen.has(m.id)) { errors.push({ index, reason: `Material ${m.id} is listed twice; the first is kept.` }); return; }
        seen.add(m.id);
        materials.push(m);
    });
    return { materials, errors };
}

/**
 * {@link validateMaterialLibrary}'s earlier name, kept until 0.3.0 (as
 * `./experimental` keeps the material names).
 * @deprecated Use {@link validateMaterialLibrary}: the same check, named for
 * what it does (it takes parsed JSON, not a file).
 *
 * @since 2026-Q4
 * @stability experimental
 * @experimental — stable-by target: 2027-Q2
 */
export function readMaterialLibrary(json: unknown): ReturnType<typeof validateMaterialLibrary> {
    return validateMaterialLibrary(json);
}
