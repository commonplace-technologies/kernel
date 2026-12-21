/**
 * The net verbs' plain operand types (plan 132 W3: no zod type in a public
 * signature) stay equal to their schemas. Checked by the type check
 * (`tsc -b` compiles this file); the run itself asserts nothing more.
 */
import { describe, expectTypeOf, it } from 'vitest';
import type { z } from 'zod';
import { foldUpNetParams, layOutNetParams, type FoldUpNetHow, type FoldUpNetParams, type LayOutNetParams } from './netVerb';
import type { Mutable } from '../kernelDryRun';

describe('net verb operand types', () => {
    it('LayOutNetParams is the schema\'s input and output', () => {
        expectTypeOf<Mutable<LayOutNetParams>>().toEqualTypeOf<z.input<typeof layOutNetParams>>();
        expectTypeOf<Mutable<LayOutNetParams>>().toEqualTypeOf<z.output<typeof layOutNetParams>>();
    });
    it('FoldUpNetParams with its how-word is the schema\'s input and output', () => {
        expectTypeOf<Mutable<FoldUpNetParams & FoldUpNetHow>>().toEqualTypeOf<z.input<typeof foldUpNetParams>>();
        expectTypeOf<Mutable<FoldUpNetParams & FoldUpNetHow>>().toEqualTypeOf<z.output<typeof foldUpNetParams>>();
    });
});
