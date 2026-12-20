/**
 * What a generated guard test (`guards/<bucket>.test.ts`) calls: replay a
 * shrunk hunt case and throw when it still fails.
 *
 * The triage writes each guard as `it.fails` while the bucket is open; the
 * fix's PR flips it to `it`. A replay that now fails in another bucket
 * still throws, naming that bucket: the fix moved the failure, it did not
 * end it.
 */
import { huntTarget } from './targets';
import { bucketId, bucketKey } from './signature';

/**
 * Runs `c` on the target named `target` and throws unless it runs clean.
 * @internal
 */
export async function expectCleanReplay(target: string, bucket: string, c: unknown): Promise<void> {
    const t = huntTarget(target);
    // Every replay, not once per worker: in a shared worker another test
    // file may have reset what the setup set (a verb target's postcondition
    // gate), and a replay without it accepts a result the gate rolls back.
    await t.setup?.();
    const failure = await t.run(c);
    if (!failure) return;
    const id = bucketId(bucketKey(failure));
    throw new Error(
        `${id === bucket ? `Bucket ${bucket} still reproduces` : `Bucket ${bucket} is gone, but the case now fails in bucket ${id}`}: ` +
        `step ${failure.step} (${failure.op}), ${failure.kind}:\n` + failure.errors.slice(0, 5).map((e) => `  - ${e}`).join('\n'),
    );
}
