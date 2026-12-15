/**
 * Reading an IFC file's entities (ISO 16739, in the ISO 10303-21 encoding
 * `StepFile.ts` reads): attribute access by position, points, directions,
 * placements as matrices, and the file's units. IFC names no attribute
 * `name` on its geometric items, so its positions are its own, not
 * AP214's; every position used here is the one in the IFC2X3, IFC4 and
 * IFC4X3 schemas alike unless a comment says otherwise.
 * @internal
 */
import { partArgs, type StepEntity, type StepFile, type StepValue } from '../StepFile';
import { RESOLUTION_REL, TINY } from '../../math/tolerances/basis';
import { hypot3 } from '../../math/hypot';
import { CONVERSION_UNITS, IfcRuleLog } from './ifcRules';
import { IFC_UNIT_FACTOR_REL } from '../../math/tolerances/io';

/**
 * Column-major 4×4.
 * @internal
 */
export type Mat4 = number[];
/** @internal */
export type V3 = [number, number, number];

/** @internal */
export const IDENTITY: Mat4 = [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1];

/**
 * An entity, or a value in it, the reader does not read: `entity` names
 * what (an IFC type, upper case), `why` says why in a few words.
 * @internal
 */
export class IfcUnsupported extends Error {
    readonly entity: string;
    readonly why: string;
    constructor(entity: string, why: string) {
        super(`${entity}: ${why}`);
        this.entity = entity;
        this.why = why;
        this.name = 'IfcUnsupported';
    }
}

/** @internal */
export const refId = (v: StepValue | undefined): number | null => (v?.k === 'ref' ? v.id : null);
/** @internal */
export const listOf = (v: StepValue | undefined): readonly StepValue[] => (v?.k === 'list' ? v.items : []);
/** @internal */
export const str = (v: StepValue | undefined): string => (v?.k === 'str' ? v.v : '');
/** @internal */
export const isTrue = (v: StepValue | undefined): boolean => v?.k === 'enum' && v.v === 'T';
/** @internal */
export const isFalse = (v: StepValue | undefined): boolean => v?.k === 'enum' && v.v === 'F';
/**
 * A number, bare or typed (`IFCPARAMETERVALUE(1.5)`, `IFCLENGTHMEASURE(3.)`), or null.
 * @internal
 */
export const num = (v: StepValue | undefined): number | null =>
    v?.k === 'num' ? v.v : v?.k === 'typed' && v.args[0]?.k === 'num' ? v.args[0].v : null;

/** @internal */
export function mul(a: Mat4, b: Mat4): Mat4 {
    const out = new Array(16).fill(0);
    for (let c = 0; c < 4; c++) for (let r = 0; r < 4; r++) for (let k = 0; k < 4; k++) out[c * 4 + r] += a[k * 4 + r] * b[c * 4 + k];
    return out;
}

/**
 * The inverse of an affine matrix (its last row 0 0 0 1).
 * @internal
 */
export function invertAffine(m: Mat4): Mat4 {
    const [a, b, c, d, e, f, g, h, i] = [m[0], m[4], m[8], m[1], m[5], m[9], m[2], m[6], m[10]];
    const A = e * i - f * h, B = -(d * i - f * g), C = d * h - e * g;
    const det = a * A + b * B + c * C;
    if (!Number.isFinite(det) || Math.abs(det) < TINY) throw new IfcUnsupported('IFCCARTESIANTRANSFORMATIONOPERATOR', 'a placement that cannot be inverted');
    const inv = [
        A / det, -(b * i - c * h) / det, (b * f - c * e) / det,
        B / det, (a * i - c * g) / det, -(a * f - c * d) / det,
        C / det, -(a * h - b * g) / det, (a * e - b * d) / det,
    ];
    const t = [m[12], m[13], m[14]];
    const out = [...IDENTITY];
    for (let r = 0; r < 3; r++) {
        for (let k = 0; k < 3; k++) out[k * 4 + r] = inv[r * 3 + k];
        out[12 + r] = -(inv[r * 3] * t[0] + inv[r * 3 + 1] * t[1] + inv[r * 3 + 2] * t[2]);
    }
    return out;
}

/** @internal */
export const apply = (m: Readonly<Mat4>, p: readonly number[]): V3 => [
    m[0] * p[0] + m[4] * p[1] + m[8] * p[2] + m[12],
    m[1] * p[0] + m[5] * p[1] + m[9] * p[2] + m[13],
    m[2] * p[0] + m[6] * p[1] + m[10] * p[2] + m[14],
];
/** @internal */
export const applyDir = (m: Mat4, p: readonly number[]): V3 => [
    m[0] * p[0] + m[4] * p[1] + m[8] * p[2],
    m[1] * p[0] + m[5] * p[1] + m[9] * p[2],
    m[2] * p[0] + m[6] * p[1] + m[10] * p[2],
];
/** @internal */
export const det3 = (m: Mat4): number =>
    m[0] * (m[5] * m[10] - m[9] * m[6]) - m[4] * (m[1] * m[10] - m[9] * m[2]) + m[8] * (m[1] * m[6] - m[5] * m[2]);

