/**
 * The English message catalog: the sentence a person reads for each
 * refusal and notice code, written in the MessageFormat 2 subset of
 * `MessageFormat.ts`. English is the source every other language is
 * translated from, and the fallback for a code another catalog lacks.
 *
 * A key is a refusal or notice code, or `verb/code` where one verb needs
 * its own sentence for a code it shares. Each entry has a `message` (one
 * sentence: what was refused and why), an optional `detail` (what would
 * work instead), an optional `note` for translators, and the `params` its
 * text reads, each with its kind. `messages.test.ts` holds the text to the
 * params, and `npm run strings` counts the sentences still written in
 * place, which move here.
 * @internal
 */
import type { MessageCatalog } from './say';

/**
 * The English catalog.
 * @internal
 */
export const MESSAGES_EN = {
    // The general refusals (GENERAL_REFUSALS in verbs/VerbCore.ts).
    'not-committed': {
        message: '{$verb} did not change the model.',
        note: 'The history kept nothing and gave no reason. verb: the verb\'s name, such as Offset.',
        params: { verb: 'text' },
    },
    'postcondition-refused': {
        message: '{$verb} would have left the model invalid, so nothing was changed.',
        note: 'The check after each edit found a broken rule; the rules are listed separately. verb: the verb\'s name.',
        params: { verb: 'text' },
    },
    'read-only-context': {
        message: '{$verb} would change a read-only mesh.',
        note: 'The host keeps this mesh read-only. verb: the verb\'s name.',
        params: { verb: 'text' },
    },
    'threw': {
        message: 'The kernel failed in a way it does not yet explain. Nothing was changed.',
        note: 'An internal failure no refusal names. The internal text goes to bug reports, never to this sentence.',
    },
    // Operand refusals.
    'given-twice/invalid-operands': {
        message: '{$verb}: {$word} is given twice, in the operands and in the options; give it in the options.',
        note: 'A how-word (such as contact or imprint) was given both as an operand and as an option. verb: the verb\'s name; word: the operand name, as written in code.',
        params: { verb: 'text', word: 'text' },
    },
    // Boolean refusals.
    'coincidence-contradicts': {
        message: 'The two solids meet here in a way the kernel judged both as one point and as two points apart, so the model was left unchanged.',
        detail: 'Move one solid so the two either meet exactly or stand clearly apart here.',
        note: 'ADR-309: the answer would depend on how the solids are turned, so the Boolean refuses in every orientation.',
    },
    // Notices.
    'postcondition-skipped': {
        message: '.input {$reason :string} .match $reason vertex-cap {{The model is too large to check after each edit, so this edit was not checked.}} * {{Checking the model after each edit takes too long at its size, so this edit was not checked.}}',
        note: 'A warning: the edit stands but was not checked. reason: vertex-cap (too many corners) or cost-budget (too slow).',
        params: { reason: 'text' },
    },
} as const satisfies MessageCatalog;
