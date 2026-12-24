/**
 * Every fuzzer the hunt drives, by name. A fuzzer joins with one line here
 * (`HuntTarget.ts` says what it must provide).
 */
import type { HuntTarget } from './HuntTarget';
import { DRAW_HUNT_TARGETS } from '../draw-soak/huntTargets';
import { FOLD_HUNT_TARGETS } from '../fold-soak/huntTargets';
import { VERB_HUNT_TARGETS } from '../verb-soak/huntTargets';
import { KERNEL_HUNT_TARGETS } from './kernelTargets';
import { SELF_TEST_TARGET } from './selfTestTarget';

/**
 * The registered targets.
 * @internal
 */
export const HUNT_TARGETS: HuntTarget[] = [
    ...(KERNEL_HUNT_TARGETS as HuntTarget[]),
    ...(VERB_HUNT_TARGETS as HuntTarget[]),
    ...(FOLD_HUNT_TARGETS as HuntTarget[]),
    ...(DRAW_HUNT_TARGETS as HuntTarget[]),
    ...(process.env.FUZZ_HUNT_SELFTEST === '1' ? [SELF_TEST_TARGET as HuntTarget] : []),
];

/**
 * The target named `name`; throws on an unknown name.
 * @internal
 */
export function huntTarget(name: string): HuntTarget {
    const t = HUNT_TARGETS.find((x) => x.name === name);
    if (!t) throw new Error(`fuzz hunt: no target named '${name}' (have ${HUNT_TARGETS.map((x) => x.name).join(', ')})`);
    return t;
}
