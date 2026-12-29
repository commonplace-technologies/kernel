// The public `insert` verb, beside `move` in spirit; it lives in its own
// file to keep kernelApi.ts under its size cap.
import type { RefusalCode } from './kernelCanRun';
import { namedVerb } from './kernelDryRun';
import type { InsertParams } from './verbTypes';
import { insertModel } from './verbs/insertVerb';

/**
 * Insert another model into the edited one, moved by a rotation and a
 * translation: its solids, sheets, loose edges and points, as one undo
 * step. The other model is read, never changed; an entity whose id the
 * edited model already holds comes in under a new id. What comes in is not
 * cut against what is there: solids that touch or overlap stay apart
 * (`unite` joins them). A scale or a mirror is refused with `not-rigid`,
 * the model itself with `same-operand`.
 *
 * @since 2026-Q4
 * @stability experimental
 * @experimental — stable-by target: 2027-Q2
 */
export const insert = namedVerb<InsertParams, undefined, RefusalCode<'insert'>>('insert', insertModel);
