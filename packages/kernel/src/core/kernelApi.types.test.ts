/**
 * The kernel API's plain operand and value types (plan 132 W3: no zod
 * type in a public signature) stay equal to their verbs' own. Checked by
 * `npm run check:kernel-package`, which compiles this file
 * (config/tsconfig.kernel-api-types.json); the run itself asserts nothing more.
 * A public operand type is read-only; `Mutable` takes that off before
 * comparing it with the verb's schema type.
 */
import { describe, expectTypeOf, it } from 'vitest';
import type { z } from 'zod';
import type { KernelVerbName, VerbParamsMap } from './kernelCanRun';
import type { Mutable } from './kernelDryRun';
import type { VERB_OPERANDS } from './kernelOperands';
import type * as Pub from './verbTypes';
import type { offsetParams } from './verbs/offsetVerb';
import type { DrawArcEitherParams, DrawArcValue, DrawCenterRadiusArcInput, DrawTwoPointArcParams } from './verbs/arcVerb';
import type { BicubicPatchParams } from './verbs/bicubicPatchVerb';
import type { DrawCircleParams, DrawCircleValue, DrawEllipseParams } from './verbs/circleVerb';
import type { CuboidParams } from './verbs/cuboidVerb';
import type { DrawCurveParams, DrawCurveValue } from './verbs/curveVerb';
import type { MakeDevelopableParams, TangentDevelopableParams } from './verbs/developableVerb';
import type { FilletCornerParams } from './verbs/filletCornerVerb';
import type { FilletSolidEdgeParams } from './verbs/filletSolidEdgeVerb';
import type { FlipGrainParams, PropagateGrainParams, PropagateGrainValue, RationalizeGrainParams, RationalizeGrainValue } from './verbs/grainVerb';
import type { ImprintIntersectionsParams, ImprintIntersectionsValue } from './verbs/imprintIntersectionsVerb';
import type { DrawPolylineOutcome, DrawPolylineParams } from './verbs/lineVerb';
import type { LoftParams } from './verbs/loftVerb';
import type { MergeTrianglesParams, MergeTrianglesValue } from './verbs/mergeTrianglesVerb';
import type { OffsetOutcome } from './verbs/offsetVerb';
import type { PatchFillParams, PatchFillValue } from './verbs/patchFillVerb';
import type { PathSweepParams } from './verbs/pathSweepVerb';
import type { DrawPointsOutcome, DrawPointsOperands } from './verbs/pointVerb';
import type { DrawRectangleParams } from './verbs/rectangleVerb';
import type { RevolveParams } from './verbs/revolveVerb';
import type { SkinParams } from './verbs/skinVerb';

