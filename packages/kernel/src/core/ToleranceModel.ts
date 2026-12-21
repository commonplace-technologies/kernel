/**
 * The whole tolerance model of {@link ToleranceContext} as one list
 * (ADR-041, amendments of 2026-10-19): the basis, every user-facing value,
 * every kernel `TOLERANCES` entry, every scale-relative ratio and every
 * named tolerance under `packages/kernel/src/core/math/tolerances/`, with its value, layer
 * and where it is documented. A tolerant-modeling kernel placed behind
 * `IGeometryKernel` is configured from this list, and
 * {@link BODY_PRECISION_STATEMENT} is the model in one paragraph.
 *
 * Kept apart from `ToleranceContext.ts` so the doc strings stay off the
 * first-paint bundle: only a caller that wants the list imports it.
 * @module
 */

import { DEFAULT_TOLERANCES, toleranceContext, type ToleranceConfig, type ToleranceContext, type ScaleRelativeKey } from './ToleranceContext';
import type { ToleranceDimension, ToleranceKey } from './math/KernelTolerances';
import * as basis from './math/tolerances/basis';
import * as courses from './math/tolerances/courses';
import * as folding from './math/tolerances/folding';
import * as halfEdge from './math/tolerances/halfEdge';
import * as io from './math/tolerances/io';
import * as math from './math/tolerances/math';
import * as other from './math/tolerances/other';
import * as scene from './math/tolerances/scene';
import * as shared from './math/tolerances/shared';
import * as sheetReading from './math/tolerances/sheetReading';

/** A value as the decimal literal it is written as (`1e-9`, not `0.000000001`). */
const sci = (x: number): string => x.toExponential();

/**
 * The physical dimension of a tolerance in {@link describeToleranceModel}:
 * the kernel vocabulary (ADR-083 D1) plus the two user-facing kinds the
 * kernel table has no use for — an angle in radians and a screen distance
 * in pixels.
 * @internal
 */
export type ToleranceModelDimension = ToleranceDimension | 'angle' | 'pixels';

/**
 * Which layer of the model a tolerance belongs to.
 * @internal
 */
export type ToleranceLayer = 'basis' | 'user' | 'kernel' | 'scale-relative' | 'named';

/**
 * One tolerance of the model, as {@link describeToleranceModel} lists it.
 * @internal
 */
export interface ToleranceEntry {
  readonly layer: ToleranceLayer;
  /** The `ToleranceConfig` field, `TOLERANCES` key or `*_REL` name. */
  readonly key: string;
  /** The value now in force (for `user`, this context's current value). */
  readonly value: number;
  /**
   * Absent for `named` entries: each one's JSDoc in its module states its
   * dimension and its basis (a quantum, a decade multiple of one, or why it is not on the basis).
   */
  readonly dimension?: ToleranceModelDimension;
  /**
   * For `scale-relative` entries only: the dimension of the tolerance the
   * deriver builds from the ratio (`rel · L` is a length, `rel · L²` an area).
   */
  readonly derives?: ToleranceDimension;
  /** One line on what it gates, and where its full documentation lives. */
  readonly doc: string;
}

/**
 * The tolerance basis (plan 041 §3): the quanta the
 * other values are stated against. `packages/kernel/src/core/math/tolerances/basis.ts`.
 */
type BasisQuantum = { [K in keyof typeof basis]: (typeof basis)[K] extends number ? K : never }[keyof typeof basis];

