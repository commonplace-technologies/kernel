/**
 * ADR-113 D2: sheet stock as data, and the bend-radius check against it
 * (D3's buildability margin for bent sheets).
 *
 * A {@link SheetStock} is one material a panel or a course is cut from:
 * its sheet size, thickness, face-grain direction, the smallest radius it
 * can be cold bent to with the bend axis along and across the grain, and
 * the kerf of the cut. Lengths are model lengths (meters). The kernel
 * ships no stock: a host reads its stock from a material library
 * (`sheetStockFromMaterial`) or from JSON with {@link validateSheetStock}.
 *
 * The bend axis of a developable face is its ruling: the direction in
 * which the surface does not curve. {@link requiredBendRadius} reads the
 * stock's radius for an axis at a given angle to the grain,
 * {@link bendMargin} compares a radius with it, {@link checkFaceBend}
 * samples a face's surface and reports its worst point, and
 * {@link checkCourseBend} does so for every piece of a course.
 * {@link maxCourseSize} is the largest strip one sheet gives.
 * @module
 */
import { toDegrees } from '../math/Degrees';
import { Vector3 } from '../math/linear';
import type { Face, HalfEdge, HalfEdgeMesh } from '../half-edge/HalfEdgeMesh';
import { faceModel } from '../math/CurveSurfaceIntersection';
import { cachedFaceModel } from '../math/FaceModelCache';
import type { SurfaceEval } from '../math/CurveSurfaceSolve';
import { projectToSurface } from '../math/SurfaceProjection';
import { toVector3, type Vector3Like } from '../math/Vec3Like';
import type { Point3 } from '../half-edge/KernelQuery';
import { ANGULAR_RESOLUTION, RESOLUTION_REL } from '../math/tolerances/basis';
import { TOLERANCES } from '../math/KernelTolerances';
import { bendAt } from './CurvatureField';
import { buildClassOf, type BuildClass } from './Buildability';
import { goreSplit, splitToTolerance } from './StripSplit';
import { bendRadiusAtRadians, isKFactor, materialFromSheetStock, refusalOf, stockFaults, strainLimitAtRadians, type MaterialSpec, type StockFault } from './Material';
import type { Refusal } from '../kernelShapes';
import { isSaid, say } from '../messages/say';
import * as libm from '../math/fdlibm';

/**
 * One sheet material (ADR-113 D2). Every length is in model units
 * (meters).
 * @since 2026-Q4
 * @stability experimental
 * @experimental — stable-by target: 2027-Q2
 */
