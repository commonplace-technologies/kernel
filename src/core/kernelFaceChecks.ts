/**
 * The public face checks against a stock or a material, the face named by
 * its id: `checkFaceBend(model, { faceId, stock }, { grain })`. Each still
 * takes the deprecated form with a `Face` object, until 0.2.0 removes it.
 * The checks themselves are in `analysis/SheetStock.ts`.
 */
import type { Face, HalfEdgeMesh } from './half-edge/HalfEdgeMesh';
import type { Model } from './Model';
import { meshOf } from './half-edge/ModelTable';
import type { MaterialSpec } from './analysis/Material';
import { materialFromSheetStock } from './analysis/Material';
import {
    checkMaterialBend as materialBend,
    checkMaterialBuild as materialBuild,
    checkMaterialTwist as materialTwist,
    type FaceBendCheck,
    type FaceBendOptions,
    type FaceTwistCheck,
    type SheetBuildCheck,
    type SheetStock,
} from './analysis/SheetStock';

/** The face an id form names, or the face a deprecated form passed; `null` for an unknown id. */
function faceOf(model: Model | HalfEdgeMesh, operand: Face | { readonly faceId: string }): Face | null {
    return 'faceId' in operand ? meshOf(model).faces.get(operand.faceId) ?? null : operand;
}

/**
 * The bend of a face against a stock (ADR-113 D3's bend-radius margin):
 * its surface sampled on a grid of its domain, and at each sample the
 * larger principal curvature gives the radius and the least-curved
 * direction the bend axis. `null` for an unknown face or one whose surface
 * cannot be read. The check reads curvature, so it applies to any face; a
 * face that does not develop is not a bent sheet whatever its margin.
 * @since 2026-Q4
 * @stability experimental
 * @experimental — stable-by target: 2027-Q2
 */
export function checkFaceBend(model: Model | HalfEdgeMesh, params: {
    /** The face to check, by id. */
    readonly faceId: string;
    /** The stock it is cut from. */
    readonly stock: SheetStock;
}, options?: FaceBendOptions): FaceBendCheck | null;
/** @deprecated Name the face by its id: `checkFaceBend(model, { faceId, stock }, options)`. Removed in 0.2.0. */
export function checkFaceBend(model: Model | HalfEdgeMesh, face: Face, stock: SheetStock, options?: FaceBendOptions): FaceBendCheck | null;
export function checkFaceBend(model: Model | HalfEdgeMesh, a: Face | {
    /** The face to check, by id. */
    readonly faceId: string;
    /** The stock it is cut from. */
    readonly stock: SheetStock;
}, b?: SheetStock | FaceBendOptions, c?: FaceBendOptions): FaceBendCheck | null {
    const mesh = meshOf(model);
    const face = faceOf(mesh, a);
    if (!face) return null;
    const [stock, options] = 'faceId' in a ? [a.stock, b as FaceBendOptions | undefined] : [b as SheetStock, c];
    return materialBend(mesh, face, materialFromSheetStock(stock), options);
}

/**
 * {@link checkFaceBend} against a material: the radius it needs about
 * each sample's bend axis is the material's bend radius at that axis's
 * angle to its main direction (`options.grain`). A limp material (no
 * `bend`) takes any radius: the check reads the face but always passes.
 * @since 2026-Q4
 * @stability experimental
 * @experimental — stable-by target: 2027-Q2
 */
export function checkMaterialBend(model: Model | HalfEdgeMesh, params: {
    /** The face to check, by id. */
    readonly faceId: string;
    /** The material it is made of. */
    readonly material: MaterialSpec;
}, options?: FaceBendOptions): FaceBendCheck | null;
/** @deprecated Name the face by its id: `checkMaterialBend(mesh, { faceId, material }, options)`. Removed in 0.2.0. */
export function checkMaterialBend(model: Model | HalfEdgeMesh, face: Face, material: MaterialSpec, options?: FaceBendOptions): FaceBendCheck | null;
export function checkMaterialBend(model: Model | HalfEdgeMesh, a: Face | {
    /** The face to check, by id. */
    readonly faceId: string;
    /** The material it is made of. */
    readonly material: MaterialSpec;
}, b?: MaterialSpec | FaceBendOptions, c?: FaceBendOptions): FaceBendCheck | null {
    const mesh = meshOf(model);
    const face = faceOf(mesh, a);
    if (!face) return null;
    const [material, options] = 'faceId' in a ? [a.material, b as FaceBendOptions | undefined] : [b as MaterialSpec, c];
    return materialBend(mesh, face, material, options);
}

/**
 * The twist of a face against a stock: the face split into strips (a rail
 * pair) or gores (a bicubic patch) to the stock's allowed strain. `null`
 * for an unknown face, a face of neither kind, or a piece that cannot be
 * laid flat.
 * @since 2026-Q4
 * @stability experimental
 * @experimental — stable-by target: 2027-Q2
 */
