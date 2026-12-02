/**
 * The kernel API's plain operand types (plan 132 W3: no zod type in a public
 * signature) stay equal to their verbs' schemas. Checked by the type check
 * (`tsc -b` compiles this file); the run itself asserts nothing more.
 */
import { describe, expectTypeOf, it } from 'vitest';
import type { z } from 'zod';
import type { OffsetOperands } from './kernelApi';
import type { offsetParams } from './verbs/offsetVerb';

describe('kernel API operand types', () => {
    it('OffsetOperands is the offset schema\'s input', () => {
        expectTypeOf<OffsetOperands>().toEqualTypeOf<z.input<typeof offsetParams>>();
    });
});