const BASIS_ENTRIES: Readonly<Record<BasisQuantum, { dimension: ToleranceModelDimension; doc: string }>> =
  Object.freeze({
    RESOLUTION_REL: { dimension: 'none', doc: 'Linear resolution relative to an operand\'s bounding-box diagonal: closer than this, two points are one (WELD_REL).' },
    APPROXIMATION_REL: { dimension: 'none', doc: 'Relative deviation of a fit, re-fit, sample or residual, 1e3 × RESOLUTION_REL.' },
    PARAM_RESOLUTION: { dimension: 'none', doc: 'Resolution of a dimensionless quantity of order one: a normalized parameter, an angle in radians, a ratio.' },
    UNIT_ZERO: { dimension: 'none', doc: 'Zero of an order-one quantity computed by arithmetic (a unit vector\'s component, a cross product of unit vectors).' },
    UNIT_ZERO_SQ: { dimension: 'none', doc: 'UNIT_ZERO squared, for a squared length of order-one vectors.' },
    ANGULAR_RESOLUTION: { dimension: 'angle', doc: `Angular resolution, ${sci(basis.ANGULAR_RESOLUTION)}: an angle in radians, or a sine, cosine gap or dot of unit vectors, below which two directions are one.` },
    ANGULAR_RESOLUTION_SQ: { dimension: 'none', doc: 'ANGULAR_RESOLUTION squared, for a test on sin^2 of unit vectors.' },
    TINY: { dimension: 'none', doc: 'Not a tolerance: a floor that keeps a division, logarithm or normalization finite.' },
    UNIT_ROUNDOFF: { dimension: 'none', doc: 'Unit roundoff of float64, 2^-53: the relative error of one rounded operation.' },
    FLOAT64_EPSILON: { dimension: 'none', doc: 'The float64 machine epsilon, 2^-52: twice UNIT_ROUNDOFF.' },
    FLOAT32_UNIT_ROUNDOFF: { dimension: 'none', doc: 'Unit roundoff of float32, 2^-24: the relative error of a coordinate in a Float32Array.' },
    FLOAT32_EPSILON: { dimension: 'none', doc: 'The float32 epsilon, 2^-23: twice FLOAT32_UNIT_ROUNDOFF.' },
    CENTRAL_DIFFERENCE_STEP: { dimension: 'none', doc: 'Step of a central first difference in a unit-range parameter, 2^-17 (nearest power of two to the cube root of epsilon).' },
    REFERENCE_SIZE: { dimension: 'length', doc: 'The model size an absolute length in model units is calibrated at, 1: a length stated as q × REFERENCE_SIZE is the relative quantum q of a unit-diagonal part.' },
  });

/** The modules of named tolerances, by area, and where each lives. */
const NAMED_MODULES: readonly (readonly [Readonly<Record<string, unknown>>, string])[] = [
  [shared, 'packages/kernel/src/core/math/tolerances/shared.ts'],
  [halfEdge, 'packages/kernel/src/core/math/tolerances/halfEdge.ts'],
  [scene, 'packages/kernel/src/core/math/tolerances/scene.ts'],
  [math, 'packages/kernel/src/core/math/tolerances/math.ts'],
  [io, 'packages/kernel/src/core/math/tolerances/io.ts'],
  [other, 'packages/kernel/src/core/math/tolerances/other.ts'],
  [folding, 'packages/kernel/src/core/math/tolerances/folding.ts'],
  [courses, 'packages/kernel/src/core/math/tolerances/courses.ts'],
  [sheetReading, 'packages/kernel/src/core/math/tolerances/sheetReading.ts'],
];

/**
 * The model in one paragraph (plan 041 P4; ADR-041 amendment of
 * 2026-10-19, "Body precision"). It states what holds today; where a
 * number is not yet derived from the basis, it says so.
 * @internal
 */
const BODY_PRECISION_STATEMENT =
  'Positions are float64, in the kernel and in the polyhedral composer. ' +
  `Two points closer than ${sci(basis.RESOLUTION_REL)} of their operands' bounding-box diagonal are one point (RESOLUTION_REL). ` +
  'Orientation and inside/outside decisions of the Booleans, point location and the validator use exact predicates (Shewchuk). ' +
  `Faces merge as coplanar within ${sci(DEFAULT_TOLERANCES.angularTolerance)} rad, a user setting. ` +
  `Fitted and sampled geometry is held to a band named at its site; APPROXIMATION_REL (${sci(basis.APPROXIMATION_REL)} of the size) is the basis for those bands, ` +
  'and every named band under packages/kernel/src/core/math/tolerances/ is a whole number of decades from a basis quantum, or says why it is not (format and display policy).';

const USER_ENTRIES: Readonly<Record<keyof ToleranceConfig, { dimension: ToleranceModelDimension; doc: string }>> =
  Object.freeze({
    linearTolerance: { dimension: 'length', doc: 'Point coincidence in model units; auto-scaled by the host to the model size (ToleranceContext.ts).' },
    angularTolerance: { dimension: 'angle', doc: 'Coplanarity / collinearity angle in radians (ToleranceContext.ts).' },
    vertexAperture: { dimension: 'pixels', doc: 'Vertex snap pick aperture (ToleranceContext.ts).' },
    edgeAperture: { dimension: 'pixels', doc: 'Edge snap pick aperture (ToleranceContext.ts).' },
    intersectionAperture: { dimension: 'pixels', doc: 'Intersection snap pick aperture (ToleranceContext.ts).' },
  });

