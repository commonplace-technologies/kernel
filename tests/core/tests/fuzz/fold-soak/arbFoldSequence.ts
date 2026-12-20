/**
 * fast-check arbitraries for the fold fuzzer (`FoldFuzzer.ts`): a crease
 * pattern (`foldPatterns.ts`) and the steps done to it.
 * @internal
 */
import * as fc from 'fast-check';
import type { FoldSequence, FoldStep } from './FoldFuzzer';
import type { PatternSpec } from './foldPatterns';

const arbPattern: fc.Arbitrary<PatternSpec> = fc.oneof(
    fc.record({ kind: fc.constant('miura' as const), nx: fc.integer({ min: 2, max: 4 }), ny: fc.integer({ min: 2, max: 4 }), shift: fc.constantFrom(0.2, 0.4, 0.6) }),
    fc.record({ kind: fc.constant('waterbomb' as const), nx: fc.integer({ min: 1, max: 3 }), ny: fc.integer({ min: 1, max: 2 }) }),
    fc.integer({ min: 2, max: 3 }).chain((n) => fc.record({
        kind: fc.constant('vertex' as const),
        odd: fc.array(fc.integer({ min: 1, max: 6 }), { minLength: n, maxLength: n }),
        even: fc.array(fc.integer({ min: 1, max: 6 }), { minLength: n, maxLength: n }),
    })),
    fc.record({
        kind: fc.constant('lines' as const),
        w: fc.constantFrom(2, 3, 4),
        d: fc.constantFrom(2, 3),
        // Perimeter positions on a 1/64 grid, so ends land on clean numbers.
        lines: fc.array(fc.tuple(fc.integer({ min: 0, max: 63 }), fc.integer({ min: 0, max: 63 })).map(([a, b]) => [a / 64, b / 64] as const), { minLength: 1, maxLength: 4 }),
    }),
);

const contact = fc.constantFrom('stop' as const, 'stop' as const, 'pass' as const);
const arbStep: fc.Arbitrary<FoldStep> = fc.oneof(
    { weight: 2, arbitrary: fc.record({ op: fc.constant('mark' as const), creases: fc.array(fc.nat(63), { minLength: 1, maxLength: 12 }), kinds: fc.array(fc.nat(1), { minLength: 1, maxLength: 12 }), degrees: fc.constantFrom(45, 90, 135, 180) }) },
    { weight: 4, arbitrary: fc.record({ op: fc.constant('fold' as const), crease: fc.nat(63), degrees: fc.oneof(fc.constantFrom(-180, -90, -30, 30, 90, 180), fc.integer({ min: -180, max: 180 })), followMarks: fc.boolean(), contact, bend: fc.boolean() }) },
    { weight: 2, arbitrary: fc.record({ op: fc.constant('progress' as const), progress: fc.constantFrom(0.25, 0.5, 1), contact, bend: fc.boolean() }) },
    { weight: 1, arbitrary: fc.constant({ op: 'undo' as const }) },
    { weight: 1, arbitrary: fc.constant({ op: 'file' as const }) },
);

/**
 * A fold sequence: a pattern and up to five steps on it.
 * @internal
 */
export const arbFoldSequence: fc.Arbitrary<FoldSequence> = fc.record({ pattern: arbPattern, steps: fc.array(arbStep, { minLength: 1, maxLength: 5 }) });
