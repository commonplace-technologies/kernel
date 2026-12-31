// The public `mirror` verb; it lives in its own file to keep kernelApi.ts
// under its size cap.
import type { RefusalCode } from './kernelCanRun';
import { namedVerb } from './kernelDryRun';
import type { MirrorParams, MirrorValue } from './verbTypes';
import { mirror as mirrorImpl } from './verbs/mirrorVerb';

/**
 * Mirror whole bodies in a plane, in place or as a copy, as one undo step:
 * every curve and surface is reflected exactly, and every face is turned
 * over so it faces out again. Crease marks and fold angles keep their
 * mountain and valley. In place, every id is kept; a copy's ids are new,
 * each `made` from the one it is the image of. A copy is not joined to
 * what it touches. Refusals: `zero-normal`, `unknown-body`, `shared-edge`
 * (an edge of three or more faces), `would-stretch`.
 *
 * @since 2026-Q4
 * @stability experimental
 * @experimental — stable-by target: 2027-Q2
 */
export const mirror = namedVerb<MirrorParams, MirrorValue, RefusalCode<'mirror'>>('mirror', mirrorImpl);
