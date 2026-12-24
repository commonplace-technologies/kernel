/**
 * The draw fuzzer as a fuzz-hunt target: sheets, arcs and loose lines
 * drawn from each other's corners. A case is the drawing itself.
 *
 * The hunt's target list (`../hunt/targets.ts`) registers the target.
 * @internal
 */
import type { HuntFailure, HuntTarget } from '../hunt/HuntTarget';
import { loadCurveIntersectionSolver } from '../../../../../packages/kernel/src/core/math/CurveIntersection';
import { loadKernel } from '../../../../../packages/kernel/src/core/kernelLoad';
import { arbDrawing, type Drawing } from './arbDrawing';
import { runDrawing, type DrawFailure } from './DrawFuzzer';

const SEVERITY: Record<DrawFailure['kind'], HuntFailure['severity']> = { invalid: 'invalid', threw: 'crash', refused: 'refusal' };

/** @internal */
export const DRAW_HUNT_TARGETS = [
    {
        name: 'draw/sheets',
        setup: async () => { await loadKernel(); await loadCurveIntersectionSolver(); },
        arbitrary: () => arbDrawing,
        run: (c: Drawing): HuntFailure | null => {
            const { failure: f } = runDrawing(c);
            if (!f) return null;
            const out: HuntFailure = { kind: f.kind, step: f.step, op: f.op, errors: f.messages, severity: SEVERITY[f.kind] };
            if (f.code) out.code = f.code;
            if (f.stack) out.stack = f.stack;
            return out;
        },
    } satisfies HuntTarget<Drawing>,
];
