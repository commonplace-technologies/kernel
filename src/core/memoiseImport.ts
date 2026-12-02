/**
 * One in-flight `import()` per module: overlapping callers share the
 * resolve instead of racing it, and a rejected load is forgotten so the
 * next caller retries. Why this matters under vitest is told in
 * host code, which re-exports it for the app's loaders.
 *
 * It lives here, outside `platform/`, because the kernel's lazy loaders
 * use it too, and the kernel package does not reach the app's platform
 * layer or its demo-build flag (`eslint-rules/kernel-package.mjs`).
 */
/** @internal */
export function memoiseImport<T>(load: () => Promise<T>): () => Promise<T> {
    let inflight: Promise<T> | null = null;
    return () => {
        if (inflight === null) {
            inflight = load().catch((err: unknown) => {
                inflight = null;
                throw err;
            });
        }
        return inflight;
    };
}