export interface SheetStock {
    /** Stable key a document stores (`'ply-birch-18'`). */
    readonly id: string;
    /** What the user reads (`'Birch plywood 18 mm, 2440 × 1220'`). */
    readonly name: string;
    /** The sheet's long side; the face grain runs along it when `grain` is `'length'`. */
    readonly length: number;
    /** The sheet's short side. */
    readonly width: number;
    /** The sheet's thickness. */
    readonly thickness: number;
    /** `'length'`: the face grain runs along the sheet's length. `'none'`: the stock bends alike every way. */
    readonly grain: 'length' | 'none';
    /**
     * The smallest radius the sheet can be cold bent to, with the bend axis
     * (the ruling of the bent face) parallel to the face grain and across
     * it. Plywood bends tighter about an axis along its face grain. For
     * `grain: 'none'` the two are equal.
     */
    readonly minBendRadius: {
        /** With the bend axis along the face grain. */
        readonly axisAlongGrain: number;
        /** With the bend axis across the face grain. */
        readonly axisAcrossGrain: number;
    };
    /**
     * The smallest inside radius the sheet folds to without cracking (on a
     * press brake, or by hand for paper), with the fold's axis along the
     * face grain and across it. A fold takes a set; a bend at
     * `minBendRadius` or gentler springs back. Absent: the stock does not
     * fold (plywood), so its corners are joints between pieces.
     */
    readonly minFoldRadius?: {
        /** With the fold's axis along the face grain. */
        readonly axisAlongGrain: number;
        /** With the fold's axis across the face grain. */
        readonly axisAcrossGrain: number;
    };
    /** The width of material the cut removes (saw blade or CNC tool). */
    readonly kerf: number;
    /**
     * The twist tolerance (ADR-098): the largest relative in-plane strain a
     * flat sheet takes when it is pulled onto a face that does not develop
     * (a hypar's strip, a gore). 0: the stock takes no twist, so such a
     * face is built from strips narrow enough to be flat.
     */
    readonly allowedStrain: number;
    /**
     * Where the neutral layer lies in a bend, as a fraction of the
     * thickness from the inside (0 to ½): the shop's own value for this
     * stock. Absent: DIN 6935 from the bend's radius.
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
 * `value` read as a {@link SheetStock} (a project's own stock, from JSON),
 * or a refusal saying what stops it: `not-an-object`, `missing-field`,
 * `invalid-field` or `inconsistent-fields`, as {@link validateMaterial}.
 * @since 2026-Q4
 * @stability experimental
 * @experimental — stable-by target: 2027-Q2
 */
export function validateSheetStock(value: unknown):
    | {
        /** The value is a sheet stock. */
        readonly ok: true;
        /** The sheet stock. */
        readonly stock: SheetStock;
    }
    | {
        /** It is not. */
        readonly ok: false;
        /** Why: the field that stops it, as a code and a sentence. */
        readonly error: Refusal<'not-an-object' | 'missing-field' | 'invalid-field' | 'inconsistent-fields'>;
    } {
    const s = readSheetStock(value);
    return isSaid(s) ? refusalOf(s) : { ok: true, stock: s };
}

function readSheetStock(value: unknown): SheetStock | StockFault {
    const fault = stockFaults('sheet-stock');
    if (typeof value !== 'object' || value === null) return fault.notAnObject();
    const o = value as Record<string, unknown>;
    if (typeof o.id !== 'string' || o.id === '') return fault.noId();
    const id = o.id;
    if (typeof o.name !== 'string' || o.name === '') return fault.missing(id, 'name');
    const positive = (x: unknown) => typeof x === 'number' && Number.isFinite(x) && x > 0;
    for (const k of ['length', 'width', 'thickness'] as const) {
        if (!positive(o[k])) return fault.invalid(id, k, 'term.rule-positive-length');
    }
    if ((o.width as number) > (o.length as number)) return say('inconsistent-fields#short-side', { kind: 'term.sheet-stock', id });
    if (o.grain !== 'length' && o.grain !== 'none') return fault.invalid(id, 'grain', 'term.rule-grain');
    const r = o.minBendRadius as Record<string, unknown> | undefined;
    if (typeof r !== 'object' || r === null) return fault.missing(id, 'minBendRadius');
    for (const k of ['axisAlongGrain', 'axisAcrossGrain'] as const) {
        if (!positive(r[k])) return fault.invalid(id, `minBendRadius.${k}`, 'term.rule-positive-length');
    }
    if (o.grain === 'none' && r.axisAlongGrain !== r.axisAcrossGrain) return say('inconsistent-fields#radii-equal', { kind: 'term.sheet-stock', id });
    const f = o.minFoldRadius as Record<string, unknown> | undefined;
    if (f !== undefined) {
        if (typeof f !== 'object' || f === null) return fault.invalid(id, 'minFoldRadius', 'term.rule-fold-radius');
        for (const k of ['axisAlongGrain', 'axisAcrossGrain'] as const) {
            if (!(typeof f[k] === 'number' && Number.isFinite(f[k]) && (f[k] as number) >= 0)) return fault.invalid(id, `minFoldRadius.${k}`, 'term.rule-length-or-zero');
        }
        if (o.grain === 'none' && f.axisAlongGrain !== f.axisAcrossGrain) return say('inconsistent-fields#radii-equal', { kind: 'term.sheet-stock', id });
    }
    if (!(typeof o.kerf === 'number' && Number.isFinite(o.kerf) && o.kerf >= 0)) return fault.invalid(id, 'kerf', 'term.rule-length-or-zero');
    if (2 * (o.kerf as number) >= (o.width as number)) return say('inconsistent-fields#kerf', { kind: 'term.sheet-stock', id });
    if (!(typeof o.allowedStrain === 'number' && Number.isFinite(o.allowedStrain) && o.allowedStrain >= 0 && o.allowedStrain < 1)) {
        return fault.invalid(id, 'allowedStrain', 'term.rule-strain');
    }
    if (o.kFactor !== undefined && !isKFactor(o.kFactor)) return fault.invalid(id, 'kFactor', 'term.rule-k-factor');
    for (const k of ['yieldStrength', 'elasticModulus'] as const) {
        if (o[k] !== undefined && !positive(o[k])) return fault.invalid(id, k, 'term.rule-stress');
    }
    if (o.source !== undefined && typeof o.source !== 'string') return fault.invalid(id, 'source', 'term.rule-text');
    return {
        id, name: o.name,
        length: o.length as number, width: o.width as number, thickness: o.thickness as number,
        grain: o.grain,
        minBendRadius: { axisAlongGrain: r.axisAlongGrain as number, axisAcrossGrain: r.axisAcrossGrain as number },
        ...(f !== undefined ? { minFoldRadius: { axisAlongGrain: f.axisAlongGrain as number, axisAcrossGrain: f.axisAcrossGrain as number } } : {}),
        kerf: o.kerf as number,
        allowedStrain: o.allowedStrain,
        ...(o.kFactor !== undefined ? { kFactor: o.kFactor as number } : {}),
        ...(o.yieldStrength !== undefined ? { yieldStrength: o.yieldStrength as number } : {}),
        ...(o.elasticModulus !== undefined ? { elasticModulus: o.elasticModulus as number } : {}),
        ...(typeof o.source === 'string' ? { source: o.source } : {}),
    };
}

/**
 * The smallest radius `stock` can be bent to about an axis at
 * `grain.grainDegrees` from its face grain: the two published radii
 * blended by `cos²` and `sin²` of the angle, so it moves monotonically
 * from the along-grain radius (angle 0) to the across-grain radius
 * (angle π/2) and is never laxer than the laxer of the two. With the
 * angle `null` (grain not known), the stricter of the two.
 * @since 2026-Q4
 * @stability experimental
 * @experimental — stable-by target: 2027-Q2
 */
export function requiredBendRadius(stock: SheetStock, grain: {
    /** The axis angle from the main direction, in degrees. */
    readonly grainDegrees: number;
} | null): number {
    const axisAngleToGrain = grain === null ? null : grain.grainDegrees / 180 * Math.PI;
    const { axisAlongGrain: along, axisAcrossGrain: across } = stock.minBendRadius;
    if (stock.grain === 'none') return Math.max(along, across);
    if (axisAngleToGrain === null) return Math.max(along, across);
    const c = libm.cos(axisAngleToGrain);
    const c2 = c * c;
    return along * c2 + across * (1 - c2);
}

/**
 * How a bend compares with its stock: `margin = radius / required − 1`,
 * so a bend at exactly the stock's radius has margin 0 and one twice as
 * gentle has margin 1. `ok` is a margin of 0 or more, to rounding.
 * @since 2026-Q4
 * @stability experimental
 * @experimental — stable-by target: 2027-Q2
 */
export interface BendMargin {
    /** The bend's radius; `Infinity` for a flat sheet. */
    readonly radius: number;
    /** The smallest radius the stock bends to about this axis. */
    readonly required: number;
    /** `radius / required − 1`: 0 at the limit, negative past it. */
    readonly margin: number;
    /** Whether the margin is 0 or more, to rounding. */
    readonly ok: boolean;
}

/**
 * {@link BendMargin} of a bend of `radius` about an axis at
 * `grain.grainDegrees` from `stock`'s grain (`null`: not known, the
 * stricter radius). A flat sheet is `radius = Infinity`.
 * @since 2026-Q4
 * @stability experimental
 * @experimental — stable-by target: 2027-Q2
 */
export function bendMargin(stock: SheetStock, radius: number, grain: {
    /** The axis angle from the main direction, in degrees. */
    readonly grainDegrees: number;
} | null): BendMargin {
    return marginAgainst(radius, requiredBendRadius(stock, grain));
}

/** A bend of `radius` against a `required` radius; `required` 0 (a limp material) is never tight. */
function marginAgainst(radius: number, required: number): BendMargin {
    const margin = radius === Infinity || !(required > 0) ? Infinity : radius / required - 1;
    return { radius, required, margin, ok: margin >= -RESOLUTION_REL };
}

/**
 * The largest strip one sheet of `stock` gives: its flat `width` and the
 * `length` of the longest piece, a kerf's clearance kept from each sheet
 * edge. `'along-course'` lays the course's length along the face grain
 * (the sheet's length), `'across-course'` across it. Stock with no grain
 * always runs the course along the sheet's length. A longer course is
 * spliced from several pieces.
 * @internal
 */
export function maxCourseSize(
    stock: SheetStock,
    grain: 'along-course' | 'across-course',
): { width: number; length: number } {
    const long = stock.length - 2 * stock.kerf;
    const short = stock.width - 2 * stock.kerf;
    if (stock.grain === 'none' || grain === 'along-course') return { width: short, length: long };
    return { width: long, length: short };
}

/**
 * A face's bend against a stock: the sample with the worst margin, where
 * it is, and the bend axis there (the ruling, a unit vector).
 * `tightestRadius` is the smallest radius anywhere on the face, which can
 * be at another sample when the grain varies. A flat face reads
 * `Infinity` radii, no point, and `ok`.
 * @since 2026-Q4
 * @stability experimental
 * @experimental — stable-by target: 2027-Q2
 */
export interface FaceBendCheck extends BendMargin {
    /** The face checked. */
    readonly faceId: string;
    /** The smallest bend radius anywhere on the face. */
    readonly tightestRadius: number;
    /** Where the worst margin is, or `null` on a flat face. */
    readonly at: Point3 | null;
    /** The bend axis there, a unit vector along the ruling, or `null` on a flat face. */
    readonly bendAxis: Point3 | null;
    /** The angle of the bend axis to the grain there, in degrees; `null` when the grain is not known. */
    readonly grainDegrees: number | null;
}

/** A bend check with the axis's angle to the grain, given in radians, in degrees. */
function bendCheck(c: Omit<FaceBendCheck, 'grainDegrees'>, angle: number | null): FaceBendCheck {
    return { ...c, grainDegrees: angle === null ? null : toDegrees(angle) };
}

/**
 * Options of {@link checkFaceBend}.
 * @since 2026-Q4
 * @stability experimental
 * @experimental — stable-by target: 2027-Q2
 */
export interface FaceBendOptions {
    /**
     * The face grain's direction in model space; at each sample it is
     * projected into the face's tangent plane. Not given (or normal to the
     * face there): the stricter of the stock's two radii.
     */
    readonly grain?: Vector3Like;
}

/**
 * Samples along each side of a face's parameter domain the bend check reads.
 * @internal
 */
export const BEND_SAMPLES_PER_SIDE = 9;

/**
 * The bend of `face` against `stock` (ADR-113 D3's bend-radius margin):
 * the surface is sampled on a {@link BEND_SAMPLES_PER_SIDE}-square grid
 * of its domain (a trimmed patch, on the part of the domain its boundary
 * spans), and at each sample the larger principal curvature gives the
 * radius and the least-curved direction the bend axis. `null` when the
 * face's surface cannot be read. A singular sample (a cone's apex) is
 * skipped; its neighbors carry the tightening radius.
 *
 * The check reads curvature, so it applies to any face. A face that is
 * not developable is not a bent sheet whatever its margin: read the
 * class first (`buildClassOf`).
 * @since 2026-Q4
 * @stability experimental
 * @experimental — stable-by target: 2027-Q2
 */
export function checkFaceBend(
    mesh: HalfEdgeMesh,
    face: Face,
    stock: SheetStock,
    options: FaceBendOptions = {},
): FaceBendCheck | null {
    return checkMaterialBend(mesh, face, materialFromSheetStock(stock), options);
}

/**
 * {@link checkFaceBend} against a {@link MaterialSpec}: the radius it
 * needs about each sample's bend axis is {@link bendRadiusAt} at that
 * axis's angle to the material's main direction (`options.grain`). A limp
 * material (no `bend`) takes any radius: the check reads the face but
 * always passes, with `required` 0.
 * @since 2026-Q4
 * @stability experimental
 * @experimental — stable-by target: 2027-Q2
 */
export function checkMaterialBend(
    mesh: HalfEdgeMesh,
    face: Face,
    material: MaterialSpec,
    options: FaceBendOptions = {},
): FaceBendCheck | null {
    const flat: FaceBendCheck = bendCheck({
        faceId: face.id, radius: Infinity, required: bendRadiusAtRadians(material, null), margin: Infinity, ok: true,
        tightestRadius: Infinity, at: null, bendAxis: null,
    }, null);
    if (face.surface.kind === 'planar') return flat;
    const model = cachedFaceModel(face, { faces: mesh.faces }, faceModel);
    if (typeof model === 'string') return null;
    if (model.plane || !model.surf) return flat;
    const surf = model.surf;
    const box = sampleDomain(face, surf);
    const grain = options.grain ? toVector3(options.grain).clone() : null;
    if (grain && !(grain.lengthSq() > 0)) return null;
    grain?.normalize();
    let worst: FaceBendCheck | null = null;
    let worstAngle: number | null = null;
    let tightest = Infinity;
    let read = 0;
    const n = BEND_SAMPLES_PER_SIDE;
    const gt = new Vector3();
    for (let i = 0; i < n; i++) {
        const u = box.u0 + (box.u1 - box.u0) * (i / (n - 1));
        for (let j = 0; j < n; j++) {
            const v = box.v0 + (box.v1 - box.v0) * (j / (n - 1));
            const b = bendAt(surf, u, v);
            if (!b) continue;
            read++;
            const radius = b.kMax > 0 ? 1 / b.kMax : Infinity;
            tightest = Math.min(tightest, radius);
            let angle: number | null = null;
            if (grain) {
                gt.copy(grain).addScaledVector(b.normal, -grain.dot(b.normal));
                const len = gt.length();
                if (len > ANGULAR_RESOLUTION) angle = libm.acos(Math.min(1, Math.abs(gt.dot(b.axis)) / len));
            }
            const m = marginAgainst(radius, bendRadiusAtRadians(material, angle));
            if (!worst || m.margin < worst.margin) {
                worst = bendCheck({
                    faceId: face.id, ...m, tightestRadius: 0,
                    at: pointOf(surf.point(u, v)), bendAxis: pointOf(b.axis),
                }, angle);
                worstAngle = angle;
            }
        }
    }
    if (read === 0 || !worst) return null;
    if (worst.radius === Infinity) return flat;
    return bendCheck({ ...worst, tightestRadius: tightest }, worstAngle);
}

/** A kernel vector as a read-only `[x, y, z]` a host keeps. */
const pointOf = (v: Vector3): Point3 => [v.x, v.y, v.z];

/**
 * The part of `surf`'s domain the face covers: the whole domain, or for a
 * trimmed patch (whose host runs past its boundary) the box of its outer
 * boundary's vertices projected onto the host, when that box is not
 * degenerate.
 */
function sampleDomain(face: Face, surf: SurfaceEval): { u0: number; u1: number; v0: number; v1: number } {
    const whole = { u0: surf.u0, u1: surf.u1, v0: surf.v0, v1: surf.v1 };
    if (face.surface.kind !== 'trimmed-patch' || !face.outerLoop) return whole;
    let u0 = Infinity, u1 = -Infinity, v0 = Infinity, v1 = -Infinity;
    let h: HalfEdge | null = face.outerLoop;
    let seed: { u: number; v: number } | undefined;
    do {
        const uv = projectToSurface(surf, h.vertex.position, seed);
        seed = { u: uv.u, v: uv.v };
        u0 = Math.min(u0, uv.u); u1 = Math.max(u1, uv.u);
        v0 = Math.min(v0, uv.v); v1 = Math.max(v1, uv.v);
        h = h.next;
    } while (h && h !== face.outerLoop);
    if (!(u1 > u0) || !(v1 > v0)) return whole;
    return { u0, u1, v0, v1 };
}

/**
 * A course's bend against a stock: each piece's {@link FaceBendCheck}
 * (`null` where a piece cannot be read) and the worst of them.
 * @internal
 */
export interface CourseBendCheck {
    readonly pieces: readonly (FaceBendCheck | null)[];
    /** The piece with the worst margin; `null` when no piece could be read. */
    readonly worst: FaceBendCheck | null;
    /** Every piece read and within its stock's radius. */
    readonly ok: boolean;
}

/**
 * {@link checkFaceBend} for every piece of a course, the grain of each
 * from `grainOf` (for a course cut along the grain, the piece's
 * along-course direction; `undefined`: not known).
 * @internal
 */
export function checkCourseBend(
    mesh: HalfEdgeMesh,
    faces: readonly Face[],
    stock: SheetStock,
    grainOf: (face: Face) => Vector3Like | undefined,
): CourseBendCheck {
    const pieces = faces.map((f) => {
        const grain = grainOf(f);
        return checkFaceBend(mesh, f, stock, grain ? { grain } : {});
    });
    let worst: FaceBendCheck | null = null;
    for (const p of pieces) if (p && (!worst || p.margin < worst.margin)) worst = p;
    return { pieces, worst, ok: pieces.length > 0 && pieces.every((p) => p !== null && p.ok) };
}

/**
 * A face that does not develop, against a stock's twist tolerance
 * (ADR-113 D3, ADR-098): the fewest strips (a twisted ruled face, cut
 * along its rulings) or gores (a doubly curved patch) each within the
 * stock's {@link SheetStock.allowedStrain}, and the worst strain among
 * them. `pieces` 1 is one panel pulled onto the face. `ok` is `false`
 * when the strip cap was reached before the strain was met.
 * @since 2026-Q4
 * @stability experimental
 * @experimental — stable-by target: 2027-Q2
 */
export interface FaceTwistCheck {
    /** The face checked. */
    readonly faceId: string;
    /** How the face is cut: `strips` along its rulings, or `gores` of a doubly curved patch. */
    readonly route: 'strips' | 'gores';
    /** The fewest pieces; 1 is one panel pulled onto the face. */
    readonly pieces: number;
    /** The worst relative strain of any piece. */
    readonly strain: number;
    /** The strain the stock allows. */
    readonly allowed: number;
    /** Whether every piece is within `allowed`. */
    readonly ok: boolean;
}

/**
 * {@link FaceTwistCheck} of `face` against `stock`; `null` when the face
 * is neither a rail pair nor a bicubic patch, or a piece cannot be laid
 * flat. A stock that takes no twist is read at the ADR-098 default,
 * since only a flat piece meets a strain of exactly 0.
 * @since 2026-Q4
 * @stability experimental
 * @experimental — stable-by target: 2027-Q2
 */
export function checkFaceTwist(face: Face, stock: SheetStock): FaceTwistCheck | null {
    return checkMaterialTwist(face, materialFromSheetStock(stock));
}

/**
 * {@link checkFaceTwist} against a {@link MaterialSpec}: the strips are
 * cut to the material's stricter strain, tension or compression, along
 * or across (strips are not yet steered by the material's direction).
 * @since 2026-Q4
 * @stability experimental
 * @experimental — stable-by target: 2027-Q2
 */
export function checkMaterialTwist(face: Face, material: MaterialSpec): FaceTwistCheck | null {
    const limit = strainLimitAtRadians(material, null);
    const allowed = Math.min(limit.tension, limit.compression);
    const tol = { mode: 'strain' as const, value: allowed > 0 ? allowed : DEFAULT_TWIST_FLOOR };
    const strips = splitToTolerance(face, tol);
    if (strips) {
        return { faceId: face.id, route: 'strips', pieces: strips.strips, strain: strips.strain.relative, allowed, ok: strips.withinTolerance };
    }
    const gores = goreSplit(face, tol);
    if (gores) {
        return { faceId: face.id, route: 'gores', pieces: gores.gores.length, strain: gores.strain.relative, allowed, ok: gores.withinTolerance };
    }
    return null;
}

/**
 * The strain a no-twist stock's strips are cut to: flat to rounding is
 * out of reach for a sampled strip, so the planarity a flat face is held
 * to (`FACE_PLANARITY_REL`'s band) stands in for 0.
 * @internal
 */
export const DEFAULT_TWIST_FLOOR = TOLERANCES.facePlanarity;

/**
 * What {@link checkSheetBuild} and {@link checkMaterialBuild} read of a
 * face: its class, its bend against the stock (`null` where the surface
 * cannot be read), and for a face that does not develop, its twist check
 * (`null` on a planar or developable face).
 * @since 2026-Q4
 * @stability experimental
 * @experimental — stable-by target: 2027-Q2
 */
export interface SheetBuildCheck {
    /** How the face is built. */
    readonly buildClass: BuildClass;
    /** The face's bend against the stock, or `null` where its surface cannot be read. */
    readonly bend: FaceBendCheck | null;
    /** The twist check of a face that does not develop, or `null` on a planar or developable face. */
    readonly twist: FaceTwistCheck | null;
}

/**
 * How `face` is built from `stock` (ADR-113 D3 with its stock): its class,
 * the bend check, and for a twisted or doubly curved face, which is not
 * one bent sheet, the twist check as well. Both bind: the twist check's
 * strips meet the stock's strain, but each strip still bends to the
 * face's curvature, which no strip count relaxes. On such a face the
 * bend reads the stricter of the stock's two radii (no grain). `null`
 * when the class cannot be read.
 * @since 2026-Q4
 * @stability experimental
 * @experimental — stable-by target: 2027-Q2
 */
export function checkSheetBuild(
    mesh: HalfEdgeMesh,
    face: Face,
    stock: SheetStock,
    options: FaceBendOptions = {},
): SheetBuildCheck | null {
    return checkMaterialBuild(mesh, face, materialFromSheetStock(stock), options);
}

/**
 * {@link checkSheetBuild} against a {@link MaterialSpec}, with
 * {@link checkMaterialBend} and {@link checkMaterialTwist}.
 * @since 2026-Q4
 * @stability experimental
 * @experimental — stable-by target: 2027-Q2
 */
export function checkMaterialBuild(
    mesh: HalfEdgeMesh,
    face: Face,
    material: MaterialSpec,
    options: FaceBendOptions = {},
): SheetBuildCheck | null {
    const buildClass = buildClassOf(mesh, face);
    if (!buildClass) return null;
    let read = face;
    if (face.surface.kind === 'host-patch') {
        const host = mesh.faces.get(face.surface.hostFaceId);
        if (!host) return null;
        read = host;
    }
    if (buildClass !== 'planar' && buildClass !== 'developable') {
        // A twisted sheet is bent too, whatever its strip count: a strip
        // keeps the surface's curvature, so the stock's radius binds as it
        // does on a developable face. A saddle bends about both principal
        // axes, square to each other, so the grain helps neither: the
        // stricter radius is read.
        return { buildClass, bend: checkMaterialBend(mesh, read, material), twist: checkMaterialTwist(read, material) };
    }
    return { buildClass, bend: checkMaterialBend(mesh, read, material, options), twist: null };
}
