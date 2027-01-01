/**
 * The English message catalog: the sentence a person reads for each
 * refusal and notice code, written in the MessageFormat 2 subset of
 * `MessageFormat.ts`. English is the source every other language is
 * translated from, and the fallback for a code another catalog lacks.
 *
 * A key is a refusal or notice code, `verb/code` where one verb needs its
 * own sentence for a code it shares, `code#variant` for one of a code's
 * sentences, or `term.…` for a phrase other sentences name (`:term`).
 * Each subsystem's entries are in `en/`; the general ones are here.
 *
 * Each entry has a `message` (one sentence: what was refused and why), an
 * optional `detail` (what would work instead), an optional `note` for
 * translators, and the `params` its text reads, each with its kind. `messages.test.ts` holds the text to the
 * params, and `npm run strings` counts the sentences still written in
 * place, which move here.
 * @internal
 */
import type { MessageCatalog } from './say';
import { WRITERS_EN } from './en/writers';
import { DRAW_EN } from './en/draw';
import { SOLIDS_EN } from './en/solids';
import { EDIT_EN } from './en/edit';
import { READERS_EN } from './en/readers';
import { OPERANDS_EN } from './en/operands';
import { OFFSET_EN } from './en/offset';
import { MATERIALS_EN } from './en/materials';
import { BOOLEANS_EN } from './en/booleans';
import { FOLD_EN } from './en/fold';
import { SHEETS_EN } from './en/sheets';
import { COURSES_EN } from './en/courses';
import { WALLS_EN } from './en/walls';
import { IMPORT_EN } from './en/import';
import { FACE_KINDS_EN } from './en/faceKinds';
import { CIVIL_EN } from './en/civil';
import { CITYJSON_EN } from './en/cityjson';
import { LANDXML_EN } from './en/landXml';
import { PUSH_EN } from './en/push';
import { IFC_WHY_EN } from './en/ifcWhy';
import { STEP_WHY_EN } from './en/stepWhy';
import { STEPS_EN } from './en/steps';
import { CORE_EN } from './en/core';

/**
 * The English catalog.
 * @internal
 */
export const MESSAGES_EN = {
    ...WRITERS_EN,
    ...DRAW_EN,
    ...SOLIDS_EN,
    ...EDIT_EN,
    ...READERS_EN,
    ...OPERANDS_EN,
    ...OFFSET_EN,
    ...MATERIALS_EN,
    ...BOOLEANS_EN,
    ...FOLD_EN,
    ...SHEETS_EN,
    ...COURSES_EN,
    ...WALLS_EN,
    ...IMPORT_EN,
    ...FACE_KINDS_EN,
    ...CIVIL_EN,
    ...CITYJSON_EN,
    ...LANDXML_EN,
    ...PUSH_EN,
    ...IFC_WHY_EN,
    ...STEP_WHY_EN,
    ...STEPS_EN,
    ...CORE_EN,
    // The general refusals (GENERAL_REFUSALS in verbs/VerbCore.ts).
    'unsupported-geometry': {
        message: 'The component being edited holds no mesh, so there is nothing here to change.',
    },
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
    'loading': {
        message: 'A part of the kernel this step needs is still loading.',
        detail: 'Try again in a moment.',
    },
    'cannot-build': {
        message: 'The result could not be built. Nothing was changed.',
        note: 'The general sentence; a verb that knows what to try says it in its own entry.',
    },
    'zero-distance': {
        message: 'This step needs a distance other than zero.',
    },
    'threw': {
        message: 'The kernel failed in a way it does not yet explain. Nothing was changed.',
        note: 'An internal failure no refusal names. The internal text goes to bug reports, never to this sentence.',
    },
    'canceled': {
        message: '{$verb} was canceled before it finished. Nothing was changed.',
        note: 'The caller stopped the verb with its signal (the option `signal`). verb: the verb\'s name, such as Unite.',
        params: { verb: 'text' },
    },
    'timed-out': {
        message: '{$verb} did not finish within its time limit of {$seconds} seconds. Nothing was changed.',
        note: 'The caller gave the verb a time limit (the option `timeLimit`, in milliseconds) and the verb ran past it. verb: the verb\'s name; seconds: the limit in seconds.',
        params: { verb: 'text', seconds: 'number' },
    },
    'model-changed': {
        message: '{$verb} finished after the model had changed, so its result was not kept. Nothing was changed.',
        note: 'The verb ran on a worker (the option `workers`) and the host changed the model meanwhile; keeping the result would take that change back. verb: the verb\'s name, such as Unite.',
        params: { verb: 'text' },
    },
    // Operand refusals.
    'in-operands/invalid-operands': {
        message: '{$verb}: give {$word} in the options, the third argument, not in the operands.',
        note: 'A how-word (such as contact or imprint) was given as an operand; since 0.2.0 it is an option only. verb: the verb\'s name; word: the option name, as written in code.',
        params: { verb: 'text', word: 'text' },
    },
    'time-limit/invalid-operands': {
        message: '{$verb}: the time limit must be a number of milliseconds above zero.',
        note: 'The option timeLimit was zero, negative or not a number. verb: the verb\'s name, as written in code.',
        params: { verb: 'text' },
    },
    'workers/invalid-operands': {
        message: '{$verb}: {$operand} is a function, and a function cannot be sent to a worker. Run it without workers.',
        note: 'The option workers runs the verb on a worker, and every operand and option must be copied there. verb: the verb\'s name, as written in code; operand: where the function is, such as operands.where.',
        params: { verb: 'text', operand: 'text' },
    },
    // Boolean refusals.
    'coincidence-contradicts': {
        message: 'The two solids meet here in a way the kernel judged both as one point and as two points apart, so the model was left unchanged.',
        detail: 'Move one solid so the two either meet exactly or stand clearly apart here.',
        note: 'ADR-309: the answer would depend on how the solids are turned, so the Boolean refuses in every orientation.',
    },
    // Notices.
    'imprint.not-run': {
        message: '{$verb} kept its change, but did not cut it where it crosses the model.',
        note: 'A notice (codes imprint.failed and imprint.not-cut). verb: the verb\'s name, such as Loft.',
        params: { verb: 'text' },
    },
    'validate.unchecked': {
        message: '.input {$rule :string} .match $rule 32 {{Pinched faces were not checked because that check had not loaded. Await loadKernel(), then call validate() again.}} * {{Faces lying on each other in one shell were not checked because that check had not loaded. Await loadKernel(), then call validate() again.}}',
        note: 'validate() lists it under unchecked. rule: 32 (a face whose loop passes through a corner twice) or 36 (coincident faces).',
        params: { rule: 'text' },
    },
    'postcondition-skipped': {
        message: '.input {$reason :string} .match $reason vertex-cap {{The model is too large to check after each edit, so this edit was not checked.}} * {{Checking the model after each edit takes too long at its size, so this edit was not checked.}}',
        note: 'A warning: the edit stands but was not checked. reason: vertex-cap (too many corners) or cost-budget (too slow).',
        params: { reason: 'text' },
    },
} as const satisfies MessageCatalog;
