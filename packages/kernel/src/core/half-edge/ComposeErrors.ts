/**
 * The typed compose failure. The compose-fallback
 * notification channel the host's shell listens on is
 * host code, outside the kernel package: only
 * the host's scene graph composes.
 *
 * Lives in its own manifold-free module (NOT the live composer's)
 * on purpose: the live composer statically imports the manifold-3d
 * WASM bundle, which the scene graph / the app shell keep out of the
 * initial bundle via dynamic import. Both of those need these symbols
 * statically, so they must not transitively pull the WASM in.
 *
 * Pattern mirrors `MeshPostconditionGate`'s refusal handler: core owns
 * the channel and stays UI-free; the app shell installs a toast +
 * telemetry handler at bootstrap.
 */

/**
 * Thrown when manifold-3d rejects an INPUT mesh as non-manifold. This
 * is the composer's EXPECTED transient failure: user gestures (offset
 * drags, mid-construction states) routinely pass through non-manifold
 * intermediate geometry, and the caller's fall-back-to-raw-positive is
 * the correct handling. Handlers use this type to separate "your
 * geometry can't be composed right now" (routine, console-only) from
 * an unexpected composer crash (e.g. a spread-argument RangeError),
 * which means a void is silently not cutting and MUST be surfaced.
 * @internal
 */
export class ComposeInputRejection extends Error {
    constructor(message: string) {
        super(message);
        this.name = 'ComposeInputRejection';
    }
}