/** @internal */
export const dot = (a: readonly number[], b: readonly number[]): number => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
/** @internal */
export const cross = (a: readonly number[], b: readonly number[]): V3 => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
/** @internal */
export const len = (a: readonly number[]): number => hypot3(a[0], a[1], a[2]);
/** @internal */
export function unit(a: readonly number[], what = 'IFCDIRECTION'): V3 {
    const l = len(a);
    if (!(l > 0) || !Number.isFinite(l)) throw new IfcUnsupported(what, 'a direction of no length');
    return [a[0] / l, a[1] / l, a[2] / l];
}

/**
 * The entities of one IFC file, read by reference, with points in the
 * IR's units (`scale` times the file's).
 * @internal
 */
export class IfcModel {
    private readonly placements = new Map<number, Mat4>();
    /** Points read, by number, in the IR's units. */
    private readonly points = new Map<number, V3>();
    /** Faces read, by number (`faceLoops`). */
    private readonly faces = new Map<number, unknown>();
    readonly file: StepFile;
    readonly scale: number;
    readonly radians: number;
    /** Breaks of buildingSMART's rules met while reading (`ifcRules.ts`). */
    readonly rules: IfcRuleLog;
    /** Points closer than this, in the IR's units, are one point (the file's precision, or a floor). */
    readonly eps: number;
    /** Merge groups handed out so far (`ImportFace.mergeGroup`): each terrain region gets its own. */
    mergeGroups = 0;
    constructor(file: StepFile, scale: number, radians: number, eps = 0, rules = new IfcRuleLog()) {
        this.file = file;
        this.scale = scale;
        this.radians = radians;
        this.eps = eps;
        this.rules = rules;
    }

    /** The entity a value refers to; `IfcUnsupported` when it is not a reference to one. */
    entity(v: StepValue | undefined, what: string): StepEntity {
        const id = refId(v);
        const e = id !== null ? this.file.get(id) : undefined;
        if (!e) throw new IfcUnsupported(what, 'a missing reference');
        return e;
    }

    /** The entity a value refers to, or undefined (`$`, or not a reference). */
    maybe(v: StepValue | undefined): StepEntity | undefined {
        const id = refId(v);
        return id !== null ? this.file.get(id) : undefined;
    }

    /** A list of numbers (`(1.,2.,3.)`). */
    nums(v: StepValue | undefined, what: string): number[] {
        const out = listOf(v).map((x) => num(x));
        if (out.some((x) => x === null || !Number.isFinite(x))) throw new IfcUnsupported(what, 'a coordinate that is not a number');
        return out as number[];
    }

    /** An `IfcCartesianPoint`, 2D or 3D, in the IR's units (z 0 for a 2D one). */
    point(v: StepValue | undefined): V3 {
        // Kept by number: a faceted body names each corner from several faces, and the file does not keep what it parses.
        const id = refId(v);
        const known = id !== null ? this.points.get(id) : undefined;
        if (known) return [known[0], known[1], known[2]];
        const e = this.entity(v, 'IFCCARTESIANPOINT');
        if (e.type !== 'IFCCARTESIANPOINT') throw new IfcUnsupported(e.type, 'expected a point');
        const c = this.nums(e.args[0], e.type);
        const p: V3 = [(c[0] ?? 0) * this.scale, (c[1] ?? 0) * this.scale, (c[2] ?? 0) * this.scale];
        this.points.set(e.id, p);
        return [p[0], p[1], p[2]];
    }

    /** Lets go of what was kept by number, once the reading is done. */
    release(): void {
        this.points.clear();
        this.faces.clear();
        this.placements.clear();
    }

    /**
     * An `IfcFace`'s loops as `read` reads them, kept by the face's
     * number: a body a mapped item maps is read once for each element
     * that maps it, and the file does not keep what it parses.
     */
    faceLoops<T>(v: StepValue | undefined, read: (face: StepEntity) => T): T {
        const id = refId(v);
        const known = id !== null ? this.faces.get(id) : undefined;
        if (known !== undefined) return known as T;
        const out = read(this.entity(v, 'IFCFACE'));
        if (id !== null) this.faces.set(id, out);
        return out;
    }

