/**
 * DevCommandValidation — default-on dev-build per-command
 * mesh validation (write-time invariant catching).
 *
 * # Why this exists
 *
 * The kernel's own invariant checking is opt-in: `runPostcondition`
 * (EulerOperators.ts) validates only when the caller passes
 * `validate=true`, so in practice topology corruption surfaces at READ
 * time — a bounded loop walker hitting its step cap three commands
 * later — instead of WRITE time. A host's deferred watchdog narrows the gap but not the attribution: it runs
 * `validateMesh` *deferred* (requestIdleCallback) and *debounced*
 * (rapid commands collapse to one check), so its report may blame a
 * later command than the one that corrupted the mesh.
 *
 * This module closes the attribution gap: the command manager calls
 * {@link validateMeshAfterCommand} synchronously after every successful
 * execute / undo / redo, so a failed invariant is pinned to exactly the
 * command (one user gesture) that introduced it. Per-COMMAND granularity
 * — not per-Euler-op — keeps the cost to one validation per gesture.
 *
 * # Reporting channel — integrates with, doesn't replace, the watchdog
 *
 * On failure the default handler emits a loud, actionable
 * `console.error` naming the command, the action, and the validator
 * errors. It deliberately does NOT capture snapshots, write IndexedDB,
 * or file GitHub issues — the host's watchdog already owns that
 * durable channel (it is wired to the very same command manager
 * after-execute path in host code and will independently see the same
 * errors at idle, dedup-gated). Division of labor:
 *
 *   - this module  = immediate, synchronous, correctly-attributed signal
 *   - the watchdog = deferred, durable capture (snapshot / IDB / GitHub)
 *
 * The handler is injectable ({@link setDevCommandValidationFailureHandler})
 * so the app shell can additionally route failures to a toast without
 * this core module importing UI state.
 *
 * The mesh is NEVER rolled back — report, don't destroy the user's
 * (possibly recoverable) state. Undo remains available and is
 * snapshot-based, so the user can step back past the corruption.
 *
 * # Gating — dev on, prod off, tests opt-in
 *
 * Default = `import.meta.env.DEV && !<test context>`:
 *
 *   - a host's Vite dev server: DEV=true, MODE='development'
 *     → ON. This is the "default-on dev-build" acceptance.
 *   - `vite build` (production): DEV=false → OFF. The hot path gains
 *     one boolean check per command; the perf-budget gate
 *     stays meaningful.
 *   - Vitest: test context → OFF by default. Naively gating on DEV
 *     alone would run a full `validateMesh` after every command in all
 *     ~4,700 tests (vitest reports DEV=true) and slow the suite badly;
 *     tests that WANT write-time validation opt in explicitly via
 *     {@link setDevCommandValidation}. This is the deliberate
 *     resolution of the DEV-vs-TEST tension.
 *
 * "Test context" is detected as `import.meta.env.MODE === 'test'` OR
 * the kernel's own self-check variable (`KERNEL_SELF_CHECKS`,
 * hostEnvironment.ts; never a test runner's own `VITEST`) — NOT `import.meta.env.TEST`: verified
 * empirically that this repo's runner (vitest 4.1.4, node environment)
 * exposes only BASE_URL/DEV/MODE/PROD/SSR on `import.meta.env`, with
 * MODE='test' and process.env.VITEST='true'. The env read otherwise
 * follows the PerfInstrumentation precedent (resolved once at module
 * load, optional-chained so non-Vite contexts degrade to OFF).
 *
 * # Repeat-report suppression
 *
 * Once a mesh is corrupt, every subsequent command would re-report the
 * SAME errors — spamming the console and, worse, mis-attributing the
 * corruption to innocent later commands. We therefore report only on
 * error-signature TRANSITIONS: a report fires when the validator's
 * error set differs from the previously-reported one, and the
 * suppression resets as soon as the mesh validates clean again (e.g.
 * the user undoes past the corruption). This mirrors the watchdog's
 * dedup in spirit, scoped per-transition instead of per-time-window.
 */

import { HalfEdgeMesh } from '../half-edge/HalfEdgeMesh';
import { validateMesh } from '../half-edge/MeshValidator';
import type { Command } from './Command';
import { KERNEL_SELF_CHECKS } from '../hostEnvironment';

// ---------------------------------------------------------------------------
// Perf escape hatch
// ---------------------------------------------------------------------------

