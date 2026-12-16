/**
 * The kernel's tolerances as a host reads and tunes them
 * (docs/kernel/LOADING.md, "Tolerances").
 *
 * `toleranceContext` (the user-facing weld, angle and pick apertures) is
 * public already. This module adds the two things a host needed the
 * kernel's internals for: the defaults it derives its own bands from
 * ({@link KERNEL_TOLERANCES}, with `scaleFor` and `contextLinearTolerance`),
 * and the two scale-relative multipliers a developer panel dials
 * ({@link toleranceSettings}, {@link configureTolerances}). Every other
 * tolerance is the kernel's own and stays frozen.
 * @internal
 */
import { DEFAULT_TOLERANCES } from './ToleranceContext';
import { withDeprecatedNames } from './deprecatedNames';
import { getLinearRel, getPlanarityRel, setLinearRel, setPlanarityRel } from './half-edge/useExactTopology';
import { TOLERANCES } from './math/KernelTolerances';
import { LINEAR_REL, PLANARITY_REL } from './math/ScaleRelativeTolerance';
import { PARAM_RESOLUTION, RESOLUTION_REL, TINY } from './math/tolerances/basis';

/**
 * The kernel's default tolerances a host reads to derive bands of its own
 * (snapping, display, typed input) that agree with the kernel's. Frozen:
 * the kernel's own tolerances are not configurable. Lengths are in model
 * units; a `…Ratio` value is a ratio a length scale multiplies.
 *
 * @since 2026-Q4
 * @stability experimental
 * @experimental — stable-by target: 2027-Q2
 */
export interface KernelToleranceDefaults {
    /** Weld ratio: two points closer than `linearRatio × scale` are one (the default of {@link ToleranceSettings.linearRatio}). */
    readonly linearRatio: number;
    /** Face-planarity ratio: a face is flat within `planarityRatio × extent` (the default of {@link ToleranceSettings.planarityRatio}). */
    readonly planarityRatio: number;
    /** Linear resolution ratio: below `resolutionRatio × scale` two lengths are one. */
    readonly resolutionRatio: number;
    /** The earlier name of `linearRatio`, kept until 0.2.0. @deprecated Use `linearRatio`. */
    readonly linearRel: number;
    /** The earlier name of `planarityRatio`, kept until 0.2.0. @deprecated Use `planarityRatio`. */
    readonly planarityRel: number;
    /** The earlier name of `resolutionRatio`, kept until 0.2.0. @deprecated Use `resolutionRatio`. */
    readonly resolutionRel: number;
    /** Resolution of a curve or surface parameter (dimensionless). */
    readonly paramResolution: number;
    /** The floor a divisor is compared with before dividing (arithmetic, not geometry). */
    readonly tiny: number;
    /** A vector shorter than this has no direction (unit vectors' arithmetic noise). */
    readonly zeroVectorLength: number;
    /** The absolute face-planarity band at the reference size. */
    readonly facePlanarity: number;
    /** Two unit tangents are parallel when the angle between them (radians) is below this. */
    readonly tangentParallelism: number;
    /** How far inside a curve's ends, in parameter, a split may fall. */
    readonly curveSplitParamInset: number;
    /** The user-facing weld before a model's size scales it (`toleranceContext.linear`'s default). */
    readonly linearTolerance: number;
    /** The user-facing angular tolerance in radians (`toleranceContext.angular`'s default). */
    readonly angularTolerance: number;
}

/**
 * The kernel's default tolerances ({@link KernelToleranceDefaults}).
 *
 * @since 2026-Q4
 * @stability experimental
 * @experimental — stable-by target: 2027-Q2
 */
export const KERNEL_TOLERANCES: KernelToleranceDefaults = Object.freeze(withDeprecatedNames({
    linearRatio: LINEAR_REL,
    planarityRatio: PLANARITY_REL,
    resolutionRatio: RESOLUTION_REL,
    paramResolution: PARAM_RESOLUTION,
    tiny: TINY,
    zeroVectorLength: TOLERANCES.zeroVectorLength,
    facePlanarity: TOLERANCES.facePlanarity,
    tangentParallelism: TOLERANCES.tangentParallelism,
    curveSplitParamInset: TOLERANCES.curveSplitParamInset,
    linearTolerance: DEFAULT_TOLERANCES.linearTolerance,
    angularTolerance: DEFAULT_TOLERANCES.angularTolerance,
} as KernelToleranceDefaults, { linearRel: 'linearRatio', planarityRel: 'planarityRatio', resolutionRel: 'resolutionRatio' }));

/**
 * The two tolerance multipliers a host may tune at run time (ADR-083).
 *
 * @since 2026-Q4
 * @stability experimental
 * @experimental — stable-by target: 2027-Q2
 */
export interface ToleranceSettings {
    /**
     * Weld ratio: a host that scales `toleranceContext.linear` to its
     * model sets it to `linearRatio × the model's diagonal`
     * (`contextLinearTolerance`).
     */
    readonly linearRatio: number;
    /** Face-planarity ratio: a face is flat within `planarityRatio × its extent`. */
    readonly planarityRatio: number;
    /** The earlier name of `linearRatio`, kept until 0.2.0. @deprecated Use `linearRatio`. */
    readonly linearRel: number;
    /** The earlier name of `planarityRatio`, kept until 0.2.0. @deprecated Use `planarityRatio`. */
    readonly planarityRel: number;
}

/**
 * The current {@link ToleranceSettings}.
 *
 * @since 2026-Q4
 * @stability experimental
 * @experimental — stable-by target: 2027-Q2
 */
export function toleranceSettings(): ToleranceSettings {
    return withDeprecatedNames({ linearRatio: getLinearRel(), planarityRatio: getPlanarityRel() } as ToleranceSettings, { linearRel: 'linearRatio', planarityRel: 'planarityRatio' });
}

/**
 * Change the {@link ToleranceSettings} named in `settings` and return them
 * all as they now are. A value that is not a finite positive number is
 * ignored. A change applies to the next edit; it does not re-weld or
 * re-check the model. A host restores the defaults with
 * `configureTolerances(KERNEL_TOLERANCES)`.
 *
 * @since 2026-Q4
 * @stability experimental
 * @experimental — stable-by target: 2027-Q2
 */
export function configureTolerances(settings: Partial<ToleranceSettings>): ToleranceSettings {
    const linear = settings.linearRatio ?? settings.linearRel, planarity = settings.planarityRatio ?? settings.planarityRel;
    if (linear !== undefined) setLinearRel(linear);
    if (planarity !== undefined) setPlanarityRel(planarity);
    return toleranceSettings();
}
