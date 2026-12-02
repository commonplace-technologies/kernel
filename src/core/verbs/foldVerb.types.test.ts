/**
 * The fold verbs' plain operand types (plan 132 W3: no zod type in a public
 * signature) stay equal to their schemas. Checked by the type check
 * (`tsc -b` compiles this file); the run itself asserts nothing more.
 */
import { describe, expectTypeOf, it } from 'vitest';
import type { z } from 'zod';
import { foldParams, markCreaseParams, type FoldParams, type MarkCreaseParams } from './foldVerb';

describe('fold verb operand types', () => {
    it('MarkCreaseParams is the schema\'s input and output', () => {
        expectTypeOf<MarkCreaseParams>().toEqualTypeOf<z.input<typeof markCreaseParams>>();
        expectTypeOf<MarkCreaseParams>().toEqualTypeOf<z.output<typeof markCreaseParams>>();
    });
    it('FoldParams is the schema\'s input and output', () => {
        expectTypeOf<FoldParams>().toEqualTypeOf<z.input<typeof foldParams>>();
        expectTypeOf<FoldParams>().toEqualTypeOf<z.output<typeof foldParams>>();
    });
});
