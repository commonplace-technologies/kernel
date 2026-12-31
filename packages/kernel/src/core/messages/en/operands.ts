/**
 * English sentences for operands a verb does not take (the operand parse
 * at the API's door, `kernelOperands.ts`), and the phrases they name a
 * kind of value by.
 * @internal
 */
import type { MessageCatalog } from '../say';

/** The values every wrong-kind sentence may read, through its phrases. */
const VALUE_PARAMS = { value: 'text', gotCount: 'number', expectedCount: 'number', type: 'text' } as const;

/**
 * The operand parse's English entries.
 * @internal
 */
export const OPERANDS_EN = {
    'invalid-operands#missing': {
        message: '{$field} is missing.',
        note: 'field: where the operand is, as code writes it (operands.center[1]); never translated.',
        params: { field: 'id' },
    },
    'invalid-operands#type': {
        message: '{$field} must be {$expected :term}, not {$got :term}.',
        note: 'expected, got: phrases from the term.… entries, such as "a number" and "the string "1"".',
        params: { field: 'id', expected: 'term', got: 'term', ...VALUE_PARAMS },
    },
    'invalid-operands#not-an-object': {
        message: 'The operands must be an object, not {$got :term}.',
        params: { got: 'term', ...VALUE_PARAMS },
    },
    'invalid-operands#infinite': {
        message: '{$field} is {$value}, not a finite number.',
        note: 'value: NaN, Infinity or -Infinity, as code writes it.',
        params: { field: 'id', value: 'text' },
    },
    'invalid-operands#extra': {
        message: '{$field} is not an operand {$verb} takes.',
        note: 'verb: the verb\'s name in code (draw.circle); never translated.',
        params: { field: 'id', verb: 'id' },
    },
    'invalid-operands#no-form': {
        message: '{$field} is {$got :term}, which is none of the forms it may take.',
        params: { field: 'id', got: 'term', ...VALUE_PARAMS },
    },
    'invalid-operands#one-of': {
        message: '{$field} must be one of {$options}.',
        note: 'options: the values it may take, as code writes them.',
        params: { field: 'id', options: 'list' },
    },
    'invalid-operands#matrix': {
        message: '{$field} must be the matrix\'s 16 numbers, column by column.',
        params: { field: 'id' },
    },
    'invalid-operands#mesh': {
        message: '{$field} must be a model.',
        params: { field: 'id' },
    },
    'invalid-operands#subject': {
        message: 'The first argument of {$verb} must be a model, not {$got :term}.',
        note: 'verb: the verb\'s name in code (draw.circle); never translated.',
        params: { verb: 'id', got: 'term', ...VALUE_PARAMS },
    },
    'invalid-operands#too-small': {
        message: '.input {$what :string} .input {$limit :number} .match $what $limit array one {{{$field} needs at least {$limit} item.}} array * {{{$field} needs at least {$limit} items.}} * * {{{$field} must be at least {$limit}.}}',
        note: 'what: array (a list too short) or number.',
        params: { field: 'id', what: 'text', limit: 'number' },
    },
    'invalid-operands#too-big': {
        message: '.input {$what :string} .input {$limit :number} .match $what $limit array one {{{$field} takes at most {$limit} item.}} array * {{{$field} takes at most {$limit} items.}} * * {{{$field} must be at most {$limit}.}}',
        note: 'what: array (a list too long) or number.',
        params: { field: 'id', what: 'text', limit: 'number' },
    },
    'invalid-operands#other': {
        message: '{$field} is not a value it takes.',
        params: { field: 'id' },
    },
    'invalid-operands#more': {
        message: '.input {$more :number} .match $more 1 {{One more operand is wrong as well.}} * {{{$more} more operands are wrong as well.}}',
        params: { more: 'number' },
    },
    // Phrases: what a value is, or must be.
    'term.number': { message: 'a number' },
    'term.string': { message: 'a string' },
    'term.boolean': { message: 'true or false' },
    'term.object': { message: 'an object' },
    'term.array': { message: 'an array' },
    'term.point': { message: 'an [x, y, z] array' },
    'term.array-of': { message: 'an array of {$expectedCount :integer}', params: { expectedCount: 'number' } },
    'term.type': { message: 'a value of type {$type}', note: 'type: a type name as code writes it.', params: { type: 'text' } },
    'term.got-null': { message: 'null' },
    'term.got-array': { message: 'an array of {$gotCount :integer}', params: { gotCount: 'number' } },
    'term.got-string': { message: 'the string {$value}', note: 'value: the string given, quoted.', params: { value: 'text' } },
    'term.got-point': { message: 'an \\{ x, y, z \\} object' },
    'term.got-object': { message: 'an object' },
    'term.got-number': { message: 'the number {$value}', params: { value: 'text' } },
    'term.got-value': { message: '{$value}', params: { value: 'text' } },
} as const satisfies MessageCatalog;
