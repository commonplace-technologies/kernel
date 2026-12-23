// The kernel package's `./fabrication` entry,
// `@commonplace-technologies/kernel/fabrication`: a face cut from a
// material. Each verb names the face by its id and the material it is cut
// from, and leaves every choice a user makes (the grain, the seam type, the
// mark spacing) to the host: `planCuts(mesh, { faceId, material }, options)`.
// Materials and stock are data (ADR-303); the checks read them. A host
// loads this entry only if it imports it.

// Cutting a face from a material.
export { checkMemberTwist, cutPlanJson, patternMembrane, patternWoven, placeReliefSlit, planCuts } from '../core/kernelFabrication';
export type {
    CutPiece,
    CutPlan,
    CutPlanOptions,
    CutSeam,
    FlatPoint,
    GrainPlacement,
    MembraneOptions,
    MembranePanel,
    MembranePattern,
    ReliefSlit,
    ReliefSlitOptions,
    SlitWedge,
    StrainUse,
    WovenOptions,
    WovenPanel,
    WovenPattern,
} from '../core/kernelFabrication';
export type { FabricationRefusalCode } from '../core/analysis/FabricationRefusal';

// Linear stock (lumber) and the checks a framing member makes against it.
export { LINEAR_STOCK_LIBRARY, checkMemberCurve, linearStockById, pickStockLength, validateLinearStock } from '../core/analysis/LinearStock';
export type { LinearStock, MemberTwistCheck, StockLength } from '../core/analysis/LinearStock';

// Materials and sheet stock as data, and the checks that read them
// (ADR-303).
export {
    bendRadiusAt,
    materialFromSheetStock,
    sheetStockFromMaterial,
    strainLimitAt,
    validateMaterial,
    validateMaterialLibrary,
} from '../core/analysis/Material';
export type { MaterialSpec, SeamSpec, SeamType, StockForm, StrainLimit } from '../core/analysis/Material';
export { bendMargin, requiredBendRadius, validateSheetStock } from '../core/analysis/SheetStock';
export type {
    BendMargin,
    FaceBendCheck,
    FaceBendOptions,
    FaceTwistCheck,
    SheetBuildCheck,
    SheetStock,
} from '../core/analysis/SheetStock';
export type { BuildClass } from '../core/analysis/Buildability';
export {
    checkFaceBend,
    checkFaceTwist,
    checkMaterialBend,
    checkMaterialBuild,
    checkMaterialTwist,
    checkSheetBuild,
} from '../core/kernelFaceChecks';
export { thickenPattern } from '../core/analysis/ThickPattern';
export { springback } from '../core/analysis/Springback';
export type { Springback } from '../core/analysis/Springback';
export type { FoldDeduction, PatternMaterial, ThickPatternResult } from '../core/analysis/ThickPattern';
