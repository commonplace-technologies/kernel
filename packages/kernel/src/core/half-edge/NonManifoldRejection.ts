/**
 * The non-manifold policy's typed refusal, apart from the sanitizer
 * (`NonManifoldSanitizer.ts`) so a caller that only catches it does not
 * load the sanitizer: the sanitizer is in the edit lane, off first paint
 * (its first-paint rule); this class is not.
 */
import type { SanitizerResult } from './NonManifoldSanitizer';

/**
 * Typed error class carrying a {@link SanitizerResult} payload.
 *
 * Thrown by kernel entry points when `checkManifoldInput`
 * returns `ok: false`. Distinguishes "structural rejection by the
 * non-manifold policy" from generic `Error`s (kernel bugs, malformed
 * input, etc.), so the UI layer can route it to a user-friendly
 * toast rather than a raw stack trace.
 *
 * Host code's command manager `onError` forwards `e.message` into
 * the app store hook, which renders as a toast via the host's dialog.
 * The `result.userMessage` is set as the `message` so the toast
 * shows the suggestion, not the topology jargon from `reason`.
 * @internal
 */
export class NonManifoldRejection extends Error {
    readonly result: SanitizerResult;
    constructor(result: SanitizerResult) {
        super(result.userMessage ?? result.reason ?? 'Non-manifold input rejected');
        this.name = 'NonManifoldRejection';
        this.result = result;
    }
}