/**
 * Vertex-count ceiling above which per-command validation is SKIPPED
 * (not sampled — skipping is predictable; a sampled check that happens
 * to miss the corrupting command would defeat the whole point of
 * write-time attribution).
 *
 * Rationale for 10,000:
 *
 *   - `validateMesh` is a linear sweep over V/E/F with bounded loop
 *     walks — the same asymptotic order as the full-mesh `toJSON()`
 *     that `SnapshotCommand` already performs (formerly twice) per
 *     command. The perf-budget gate measures `toJSON` on a 12k-vertex
 *     triangle soup at ~12 ms per 10 calls locally (~1.2 ms/call);
 *     `validateMesh`'s constant factor is a few times larger (multiple
 *     rules, rotation walks), so 10k vertices keeps the worst-case
 *     dev-build check in low-single-digit milliseconds — well inside a
 *     16 ms frame, imperceptible against the serialization work the
 *     command already does.
 *   - Real models in a host app
 *     today sit far below 100k vertices; 10k covers every current
 *     authoring scenario and test fixture (the largest perf fixture is
 *     12k vertices, deliberately just past this cap).
 *   - Nothing is lost above the cap except write-time ATTRIBUTION: a
 *     host's watchdog has no size threshold and still validates large
 *     meshes at idle, so detection coverage is unchanged.
 *
 * Kept here (not in KernelTolerances.ts) per that module's own scope
 * note: this is a diagnostics-policy knob of the command loop, not a
 * kernel-internal numerical tolerance.
 * @internal
 */
export const DEV_VALIDATION_MAX_VERTICES = 10_000;

// ---------------------------------------------------------------------------
// Enabled state
// ---------------------------------------------------------------------------

// Resolved once at module load, PerfInstrumentation-style. Vite dev:
// DEV=true, MODE='development' → true. `vite build`: DEV=false →
// false. Vitest: DEV=true but MODE='test' (+ process.env.VITEST) →
// false (suite-wide cost guard; tests opt in via
// setDevCommandValidation). Non-Vite contexts: env undefined → false.
const _env = (import.meta as { env?: { DEV?: boolean; MODE?: string } }).env;

// `process` is read through globalThis (not the bare identifier) so
// the module typechecks and runs in the browser bundle, where Vite
// does not polyfill `process`.
const _isTestContext: boolean =
    _env?.MODE === 'test' ||
    KERNEL_SELF_CHECKS;

/**
 * The build-time default for the per-command validation flag. Exported
 * so tests can pin the gating contract (`false` under vitest, by
 * design) without depending on test execution order.
 * @internal
 */
export const DEV_COMMAND_VALIDATION_DEFAULT: boolean =
    (_env?.DEV ?? false) && !_isTestContext;

let _enabled: boolean = DEV_COMMAND_VALIDATION_DEFAULT;

/**
 * Explicit override for the per-command validation flag. Intended for:
 *   - tests that want write-time validation despite the TEST default
 *     (kernel-surgery suites, fuzz harnesses),
 *   - a developer console escape hatch in either direction.
 *
 * The default ({@link DEV_COMMAND_VALIDATION_DEFAULT}) is the shipping
 * contract; this setter never persists.
 * @internal
 */
export function setDevCommandValidation(enabled: boolean): void {
    _enabled = enabled;
}

/**
 * Current state of the per-command validation flag.
 *
 * @internal
 */
export function isDevCommandValidationEnabled(): boolean {
    return _enabled;
}

// ---------------------------------------------------------------------------
// Failure reporting
// ---------------------------------------------------------------------------

/**
 * Everything a reporting channel needs to surface a write-time failure.
 *
 * @internal
 */
export interface CommandValidationFailure {
    /** `Command.name` of the offending command (or 'unknown'). */
    commandName: string;
    /** Which command-loop edge fired the check. */
    action: 'execute' | 'undo' | 'redo';
    /** The full `validateMesh` error list (untruncated). */
    errors: string[];
    /** Vertex count at check time (for triage / threshold context). */
    vertexCount: number;
}

/** How many validator errors the default console report prints in full. */
const MAX_ERRORS_IN_CONSOLE_REPORT = 10;

function defaultFailureHandler(failure: CommandValidationFailure): void {
    const shown = failure.errors.slice(0, MAX_ERRORS_IN_CONSOLE_REPORT);
    const more = failure.errors.length - shown.length;
    console.error(
        [
            `[DevCommandValidation] Mesh invariants violated after ${failure.action} ` +
                `"${failure.commandName}" — ${failure.errors.length} error(s) ` +
                `(${failure.vertexCount} vertices):`,
            ...shown.map(e => `  • ${e}`),
            ...(more > 0 ? [`  … +${more} more`] : []),
            'Write-time check: THIS command introduced the corruption ' +
                '(the idle-time watchdog report may attribute later). ' +
                'The mesh has NOT been rolled back — undo to step back past it. ' +
                'Identical follow-up reports are suppressed until the error set changes.',
        ].join('\n'),
    );
}

let _failureHandler: (failure: CommandValidationFailure) => void = defaultFailureHandler;