describe('kernel API operand types', () => {
    it('OffsetParams is the offset schema\'s input', () => {
        expectTypeOf<Mutable<Pub.OffsetParams>>().toEqualTypeOf<Omit<z.input<typeof offsetParams>, 'sides' | 'miters'>>();
    });

    it('each verb\'s public operands are its schema\'s, read-only', () => {
        expectTypeOf<Mutable<Pub.DrawLineParams>>().toEqualTypeOf<DrawPolylineParams>();
        expectTypeOf<Mutable<Pub.DrawRectangleParams>>().toEqualTypeOf<DrawRectangleParams>();
        expectTypeOf<Mutable<Pub.DrawPointsParams>>().toEqualTypeOf<DrawPointsOperands>();
        expectTypeOf<Mutable<Pub.DrawCircleParams>>().toEqualTypeOf<DrawCircleParams>();
        expectTypeOf<Mutable<Pub.DrawEllipseParams>>().toEqualTypeOf<DrawEllipseParams>();
        expectTypeOf<Mutable<Pub.DrawArcParams>>().toEqualTypeOf<DrawArcEitherParams>();
        expectTypeOf<Mutable<Pub.DrawArcTwoPointParams>>().toEqualTypeOf<DrawTwoPointArcParams>();
        expectTypeOf<Mutable<Pub.DrawArcCenterRadiusParams>>().toEqualTypeOf<DrawCenterRadiusArcInput>();
        expectTypeOf<Mutable<Pub.DrawCurveParams>>().toEqualTypeOf<DrawCurveParams>();
        expectTypeOf<Mutable<Pub.DrawCuboidParams>>().toEqualTypeOf<CuboidParams>();
        expectTypeOf<Mutable<Pub.LoftParams>>().toEqualTypeOf<LoftParams>();
        expectTypeOf<Mutable<Pub.RevolveParams>>().toEqualTypeOf<RevolveParams>();
        expectTypeOf<Mutable<Pub.SkinParams>>().toEqualTypeOf<SkinParams>();
        expectTypeOf<Mutable<Pub.SweepParams>>().toEqualTypeOf<Omit<PathSweepParams, 'orientation' | 'position'>>();
        expectTypeOf<Mutable<Pub.ImprintParams>>().toEqualTypeOf<ImprintIntersectionsParams>();
        expectTypeOf<Mutable<Pub.MergeParams>>().toEqualTypeOf<MergeTrianglesParams>();
        expectTypeOf<Mutable<Pub.DevelopParams>>().toEqualTypeOf<MakeDevelopableParams | TangentDevelopableParams>();
        expectTypeOf<Mutable<Pub.RegrainParams>>().toEqualTypeOf<FlipGrainParams | PropagateGrainParams | RationalizeGrainParams>();
        expectTypeOf<Mutable<Pub.FilletParams>>().toEqualTypeOf<FilletSolidEdgeParams | FilletCornerParams>();
        expectTypeOf<Mutable<Pub.PatchParams>>().toEqualTypeOf<PatchFillParams | BicubicPatchParams>();
    });

    it('each verb\'s public value is the value it resolves to, read-only', () => {
        expectTypeOf<Mutable<Pub.DrawLineValue>>().toEqualTypeOf<Mutable<DrawPolylineOutcome>>();
        expectTypeOf<Mutable<Pub.DrawPointsValue>>().toEqualTypeOf<Mutable<DrawPointsOutcome>>();
        expectTypeOf<Mutable<Pub.DrawCircleValue>>().toEqualTypeOf<Mutable<DrawCircleValue>>();
        expectTypeOf<Mutable<Pub.DrawArcValue>>().toEqualTypeOf<Mutable<DrawArcValue>>();
        expectTypeOf<Mutable<Pub.DrawCurveValue>>().toEqualTypeOf<Mutable<DrawCurveValue>>();
        expectTypeOf<Mutable<Pub.ImprintValue>>().toEqualTypeOf<Mutable<ImprintIntersectionsValue>>();
        expectTypeOf<Mutable<Pub.MergeValue>>().toEqualTypeOf<Mutable<MergeTrianglesValue>>();
        expectTypeOf<Mutable<Pub.OffsetValue>>().toEqualTypeOf<Mutable<OffsetOutcome>>();
        expectTypeOf<Mutable<Pub.RegrainPropagateValue>>().toEqualTypeOf<Mutable<PropagateGrainValue>>();
        expectTypeOf<Mutable<Pub.RegrainAllValue>>().toEqualTypeOf<Mutable<RationalizeGrainValue>>();
        expectTypeOf<Mutable<Pub.PatchFrameValue>>().toEqualTypeOf<Mutable<PatchFillValue>>();
    });
});

describe('the operand parse (kernelOperands.ts)', () => {
    it('lets through every operand object each verb\'s public type allows', () => {
        // Each verb's public operands must pass its schema's input type, so
        // the parse at the wrapper never refuses a call that type-checks.
        type Fits = { [V in KernelVerbName]: Mutable<VerbParamsMap[V]> extends z.input<(typeof VERB_OPERANDS)[V]> ? true : V };
        expectTypeOf<Fits[KernelVerbName]>().toEqualTypeOf<true>();
    });
});

describe('a verb result narrows on ok', () => {
    it('`if (r.ok)` proves the value; `if (!r.ok)` proves the error', () => {
        type R = import('./kernelApi').VerbResult<Pub.DrawLineValue, 'too-short'>;
        const narrow = (r: R) => {
            if (r.ok) {
                expectTypeOf(r.value).toEqualTypeOf<Pub.DrawLineValue>();
                expectTypeOf(r.error).toEqualTypeOf<undefined>();
            } else {
                expectTypeOf(r.error.code).toEqualTypeOf<'too-short'>();
                expectTypeOf(r.value).toEqualTypeOf<undefined>();
            }
        };
        expectTypeOf(narrow).toBeFunction();
    });
});