export function checkFaceTwist(model: Model | HalfEdgeMesh, params: {
    /** The face to check, by id. */
    readonly faceId: string;
    /** The stock it is cut from. */
    readonly stock: SheetStock;
}): FaceTwistCheck | null;
/** @deprecated Name the face by its id: `checkFaceTwist(mesh, { faceId, stock })`. Removed in 0.2.0. */
export function checkFaceTwist(face: Face, stock: SheetStock): FaceTwistCheck | null;
export function checkFaceTwist(a: Model | HalfEdgeMesh | Face, b: SheetStock | {
    /** The face to check, by id. */
    readonly faceId: string;
    /** The stock it is cut from. */
    readonly stock: SheetStock;
}): FaceTwistCheck | null {
    if ('faceId' in b) {
        const face = faceOf(a as Model | HalfEdgeMesh, b);
        return face ? materialTwist(face, materialFromSheetStock(b.stock)) : null;
    }
    return materialTwist(a as Face, materialFromSheetStock(b));
}

/**
 * {@link checkFaceTwist} against a material: the strips are cut to the
 * material's stricter strain, tension or compression, along or across.
 * @since 2026-Q4
 * @stability experimental
 * @experimental — stable-by target: 2027-Q2
 */
export function checkMaterialTwist(model: Model | HalfEdgeMesh, params: {
    /** The face to check, by id. */
    readonly faceId: string;
    /** The material it is made of. */
    readonly material: MaterialSpec;
}): FaceTwistCheck | null;
/** @deprecated Name the face by its id: `checkMaterialTwist(mesh, { faceId, material })`. Removed in 0.2.0. */
export function checkMaterialTwist(face: Face, material: MaterialSpec): FaceTwistCheck | null;
export function checkMaterialTwist(a: Model | HalfEdgeMesh | Face, b: MaterialSpec | {
    /** The face to check, by id. */
    readonly faceId: string;
    /** The material it is made of. */
    readonly material: MaterialSpec;
}): FaceTwistCheck | null {
    if ('faceId' in b) {
        const face = faceOf(a as Model | HalfEdgeMesh, b);
        return face ? materialTwist(face, b.material) : null;
    }
    return materialTwist(a as Face, b);
}

/**
 * How a face is built from a stock: its class, the bend check, and for a
 * twisted or doubly curved face, which is not one bent sheet, the twist
 * check as well. `null` for an unknown face or when the class cannot be
 * read.
 * @since 2026-Q4
 * @stability experimental
 * @experimental — stable-by target: 2027-Q2
 */
export function checkSheetBuild(model: Model | HalfEdgeMesh, params: {
    /** The face to check, by id. */
    readonly faceId: string;
    /** The stock it is cut from. */
    readonly stock: SheetStock;
}, options?: FaceBendOptions): SheetBuildCheck | null;
/** @deprecated Name the face by its id: `checkSheetBuild(mesh, { faceId, stock }, options)`. Removed in 0.2.0. */
export function checkSheetBuild(model: Model | HalfEdgeMesh, face: Face, stock: SheetStock, options?: FaceBendOptions): SheetBuildCheck | null;
export function checkSheetBuild(model: Model | HalfEdgeMesh, a: Face | {
    /** The face to check, by id. */
    readonly faceId: string;
    /** The stock it is cut from. */
    readonly stock: SheetStock;
}, b?: SheetStock | FaceBendOptions, c?: FaceBendOptions): SheetBuildCheck | null {
    const mesh = meshOf(model);
    const face = faceOf(mesh, a);
    if (!face) return null;
    const [stock, options] = 'faceId' in a ? [a.stock, b as FaceBendOptions | undefined] : [b as SheetStock, c];
    return materialBuild(mesh, face, materialFromSheetStock(stock), options);
}

/**
 * {@link checkSheetBuild} against a material.
 * @since 2026-Q4
 * @stability experimental
 * @experimental — stable-by target: 2027-Q2
 */
export function checkMaterialBuild(model: Model | HalfEdgeMesh, params: {
    /** The face to check, by id. */
    readonly faceId: string;
    /** The material it is made of. */
    readonly material: MaterialSpec;
}, options?: FaceBendOptions): SheetBuildCheck | null;
/** @deprecated Name the face by its id: `checkMaterialBuild(mesh, { faceId, material }, options)`. Removed in 0.2.0. */
export function checkMaterialBuild(model: Model | HalfEdgeMesh, face: Face, material: MaterialSpec, options?: FaceBendOptions): SheetBuildCheck | null;
export function checkMaterialBuild(model: Model | HalfEdgeMesh, a: Face | {
    /** The face to check, by id. */
    readonly faceId: string;
    /** The material it is made of. */
    readonly material: MaterialSpec;
}, b?: MaterialSpec | FaceBendOptions, c?: FaceBendOptions): SheetBuildCheck | null {
    const mesh = meshOf(model);
    const face = faceOf(mesh, a);
    if (!face) return null;
    const [material, options] = 'faceId' in a ? [a.material, b as FaceBendOptions | undefined] : [b as MaterialSpec, c];
    return materialBuild(mesh, face, material, options);
}
