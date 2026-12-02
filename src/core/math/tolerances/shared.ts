/**
 * Named tolerances that more than one area reads (plan
 * 041 P2). Each value is the literal or table entry
 * it replaced, to the bit.
 * @module
 */

import { TOLERANCES } from '../KernelTolerances';
import { CENTRAL_DIFFERENCE_STEP } from './basis';

/**
 * Below this a vector, a radius or a frame axis has no length
 * (`TOLERANCES.zeroVectorLength`). Length in model units. Read by analysis, mcp,
 * scene projection and the verbs. Basis: the table entry.
 * @internal
 */
export const ZERO_VECTOR_LENGTH = TOLERANCES.zeroVectorLength;

/**
 * `1 − |cos θ|` below which two unit directions are parallel, so a frame
 * built on them swaps to its fallback axis (`TOLERANCES.tangentParallelism`).
 * Dimensionless. OffsetSurface, ArrangementFaceSync. Basis: the table entry.
 * @internal
 */
export const TANGENT_PARALLELISM: number = TOLERANCES.tangentParallelism;

/**
 * Central-difference step in a curve's or surface's parameter, absolute in
 * `[0, 1]` or relative to the parameter range. Dimensionless.
 * CurveIntersectionSolver, TangentDevelopableUnfold, hidden line curved.
 * Basis: {@link CENTRAL_DIFFERENCE_STEP} (plan 041 P3, finite-difference
 * class; was 1e-6).
 * @internal
 */
export const CENTRAL_DIFF_STEP = CENTRAL_DIFFERENCE_STEP;