/**
 * Replace the failure-reporting channel (pass `null` to restore the
 * default console.error reporter). Lets the app shell add a toast, or
 * a test assert on structured failures, without a new global channel —
 * the durable snapshot/IDB/GitHub path stays the host's watchdog's.
 * @internal
 */
export function setDevCommandValidationFailureHandler(
    handler: ((failure: CommandValidationFailure) => void) | null,
): void {
    _failureHandler = handler ?? defaultFailureHandler;
}

// ---------------------------------------------------------------------------
// The hook
// ---------------------------------------------------------------------------

/** Last-reported error signature; null = mesh was clean at last check. */
let _lastReportedSignature: string | null = null;

/** One console.info per session when the size skip first engages. */
let _sizeSkipLogged = false;

/**
 * Validate the mesh a command just mutated. Called by
 * the command manager after every successful execute / undo / redo.
 *
 * No-ops (in order) when: the flag is off; the command exposes no
 * `validationTarget` that is a `HalfEdgeMesh` (camera moves,
 * scene-graph snapshots); or the mesh exceeds
 * {@link DEV_VALIDATION_MAX_VERTICES}.
 *
 * Never throws and never mutates the mesh — diagnostics must not break
 * the command loop (same contract as the host's watchdog). A throwing
 * `validateMesh` (possible on grossly corrupt topology) is itself
 * reported as the failure rather than swallowed.
 * @internal
 */
export function validateMeshAfterCommand(
    command: Command,
    action: 'execute' | 'undo' | 'redo',
): void {
    if (!_enabled) return;

    const target = command.validationTarget;
    // instanceof (not the IGeometryKernel `type` discriminant) so test
    // doubles / mock kernels are skipped rather than crashed on.
    if (!(target instanceof HalfEdgeMesh)) return;

    if (target.vertices.size > DEV_VALIDATION_MAX_VERTICES) {
        if (!_sizeSkipLogged) {
            _sizeSkipLogged = true;
            console.info(
                `[DevCommandValidation] mesh exceeds ${DEV_VALIDATION_MAX_VERTICES} vertices — ` +
                    'per-command validation skipped from here on (the idle-time ' +
                    'a watchdog still validates large meshes).',
            );
        }
        return;
    }

    let errors: string[];
    try {
        // checkRotationClosure (validator-enforcement lane, 2026-07-25):
        // rule 11 — the canonical DCEL circulation `h = h.twin.next`
        // must close at every vertex — is enabled HERE because this
        // layer is dev-only, report-don't-throw, and already bounded by
        // DEV_VALIDATION_MAX_VERTICES (10k), which caps rule 11's
        // O(V·E) worst case at low-single-digit milliseconds. It
        // catches the corruption family at WRITE
        // time instead of as a bounded-walker hang three commands
        // later. Known caveat (see the rule's MeshValidator docstring
        // for the live blocker list): a handful of kernel paths still
        // produce rotations this rule refuses — `reverseFaceWinding`
        // over a threaded slit and the `deleteEntities` cascade among
        // them. Each is a genuine pre-existing defect being SURFACED,
        // not a false positive; reports are console-only in dev builds.
        // The frame-inset (`offsetFace`) and apex-collapse reports this
        // comment used to name are gone — that was one shared
        // off-by-one, fixed, and rule 17 (loop continuity) now catches
        // its shape with no opt-in at all.
        errors = validateMesh(target, undefined, { checkRotationClosure: true });
    } catch (e) {
        errors = [
            `validateMesh itself threw — topology too corrupt to walk: ` +
                `${e instanceof Error ? e.message : String(e)}`,
        ];
    }

    if (errors.length === 0) {
        _lastReportedSignature = null; // mesh healed — re-arm reporting
        return;
    }

    // Report only on error-signature transitions (see module doc).
    const signature = errors.join('\u0000');
    if (signature === _lastReportedSignature) return;
    _lastReportedSignature = signature;

    const failure: CommandValidationFailure = {
        commandName: command.name ?? 'unknown',
        action,
        errors,
        vertexCount: target.vertices.size,
    };
    try {
        _failureHandler(failure);
    } catch (e) {
        // A broken reporter must not break the command loop.
        console.warn('[DevCommandValidation] failure handler threw:', e);
    }
}

/**
 * Test hygiene — restore module defaults (flag, handler, suppression
 * state, skip-log latch). Mirrors PerfInstrumentation's `_resetPerfStats`
 * convention; production code never calls this.
 * @internal
 */
export function _resetDevCommandValidation(): void {
    _enabled = DEV_COMMAND_VALIDATION_DEFAULT;
    _failureHandler = defaultFailureHandler;
    _lastReportedSignature = null;
    _sizeSkipLogged = false;
}
