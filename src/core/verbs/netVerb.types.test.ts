/**
 * The net verbs' plain operand types (plan 132 W3: no zod type in a public
 * signature) stay equal to their schemas. Checked by the type check
 * (`tsc -b` compiles this file); the run itself asserts nothing more.
 */
import { describe, expectTypeOf, it } from 'vitest';
import type { z } from 'zod';
import { foldUpNetParams, layOutNetParams, type FoldUpNetParams, type LayOutNetParams } from './netVerb';

describe('net verb operand types', () => {
    it('LayOutNetParams is the schema\'s input and output', () => {
        expectTypeOf<LayOutNetParams>().toEqualTypeOf<z.input<typeof layOutNetParams>>();
        expectTypeOf<LayOutNetParams>().toEqualTypeOf<z.output<typeof layOutNetParams>>();
    });
    it('FoldUpNetParams is the schema\'s input and output', () => {
        expectTypeOf<FoldUpNetParams>().toEqualTypeOf<z.input<typeof foldUpNetParams>>();
        expectTypeOf<FoldUpNetParams>().toEqualTypeOf<z.output<typeof foldUpNetParams>>();
    });
});