const SCALE_RELATIVE_ENTRIES: Readonly<Record<ScaleRelativeKey, { derives: ToleranceDimension; doc: string }>> =
  Object.freeze({
    WELD_REL: { derives: 'length', doc: 'Kernel coincidence / weld band, relativeCoincidenceTolerance (ScaleRelativeTolerance.ts).' },
    LINEAR_REL: { derives: 'length', doc: 'Auto-scaled user linear tolerance, contextLinearTolerance (ScaleRelativeTolerance.ts).' },
    PLANARITY_REL: { derives: 'length', doc: 'Face-planarity band of the legacy-0.01 checks, planarityBand (ScaleRelativeTolerance.ts).' },
    FACE_PLANARITY_REL: { derives: 'length', doc: 'Face-planarity band of the legacy-facePlanarity checks, facePlanarityBand (ScaleRelativeTolerance.ts).' },
    AREA_REL: { derives: 'area', doc: 'Degenerate-loop area floor, squared again against |Newell|², degenerateAreaFloorSq (ScaleRelativeTolerance.ts).' },
    CHORD_DEV_REL: { derives: 'length', doc: 'Containment chord deviation, containmentChordDeviation (ScaleRelativeTolerance.ts).' },
    RESIDUAL_REL: { derives: 'length', doc: 'Containment residual band, squared by residualBandSq (ScaleRelativeTolerance.ts).' },
    COPY_MATCH_REL: { derives: 'length', doc: 'Exact-copy control match, copyMatchTolerance (ScaleRelativeTolerance.ts).' },
    DEGENERATE_DISTANCE_REL: { derives: 'length', doc: 'Degenerate extrude / offset distance, degenerateDistanceFloor (ScaleRelativeTolerance.ts).' },
  });

/** The user-facing value `key` as `ctx` holds it now. */
function userValue(ctx: ToleranceContext, key: keyof ToleranceConfig): number {
  switch (key) {
    case 'linearTolerance': return ctx.linear;
    case 'angularTolerance': return ctx.angular;
    case 'vertexAperture': return ctx.vertexAperture;
    case 'edgeAperture': return ctx.edgeAperture;
    case 'intersectionAperture': return ctx.intersectionAperture;
  }
}

/**
 * Every tolerance of the model: the basis first, then the user-facing
 * values (as this context holds them now), the kernel table in its declared
 * order, the scale-relative ratios, and the named tolerances by area. A
 * fresh list each call; the values are the numbers the kernel reads, not
 * copies that could differ.
 * @internal
 */
export function describeToleranceModel(ctx: ToleranceContext = toleranceContext): ToleranceEntry[] {
  const entries: ToleranceEntry[] = [];
  for (const key of Object.keys(BASIS_ENTRIES) as BasisQuantum[]) {
    const { dimension, doc } = BASIS_ENTRIES[key];
    entries.push({ layer: 'basis', key, value: basis[key], dimension, doc: `${doc} (packages/kernel/src/core/math/tolerances/basis.ts).` });
  }
  for (const key of Object.keys(USER_ENTRIES) as (keyof ToleranceConfig)[]) {
    const { dimension, doc } = USER_ENTRIES[key];
    entries.push({ layer: 'user', key, value: userValue(ctx, key), dimension, doc });
  }
  for (const key of Object.keys(ctx.kernel) as ToleranceKey[]) {
    entries.push({
      layer: 'kernel',
      key,
      value: ctx.kernel[key],
      dimension: ctx.kernelDimensions[key],
      doc: `TOLERANCES.${key} (packages/kernel/src/core/math/KernelTolerances.ts).`,
    });
  }
  for (const key of Object.keys(SCALE_RELATIVE_ENTRIES) as ScaleRelativeKey[]) {
    const { derives, doc } = SCALE_RELATIVE_ENTRIES[key];
    entries.push({
      layer: 'scale-relative',
      key,
      value: ctx.scaleRelative[key],
      dimension: 'none',
      derives,
      doc,
    });
  }
  for (const [module, file] of NAMED_MODULES) {
    for (const [key, value] of Object.entries(module)) {
      if (typeof value !== 'number') continue;
      entries.push({ layer: 'named', key, value, doc: `${file}: its JSDoc states what it gates, its dimension and its basis.` });
    }
  }
  return entries;
}