    /** An `IfcDirection` as it is written (not made unit), 2D or 3D. */
    direction(v: StepValue | undefined): V3 {
        const e = this.entity(v, 'IFCDIRECTION');
        if (e.type !== 'IFCDIRECTION') throw new IfcUnsupported(e.type, 'expected a direction');
        const c = this.nums(e.args[0], e.type);
        return [c[0] ?? 0, c[1] ?? 0, c[2] ?? 0];
    }

    /**
     * An `IfcAxis2Placement3D` or `…2D` as a rigid matrix (`$` is the
     * identity). The x axis is the reference direction made square to the
     * z axis, as `IfcFirstProjAxis` defines it.
     */
    axis2(v: StepValue | undefined): Mat4 {
        const e = this.maybe(v);
        if (!e) return [...IDENTITY];
        if (e.type === 'IFCAXIS2PLACEMENT2D') {
            const o = this.point(e.args[0]);
            const xr = this.maybe(e.args[1]) ? this.direction(e.args[1]) : [1, 0, 0];
            const x = unit([xr[0], xr[1], 0], e.type);
            return [x[0], x[1], 0, 0, -x[1], x[0], 0, 0, 0, 0, 1, 0, o[0], o[1], 0, 1];
        }
        if (e.type !== 'IFCAXIS2PLACEMENT3D') throw new IfcUnsupported(e.type, 'expected an axis placement');
        const o = this.point(e.args[0]);
        const z = this.maybe(e.args[1]) ? unit(this.direction(e.args[1]), e.type) : [0, 0, 1] as V3;
        let xr: number[] = this.maybe(e.args[2]) ? this.direction(e.args[2]) : [1, 0, 0];
        let x = projectOff(xr, z);
        if (len(x) < RESOLUTION_REL) { xr = Math.abs(z[0]) < 0.9 ? [1, 0, 0] : [0, 1, 0]; x = projectOff(xr, z); }
        const xu = unit(x, e.type);
        const y = cross(z, xu);
        return [...xu, 0, ...y, 0, ...z, 0, ...o, 1];
    }

    /** Reads an `IfcGridPlacement` (`ifcGridPlacement.ts`), once the reader has set it. */
    grids: ((e: StepEntity, placement: (v: StepValue | undefined) => Mat4) => Mat4) | null = null;

    /** Reads an `IfcLinearPlacement` (`ifcLinearPlacement.ts`), once the reader has set it. */
    linear: ((e: StepEntity, placement: (v: StepValue | undefined) => Mat4) => Mat4) | null = null;

    /** An `IfcLocalPlacement`, `IfcGridPlacement` or `IfcLinearPlacement` chain as one matrix, in the IR's units (memoized). */
    placement(v: StepValue | undefined, depth = 0): Mat4 {
        const e = this.maybe(v);
        if (!e) return [...IDENTITY];
        const known = this.placements.get(e.id);
        if (known) return known;
        if (depth > 64) throw new IfcUnsupported(e.type, 'placements nested more than 64 deep');
        let m: Mat4;
        if (e.type === 'IFCLOCALPLACEMENT') m = mul(this.placement(e.args[0], depth + 1), this.axis2(e.args[1]));
        else if (e.type === 'IFCGRIDPLACEMENT' && this.grids) m = this.grids(e, (p) => this.placement(p, depth + 1));
        else if (e.type === 'IFCLINEARPLACEMENT' && this.linear) m = this.linear(e, (p) => this.placement(p, depth + 1));
        else throw new IfcUnsupported(e.type, 'this placement kind is not read yet');
        this.placements.set(e.id, m);
        return m;
    }

    /**
     * An `IfcCartesianTransformationOperator3D` (or `…NonUniform`) as a
     * matrix: its axes as `IfcBaseAxis` makes them (a mirror allowed), each
     * scaled.
     */
    operator3d(v: StepValue | undefined): Mat4 {
        const e = this.entity(v, 'IFCCARTESIANTRANSFORMATIONOPERATOR3D');
        if (e.type !== 'IFCCARTESIANTRANSFORMATIONOPERATOR3D' && e.type !== 'IFCCARTESIANTRANSFORMATIONOPERATOR3DNONUNIFORM') {
            throw new IfcUnsupported(e.type, 'expected a 3D transformation operator');
        }
        const [a1, a2, origin, sc, a3, sc2, sc3] = e.args;
        const z = this.maybe(a3) ? unit(this.direction(a3), e.type) : [0, 0, 1] as V3;
        let x = projectOff(this.maybe(a1) ? this.direction(a1) : [1, 0, 0], z);
        if (len(x) < RESOLUTION_REL) x = projectOff(Math.abs(z[0]) < 0.9 ? [1, 0, 0] : [0, 1, 0], z);
        const xu = unit(x, e.type);
        const yr = this.maybe(a2) ? this.direction(a2) : cross(z, xu);
        const yd = dot(yr, cross(z, xu)) < 0 ? -1 : 1;
        const y: V3 = cross(z, xu).map((c) => c * yd) as V3;
        const o = this.point(origin);
        const s1 = num(sc) ?? 1;
        const s2 = num(sc2) ?? s1, s3 = num(sc3) ?? s1;
        return [...xu.map((c) => c * s1), 0, ...y.map((c) => c * s2), 0, ...z.map((c) => c * s3), 0, ...o, 1];
    }
}

