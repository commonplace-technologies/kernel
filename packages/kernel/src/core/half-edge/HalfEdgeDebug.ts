// --- Debug logging ---
//
// Face-detection / face-splitting / auto-fold operations fire on every
// mesh mutation, which on complex geometry means several times per
// mouse-move. The console logs are valuable for diagnosing topology
// bugs but murderous on hot-path perf — especially with DevTools open,
// where each `console.log` call forces a string format + IPC round-trip.
//
// Gate them behind a module-level flag. Default OFF. Flip on at runtime
// via `window.__HALFEDGE_DEBUG__ = true` in the console, or set the
// `VITE_HALFEDGE_DEBUG` env var at build time.
//
// Extracted verbatim from `HalfEdgeMesh.ts` in an earlier carve-up so
// the carved-out kernel modules (`FaceDetection.ts`, …) share the same
// gate without a runtime import cycle back into the mesh class module.
const HALFEDGE_DEBUG: boolean = (() => {
    try {
        // Runtime override takes precedence so you can flip it in a
        // deployed build without rebuilding.
        if ((globalThis as { __HALFEDGE_DEBUG__?: boolean }).__HALFEDGE_DEBUG__) {
            return true;
        }
    } catch { /* ignore (SSR / locked-down contexts) */ }
    try {
        // Vite replaces `import.meta.env.VITE_*` at build time.
        const env = (import.meta as unknown as { env?: Record<string, string | undefined> }).env;
        if (env?.VITE_HALFEDGE_DEBUG === 'true') return true;
    } catch { /* ignore */ }
    return false;
})();

/** @internal */
export function halfEdgeDebug(msg: string): void {
    if (HALFEDGE_DEBUG) console.log(msg);
}
