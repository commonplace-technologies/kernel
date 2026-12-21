/**
 * The fold verbs' plain operand types (plan 132 W3: no zod type in a public
 * signature) stay equal to their schemas. Checked by the type check
 * (`tsc -b` compiles this file); the run itself asserts nothing more.
 */
import { describe, expectTypeOf, it } from 'vitest';
import type { z } from 'zod';
import { foldParams, markCreaseParams, type FoldHow, type FoldParams, type MarkCreaseParams } from './foldVerb';
import type { Mutable } from '../kernelDryRun';

describe('fold verb operand types', () => {
    it('MarkCreaseParams is the schema\'s input and output', () => {
        expectTypeOf<Mutable<MarkCreaseParams>>().toEqualTypeOf<z.input<typeof markCreaseParams>>();
        expectTypeOf<Mutable<MarkCreaseParams>>().toEqualTypeOf<z.output<typeof markCreaseParams>>();
    });
    it('FoldParams with its how-words is the schema\'s input and output', () => {
        expectTypeOf<Mutable<FoldParams & FoldHow>>().toEqualTypeOf<z.input<typeof foldParams>>();
        expectTypeOf<Mutable<FoldParams & FoldHow>>().toEqualTypeOf<z.output<typeof foldParams>>();
    });
});