function projectOff(a: readonly number[], z: readonly number[]): V3 {
    const d = dot(a, z);
    return [a[0] - d * z[0], a[1] - d * z[1], a[2] - d * z[2]];
}

const PREFIX: Record<string, number> = Object.fromEntries(Object.entries({
    EXA: 18, PETA: 15, TERA: 12, GIGA: 9, MEGA: 6, KILO: 3, HECTO: 2, DECA: 1, DECI: -1, CENTI: -2, MILLI: -3, MICRO: -6, NANO: -9, PICO: -12,
}).map(([name, power]) => [name, 10 ** power]));

/** What one named unit is worth in SI (meters, radians), or null. */
function unitValue(file: StepFile, e: StepEntity | undefined, kind: 'LENGTHUNIT' | 'PLANEANGLEUNIT', rules?: IfcRuleLog, depth = 0): number | null {
    if (!e || depth > 4) return null;
    if (e.type === 'IFCSIUNIT') {
        // IfcSIUnit(Dimensions, UnitType, Prefix, Name)
        if (!(e.args[1]?.k === 'enum' && e.args[1].v === kind)) return null;
        const prefix = e.args[2]?.k === 'enum' ? PREFIX[e.args[2].v] ?? 1 : 1;
        const name = e.args[3]?.k === 'enum' ? e.args[3].v : '';
        return (kind === 'LENGTHUNIT' && name === 'METRE') || (kind === 'PLANEANGLEUNIT' && name === 'RADIAN') ? prefix : null;
    }
    if (e.type === 'IFCCONVERSIONBASEDUNIT' || e.type === 'IFCCONVERSIONBASEDUNITWITHOFFSET') {
        // IfcConversionBasedUnit(Dimensions, UnitType, Name, ConversionFactor)
        if (!(e.args[1]?.k === 'enum' && e.args[1].v === kind)) return null;
        const id = refId(e.args[3]);
        const m = id !== null ? file.get(id) : undefined;
        if (!m) return null;
        // IfcMeasureWithUnit(ValueComponent, UnitComponent)
        const v = num(m.args[0]);
        const bid = refId(m.args[1]);
        const per = bid !== null ? unitValue(file, file.get(bid), kind, rules, depth + 1) : null;
        const si = v !== null && per !== null ? v * per : null;
        // PJS001: the name is one of the table's, its factor the table's, on the right SI unit.
        // As the rule checks it: the name in any case, the factor to one part per million.
        const known = CONVERSION_UNITS[str(e.args[2]).toLowerCase()];
        if (si !== null && (!known || known.kind !== kind || Math.abs(si - known.si) > IFC_UNIT_FACTOR_REL * known.si)) rules?.note('PJS001');
        return si;
    }
    return null;
}

/**
 * The project's length and plane angle units, and the precision its 3D
 * model context states (file units, 0 when it states none).
 * @internal
 */
export function ifcUnits(file: StepFile, rules?: IfcRuleLog): { meters: number; radians: number; precision: number; basis: string } {
    let meters: number | null = null, radians: number | null = null;
    let basis = 'the file states no length unit; taken as meters, IFC\'s default';
    for (const ua of file.ofType('IFCUNITASSIGNMENT')) {
        for (const u of listOf(ua.args[0])) {
            const id = refId(u);
            const e = id !== null ? file.get(id) : undefined;
            const m = unitValue(file, e, 'LENGTHUNIT', rules);
            if (m !== null && meters === null) { meters = m; basis = `the project's length unit (${m} m)`; }
            const r = unitValue(file, e, 'PLANEANGLEUNIT', rules);
            if (r !== null && radians === null) radians = r;
        }
        if (meters !== null) break;
    }
    let precision = 0;
    for (const ctx of file.ofType('IFCGEOMETRICREPRESENTATIONCONTEXT')) {
        // IfcGeometricRepresentationContext(ContextIdentifier, ContextType, CoordinateSpaceDimension, Precision, WorldCoordinateSystem, TrueNorth)
        const args = partArgs(ctx, 'IFCGEOMETRICREPRESENTATIONCONTEXT') ?? ctx.args;
        const p = num(args[3]);
        if (p !== null && p > 0 && num(args[2]) === 3) { precision = p; break; }
    }
    return { meters: meters ?? 1, radians: radians ?? 1, precision, basis };
}
