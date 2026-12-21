/**
 * MeshPostconditionGate — the PRODUCTION mesh-invariant postcondition
 * (ADR-080 Phase-3 plan W13 / R6+Q7, decision 2026-07-17).
 *
 * # What it is
 *
 * After every gesture-initiated command that mutates a `HalfEdgeMesh`,
 * the gate runs `validateMesh` and compares the violation set against
 * the mesh's accepted baseline. A command that introduces NEW
 * violations is **refused**: the command manager rolls the kernel
 * back to the command's before-state, the command never reaches the
 * undo stack, and the injected refusal handler surfaces a toast +
 * telemetry. The user experiences "gesture refused with an
 * explanation" instead of "model silently invalid" — the launch bar
 * the W13 ruling names.
 *
 * # Both substrates, one switch
 *
 * The check runs at per-COMMAND granularity, which covers the legacy
 * `detectFace` cascade and the ADR-080 arrangement sync from the same
 * seam — every gesture on either substrate commits through
 * the command manager. This is the ruling's load-bearing scope
 * amendment (a declined plane routes to legacy, so a postcondition
 * scoped to the routed call sites would never fire on the arc cliff),
 * and it converts the rim-bridge family from silent corruption
 * into a refused gesture on the legacy substrate. It also closes the
 * `runSync` sketch-route gap (the one `reconcile` path with no
 * `validate` step) — the commit that wraps it is checked here.
 *
 * Per-command granularity also resolves the ruling's builder-loop cost
 * caveat by construction: a builder loop (`addCuboidShell` → repeated
 * `makeFaceEdge`) runs INSIDE one command, so it costs one validation
 * per gesture, not one per op. (The per-OP hook stays a
 * dev/test attribution tool — see `DevEdgeConstructionValidation.ts`.)
 *
 * # The delta requirement (ruling caveat (a))
 *
 * The predicate is *"did this command introduce new violations"*, not
 * *"is the mesh valid."* An absolute check would refuse every gesture
 * on an already-invalid mesh (prior bug, imported file) and brick the
 * model — turning a latent defect into total loss of function. The
 * gate therefore keeps a per-mesh BASELINE violation set (WeakMap):
 *
 *  - baseline is established on first contact (before the first
 *    checked command mutates the mesh), and refreshed after every
 *    accepted execute / undo / redo;
 *  - refusal compares post-state violations against the baseline and
 *    fires only on violations NOT already in it;
 *  - a refused command leaves the baseline untouched (the rollback
 *    restored exactly the baseline state).
 *
 * Violation strings embed stable entity ids, so set-difference is a
 * faithful "new violation" test across unrelated commands.
 *
 * # Cost envelope, the size cap, and the measured budget
 *
 * One check per gesture, so the cost is O(V) per GESTURE, never per op.
 * Re-measured 2026-07-26 on a many-small-shells fixture
 * (a grid of unit cuboids — E ≈ 1.5·V, F ≈ 0.75·V, the densest
 * face-per-vertex shape the kernel authors), median of 5–9 reps,
 * M-series laptop:
 *
 * ```
 *   V        validateMesh med   p95      µs/vtx   toJSON med   ratio
 *   1 000      1.1 ms          3.2 ms    1.09      0.2 ms      5.7×
 *   3 000      2.8 ms          6.5 ms    0.94      0.8 ms      3.7×
 *   6 256      6.5 ms         11.1 ms    1.04      1.2 ms      5.5×
 *  12 504     12.2 ms         13.7 ms    0.98      2.9 ms      4.2×
 *  25 000     30.8 ms         32.9 ms    1.23      9.2 ms      3.4×
 *  50 000    111.0 ms        186.2 ms    2.22     40.1 ms      2.8×
 * ```
 *
 * Two corrections to the original envelope this header carried. (1) The
 * quoted ~0.4 µs/vertex was measured on a sparser fixture; on dense
 * shells it is ~1.0–1.2 µs/vertex, so the 25k worst case is ~31 ms, not
 * ~10 ms — and the cost is NOT linear past ~25k (2.2 µs/vertex at 50k),
 * so extrapolating the old figure would have understated it ~5×.
 * (2) `validateMesh` is the DOMINANT O(V) pass of a gesture, not
 * a rounding error on top of one — it costs 3–6× the full `toJSON()`
 * that `SnapshotCommand` already performs. So the cap is load-bearing
 * and cannot simply be deleted.
 *
 * But a pure vertex cap is the wrong instrument, for this reason:
 * above it the refusal guarantee vanishes SILENTLY, on exactly
 * the large models where discovering corruption late is most expensive.
 * The shed is therefore now (a) driven by MEASURED cost on the user's
 * own hardware rather than a guessed constant, and (b) VISIBLE.
 *
 *  - {@link POSTCONDITION_BUDGET_MS} — the gate times every check. Two
 *    consecutive over-budget checks (or one check over 3× budget, so a
 *    genuinely huge mesh is not stalled twice before shedding) latch the
 *    shed for that mesh. A single over-budget outlier — a GC pause —
 *    does not. On the fixture above the latch engages around ~48k
 *    vertices (50k measures 111 ms median / 186 ms p95); on slower
 *    hardware it engages sooner, which is exactly the point.
 *  - {@link POSTCONDITION_MAX_VERTICES} — a hard backstop, raised from
 *    25k to 100k on the measurements above, so between 25k and the
 *    budget latch the guarantee is now KEPT (at ~30–110 ms per gesture
 *    commit) instead of shed.
 *  - The shed latch releases when the mesh shrinks well below the count
 *    it engaged at, so deleting most of a model restores the net.
 *  - Every shed fires {@link setMeshPostconditionSkipHandler} ONCE PER
 *    MESH (it was previously one `console.info` per SESSION, which a
 *    tester would never see), and {@link getMeshPostconditionStatus}
 *    reports the live per-mesh state.
 *
 * The idle-time watchdog still validates large meshes either
 * way — detection coverage is unchanged; only write-time REFUSAL is
 * shed. This is the A1 mitigation shape the plan names.
 *
 * ## Scoped checks (the structural fix; 2026-10-31)
 *
 * A mesh whole checks would put over the budget is no longer shed when it
 * keeps a change journal (ADR-120): it is checked where each command
 * wrote (`ScopedValidation.ts`). The journal is the touched-entity channel
 * this section once said was missing; `validateMesh` runs unchanged on a
 * view of the mesh that iterates only the touched entities and their
 * neighbors, so the rules and their messages are the same. Its baseline
 * starts empty, and a violation it has not seen is re-checked on the
 * rolled-back mesh before the refusal stands
 * (`MeshPostconditionRefusal.confirmFresh`): one found there too, or
 * about an entity already in violation there, is not the command's, and
 * the command is put back. A mesh without a journal sheds as before.
 *
 * Which of the two a journaled mesh gets is decided by its vertex count
 * alone ({@link POSTCONDITION_SCOPED_FROM_VERTICES}, 2026-11-29), not by
 * the measured budget: the same command on the same mesh gets the same
 * check on any machine. The budget still sheds a mesh without a journal.
 *
 * # Gating — production ON, tests opt in
 *
 * Unlike `DevCommandValidation` (dev-only, report-only, never rolls
 * back — the attribution layer), this gate defaults ON everywhere,
 * production and an application's own test runs included. The kernel's
 * own suite runs with it OFF (`KERNEL_SELF_CHECKS`, the suite-cost guard
 * precedent) and opts in via
 * {@link setMeshPostconditionGate}. A support escape hatch mirrors the
 * W21a kill-switch convention: the host setting `cpt.meshPostconditionGate`
 * (the host keeps it in `localStorage`) `'0'` disables / `'1'`
 * re-enables, honored in all non-test builds.
 */

import { editLane } from '../half-edge/EditLane';
import { HalfEdgeMesh } from '../half-edge/HalfEdgeMesh';
import { JournalMap } from '../half-edge/KernelJournal';
import type { SnapshotChanges, WriteTracker } from '../half-edge/ScopedValidation';
import { kernelPart } from '../kernelPart';
import type { Command } from './Command';
import { KERNEL_SELF_CHECKS, hostSetting } from '../hostEnvironment';

// ---------------------------------------------------------------------------
// Size cap
// ---------------------------------------------------------------------------

/**
 * Hard vertex-count backstop above which the production postcondition
 * is shed without even attempting a check (write-time refusal shed;
 * idle-time watchdog coverage remains).
 *
 * Raised 25k → 100k on the measurements in the header:
 * at ~1.2 µs/vertex the 25k cap was shedding the guarantee at ~31 ms
 * per gesture commit, which is nowhere near a reason to give up
 * corruption refusal. The real shed decision is now
 * {@link POSTCONDITION_BUDGET_MS}, measured on the user's own hardware
 * (it latches around ~48k on the header's fixture); this constant only
 * bounds the ONE exploratory check the budget needs in order to decide,
 * which matters because the cost is super-linear past ~25k (2.2 µs/vtx
 * at 50k vs 1.2 µs/vtx at 25k) — an unbounded backstop would let that
 * single check run into whole seconds on a very large model.
 *
 * Deliberately looser than `DEV_VALIDATION_MAX_VERTICES` (10k): the dev
 * build runs BOTH layers, production runs only this one.
 * @internal
 */
export const POSTCONDITION_MAX_VERTICES = 100_000;

/**
 * Per-check wall-clock budget, in milliseconds. A check that exceeds it
 * TWICE CONSECUTIVELY — or once by more than
 * {@link BUDGET_HARD_OVERAGE} × the budget — latches the shed for that
 * mesh. Two-strikes so a GC pause cannot silently disarm the net;
 * one-strike-if-huge so a genuinely oversized model is not stalled
 * twice before the gate gives up.
 *
 * 100 ms is a gesture-COMMIT budget (mouse-up), not a frame budget —
 * the gate runs once per committed command, never during a drag. On
 * the header's fixture that latches around ~85k vertices.
 * @internal
 */
export const POSTCONDITION_BUDGET_MS = 100;

/**
 * One check this many times over budget sheds immediately.
 * @internal
 */
export const BUDGET_HARD_OVERAGE = 3;

/**
 * A shed latch releases when the mesh shrinks to this fraction of the
 * vertex count it engaged at — so deleting most of a large model
 * restores the refusal guarantee instead of leaving the session
 * permanently unprotected.
 * @internal
 */
export const SHED_RELEASE_FRACTION = 0.75;

// ---------------------------------------------------------------------------
// Enabled state
// ---------------------------------------------------------------------------

// Off only in the kernel's own suite, never because a test runner is present.
const _isTestContext: boolean = KERNEL_SELF_CHECKS;

/**
 * Pure resolution of the support escape hatch — mirrors
 * `resolveArrangementFacesOverride` (W21a) so the contract is directly
 * testable: `'0'` → force-off, `'1'` → force-on, anything else → the
 * shipping default. Test contexts never read storage.
 * @internal
 */
export function resolveMeshPostconditionOverride(
    isTestContext: boolean,
    storedValue: string | null,
): boolean | null {
    if (isTestContext) return null;
    if (storedValue === '0') return false;
    if (storedValue === '1') return true;
    return null;
}

/**
 * The build-time default: ON everywhere except the kernel's own test suite —
 * production is the point (W13 is the production postcondition), dev
 * keeps identical behavior so refusals reproduce there. Exported so
 * tests can pin the gating contract.
 * @internal
 */
export const MESH_POSTCONDITION_GATE_DEFAULT: boolean = !_isTestContext;

let _enabled: boolean = (() => {
    const stored = hostSetting('cpt.meshPostconditionGate');
    return (
        resolveMeshPostconditionOverride(_isTestContext, stored) ??
        MESH_POSTCONDITION_GATE_DEFAULT
    );
})();

/**
 * Explicit override (tests opting in; console escape hatch). Never
 * persists.
 * @internal
 */
export function setMeshPostconditionGate(enabled: boolean): void {
    _enabled = enabled;
}

/**
 * Current state of the production postcondition gate.
 * @internal
 */
export function isMeshPostconditionGateEnabled(): boolean {
    return _enabled;
}

// ---------------------------------------------------------------------------
// Refusal reporting
// ---------------------------------------------------------------------------

/**
 * Everything the refusal channel needs to surface a refused gesture.
 * @since 2026-Q4
 * @stability experimental
 * @experimental — stable-by target: 2027-Q2
 */
export interface MeshPostconditionRefusal {
    /** `Command.name` of the refused command (or 'unknown'). */
    commandName: string;
    /** Violations this command would have introduced (not in baseline). */
    freshViolations: string[];
    /** Baseline violation count (pre-existing, tolerated by the delta). */
    preExistingViolations: number;
    /** Vertex count at check time. */
    vertexCount: number;
    /**
     * A refusal from a scoped check: called once the mesh is rolled back
     * to its before-state, it checks the same scope there and answers
     * whether any of {@link freshViolations} is new after all (`false`:
     * they were all there before, so the command must stand). Absent when
     * the check was whole, which knew the before-state already.
     */
    confirmFresh?: () => boolean;
}

function defaultRefusalHandler(refusal: MeshPostconditionRefusal): void {
    const shown = refusal.freshViolations.slice(0, 10);
    const more = refusal.freshViolations.length - shown.length;
    console.error(
        [
            `[MeshPostconditionGate] REFUSED "${refusal.commandName}" — it would have ` +
                `introduced ${refusal.freshViolations.length} new mesh invariant violation(s); ` +
                `the kernel was rolled back and nothing was committed ` +
                `(${refusal.vertexCount} vertices, ${refusal.preExistingViolations} pre-existing tolerated):`,
            ...shown.map(e => `  • ${e}`),
            ...(more > 0 ? [`  … +${more} more`] : []),
        ].join('\n'),
    );
}

let _refusalHandler: (refusal: MeshPostconditionRefusal) => void = defaultRefusalHandler;

/**
 * Replace the refusal channel (pass `null` to restore the console
 * default). The app shell installs a toast + telemetry handler here;
 * core stays UI-free.
 * @since 2026-Q4
 * @stability experimental
 * @experimental — stable-by target: 2027-Q2
 */
export function setMeshPostconditionRefusalHandler(
    handler: ((refusal: MeshPostconditionRefusal) => void) | null,
): void {
    _refusalHandler = handler ?? defaultRefusalHandler;
}

/** Invoke the refusal channel; a broken handler must not break the loop. */
function notifyRefusal(refusal: MeshPostconditionRefusal): void {
    try {
        _refusalHandler(refusal);
    } catch (e) {
        console.warn('[MeshPostconditionGate] refusal handler threw:', e);
    }
}

// ---------------------------------------------------------------------------
// Skip (shed) reporting
// ---------------------------------------------------------------------------

/**
 * Why the gate stopped checking a mesh.
 * @since 2026-Q4
 * @stability experimental
 * @experimental — stable-by target: 2027-Q2
 */
export type MeshPostconditionSkipReason = 'vertex-cap' | 'cost-budget';

/**
 * Everything the skip channel needs to tell a user (or a tester) that
 * write-time corruption refusal is no longer armed for this model.
 *
 * The earlier gate shed silently — one `console.info` per SESSION,
 * behind the cap, which nobody would ever see. A shed safety net is a
 * warning, not an info: this fires once per MESH so switching models
 * re-announces, and the app shell can surface it the same way it
 * surfaces a refusal.
 * @since 2026-Q4
 * @stability experimental
 * @experimental — stable-by target: 2027-Q2
 */
export interface MeshPostconditionSkip {
    /** Why the check stopped running. */
    reason: MeshPostconditionSkipReason;
    /** Vertex count when the shed engaged. */
    vertexCount: number;
    /** {@link POSTCONDITION_MAX_VERTICES} at the time. */
    maxVertices: number;
    /** Budget the check blew, in ms. */
    budgetMs: number;
    /** Measured duration that tripped the budget, or `null` for the cap. */
    measuredMs: number | null;
}

function defaultSkipHandler(skip: MeshPostconditionSkip): void {
    console.warn(
        `[MeshPostconditionGate] write-time invariant refusal is now OFF for this mesh ` +
            `(${skip.reason}: ${skip.vertexCount} vertices` +
            (skip.measuredMs !== null
                ? `, last check ${skip.measuredMs.toFixed(0)} ms vs ${skip.budgetMs} ms budget`
                : `, cap ${skip.maxVertices}`) +
            `). Gestures that corrupt the mesh will no longer be refused; the ` +
            `idle-time watchdog still reports corruption after the fact.`,
    );
}

let _skipHandler: (skip: MeshPostconditionSkip) => void = defaultSkipHandler;

/**
 * Replace the skip channel (pass `null` to restore the console
 * default). The app shell should install a toast + telemetry handler
 * here, exactly as it does for
 * {@link setMeshPostconditionRefusalHandler} — a silently-disarmed gate
 * is the worst property a gate can have.
 * @since 2026-Q4
 * @stability experimental
 * @experimental — stable-by target: 2027-Q2
 */
export function setMeshPostconditionSkipHandler(
    handler: ((skip: MeshPostconditionSkip) => void) | null,
): void {
    _skipHandler = handler ?? defaultSkipHandler;
}

function notifySkip(skip: MeshPostconditionSkip): void {
    try {
        _skipHandler(skip);
    } catch (e) {
        console.warn('[MeshPostconditionGate] skip handler threw:', e);
    }
}

// ---------------------------------------------------------------------------
// Per-mesh shed state + the measured-cost clock
// ---------------------------------------------------------------------------

let _now: () => number = () =>
    typeof performance !== 'undefined' ? performance.now() : Date.now();

/** Effective backstop; overridable by tests so the cap path is
 * exercisable without allocating a quarter-million vertices. */
let _maxVertices: number = POSTCONDITION_MAX_VERTICES;

/**
 * What a check has cost per vertex on this machine this session: the
 * last measured check on a mesh of at least {@link RATE_MIN_VERTICES}.
 * `null` until one has run. Lets a mesh too large to check within the
 * budget shed WITHOUT its exploratory check, which at 48k faces is a
 * one-off stall of over a second on the first edit of every large mesh.
 * The check costs more than linearly past ~25k vertices, so the estimate
 * errs low: a mesh it lets through still meets the measured budget.
 */
let _msPerVertex: number | null = null;

/** Smallest mesh whose check calibrates {@link _msPerVertex}. */
const RATE_MIN_VERTICES = 2_000;

/**
 * The rate assumed before any check has calibrated one: about half what
 * a check measured on a 4-core cloud container (0.016–0.018 ms per
 * vertex at 16k–64k vertices, 2026-10-31), so a fast machine is not
 * shed early. It sheds, unchecked, only a first mesh above ~37k
 * vertices (about 28k faces), which the measured rule would shed anyway
 * after stalling its first edit for a second or more.
 */
const DEFAULT_MS_PER_VERTEX = 0.008;

/**
 * The vertex count from which a mesh that keeps a change journal is
 * checked by scope: the mesh a whole check at
 * {@link DEFAULT_MS_PER_VERTEX} puts at {@link POSTCONDITION_BUDGET_MS}
 * (12,500 vertices). A count, never a time: whether a command is checked
 * whole or by scope must not hang on how fast the machine is or how busy
 * it was (NIST FTC 10, 2026-11-28: a step refused on an idle machine
 * committed on the loaded corpus host).
 * @internal
 */
export const POSTCONDITION_SCOPED_FROM_VERTICES = Math.round(POSTCONDITION_BUDGET_MS / DEFAULT_MS_PER_VERTEX);

let _scopedFrom: number = POSTCONDITION_SCOPED_FROM_VERTICES;

/**
 * Override {@link POSTCONDITION_SCOPED_FROM_VERTICES} (`null` restores
 * it). Test-only.
 * @internal
 */
export function _setMeshPostconditionScopedFrom(from: number | null): void {
    _scopedFrom = from ?? POSTCONDITION_SCOPED_FROM_VERTICES;
}

/**
 * Override the vertex backstop (pass `null` to restore
 * {@link POSTCONDITION_MAX_VERTICES}). Test-only — production reads the
 * constant.
 * @internal
 */
export function _setMeshPostconditionMaxVertices(max: number | null): void {
    _maxVertices = max ?? POSTCONDITION_MAX_VERTICES;
}

/**
 * Inject the clock the cost budget measures with. Tests use this to
 * drive the budget latch deterministically — the perf-CI discipline in
 * this repo forbids gating on real wall-clock, so the budget's BEHAVIOR
 * is tested against a fake clock and its CALIBRATION is recorded as
 * measurements in the header rather than asserted.
 * @internal
 */
export function _setMeshPostconditionClock(now: (() => number) | null): void {
    _msPerVertex = null;
    _now =
        now ??
        (() => (typeof performance !== 'undefined' ? performance.now() : Date.now()));
}

interface ShedState {
    /** Consecutive over-budget checks not yet enough to latch. */
    strikes: number;
    /** `null` while the gate is armed for this mesh. */
    shed: { reason: MeshPostconditionSkipReason; atVertexCount: number } | null;
}

const _shedStates = new WeakMap<HalfEdgeMesh, ShedState>();

function shedStateOf(mesh: HalfEdgeMesh): ShedState {
    let s = _shedStates.get(mesh);
    if (!s) {
        s = { strikes: 0, shed: null };
        _shedStates.set(mesh, s);
    }
    return s;
}

// ---------------------------------------------------------------------------
// Scoped checks (2026-10-31)
// ---------------------------------------------------------------------------

/**
 * Meshes checked by scope: a mesh whole checks would put over the budget
 * (the cost budget or the vertex cap) is, when it keeps a change journal,
 * checked only where each command wrote (`ScopedValidation.ts`) instead
 * of shed. Its reader of the journal: taken before each command to start
 * the scope afresh, and after it to read what the command wrote.
 */
const _scoped = new WeakMap<HalfEdgeMesh, WriteTracker>();

/** Whether a mesh too large to check whole is checked by scope (tests turn it off to exercise the shed). */
let _scopedEnabled = true;

/**
 * Turn scoped checks on or off (`null`: the default, on). Test-only: with
 * it off, a mesh over the budget sheds as it did before scoped checks.
 * @internal
 */
export function _setMeshPostconditionScoped(enabled: boolean | null): void {
    _scopedEnabled = enabled ?? true;
}

/** Whether `mesh` can be checked by scope: scoped checks on, and the mesh keeps a change journal. */
function scopable(mesh: HalfEdgeMesh): boolean {
    return _scopedEnabled && mesh.halfEdges instanceof JournalMap;
}

/** The scoped validator, off first paint: needed only once a mesh is too large to check whole. */
let scopedValidation: typeof import('../half-edge/ScopedValidation') | null = null;

/**
 * Load the scoped validator (started at the first mesh too large to check
 * whole; a test awaits it first).
 * @internal
 */
export const loadMeshPostconditionScoped = kernelPart('scoped-validation', async () => {
    scopedValidation = await import('../half-edge/ScopedValidation');
});

/**
 * Start checking `mesh` by scope: `true` when it is, `'loading'` while the
 * validator loads (that command is checked whole, the next by scope:
 * never an edit committed unchecked), `false` when
 * it cannot be (no journal, or scoped checks off).
 */
function enterScoped(mesh: HalfEdgeMesh): boolean | 'loading' {
    if (_scoped.has(mesh)) return true;
    if (!_scopedEnabled) return false;
    const sv = scopedValidation;
    if (sv === null) {
        void loadMeshPostconditionScoped().catch(() => { /* stays shed-capable */ });
        return 'loading';
    }
    const tracker = sv.trackWrites(mesh);
    if (!tracker) return false;
    // No take here: its first take reads untracked, so whatever command is
    // running now is checked whole, or by its snapshot delta. A mesh can
    // turn scoped at the check, after the command wrote (it crossed the
    // vertex cap, or a slow baseline raised the measured cost): a take
    // here started the scope after those writes, and the check passed
    // them unread. Before a command, the baseline takes as it starts.
    _scoped.set(mesh, tracker);
    shedStateOf(mesh).strikes = 0;
    if (!_baselines.has(mesh)) _baselines.set(mesh, { violations: new Set(), fingerprint: fingerprintOf(mesh) });
    return true;
}

/**
 * {@link checkMeshPostconditionAfterExecute} on a mesh checked by scope
 * (`ScopedValidation.checkWrites`). A violation it has not seen is
 * re-checked on the rolled-back mesh before the refusal stands
 * ({@link MeshPostconditionRefusal.confirmFresh}).
 */
function checkScoped(command: Command, mesh: HalfEdgeMesh, tracker: WriteTracker): MeshPostconditionRefusal | null {
    const writes = tracker.take();
    let baseline = _baselines.get(mesh);
    if (!baseline) {
        baseline = { violations: new Set(), fingerprint: fingerprintOf(mesh) };
        _baselines.set(mesh, baseline);
    }
    const sv = scopedValidation!;
    // The journal cannot say what a command that reloaded the mesh wrote
    // (`fromJSON` clears the maps): read it off the command's snapshots,
    // or, with none, check the whole mesh. Never pass it unchecked.
    let written: readonly unknown[] | null = writes.entities;
    if (writes.untracked) {
        const delta = snapshotChangesOf(command);
        written = delta ? sv.writtenByDelta(mesh, delta) : null;
    }
    const { fresh, confirmFresh } = written
        ? sv.checkWrites(mesh, written, baseline.violations)
        : sv.checkWhole(mesh, baseline.violations);
    if (fresh.length > 0) {
        return {
            commandName: command.name ?? 'unknown',
            freshViolations: fresh,
            preExistingViolations: baseline.violations.size,
            vertexCount: mesh.vertices.size,
            confirmFresh,
        };
    }
    baseline.fingerprint = fingerprintOf(mesh);
    return null;
}

/**
 * The delta between a snapshot command's before- and after-state
 * (`SnapshotCommand`, `StateChangeCommand`: `resolvedDelta`), or `null`
 * for a command that keeps none.
 */
function snapshotChangesOf(command: Command): SnapshotChanges | null {
    const delta = (command as { readonly resolvedDelta?: SnapshotChanges | null }).resolvedDelta;
    return delta ?? null;
}

const _quiet = new WeakSet<HalfEdgeMesh>();

/**
 * Keep the refusal and skip channels silent for `mesh`, a dry run's copy
 * (`DryRun.ts`): its refusal is the answer. The gate still checks it.
 * @internal
 */
export function quietMeshPostconditionChannels(mesh: HalfEdgeMesh): void {
    _quiet.add(mesh);
}

/**
 * Whether {@link quietMeshPostconditionChannels} silenced `mesh`.
 * @internal
 */
export function isMeshPostconditionQuiet(mesh: unknown): boolean {
    return mesh instanceof HalfEdgeMesh && _quiet.has(mesh);
}

function engageShed(
    mesh: HalfEdgeMesh,
    reason: MeshPostconditionSkipReason,
    measuredMs: number | null,
): 'scoped' | 'loading' | 'shed' {
    // Too large to check whole: checked by scope instead, when it can be
    // (and not shed while the scoped validator loads).
    const scoped = enterScoped(mesh);
    if (scoped === 'loading') return 'loading';
    if (scoped) return 'scoped';
    const state = shedStateOf(mesh);
    if (state.shed) return 'shed'; // already announced
    state.shed = { reason, atVertexCount: mesh.vertices.size };
    state.strikes = 0;
    if (!_quiet.has(mesh)) notifySkip({
        reason,
        vertexCount: mesh.vertices.size,
        maxVertices: _maxVertices,
        budgetMs: POSTCONDITION_BUDGET_MS,
        measuredMs,
    });
    return 'shed';
}

/**
 * Live per-mesh gate status — `armed: false` means a corrupting gesture
 * on this mesh will NOT be refused. Exposed so a dev panel, a test, or
 * the app shell can show whether the net is on rather than having to
 * infer it from a log line.
 * @internal
 */
export function getMeshPostconditionStatus(target: unknown): {
    armed: boolean;
    reason: MeshPostconditionSkipReason | 'gate-disabled' | 'not-a-mesh' | null;
} {
    if (!_enabled) return { armed: false, reason: 'gate-disabled' };
    if (!(target instanceof HalfEdgeMesh)) return { armed: false, reason: 'not-a-mesh' };
    const shed = shedStateOf(target).shed;
    return shed ? { armed: false, reason: shed.reason } : { armed: true, reason: null };
}

/**
 * Whether `target` is checked by scope. Test-only.
 * @internal
 */
export function _isMeshPostconditionScoped(target: HalfEdgeMesh): boolean {
    return _scoped.has(target);
}

// ---------------------------------------------------------------------------
// Baselines
// ---------------------------------------------------------------------------

interface Baseline {
    /** Accepted violation set. */
    violations: Set<string>;
    /**
     * Cheap O(1) fingerprint (entity counts) of the state the baseline
     * was computed on. Out-of-band mutations — an in-place `fromJSON`
     * load, a scene-graph restore that bypasses the command loop —
     * virtually always change a count; a stale-CLEAN baseline over a
     * loaded-invalid state would otherwise serially refuse every
     * subsequent gesture (the bricking shape the delta rule forbids).
     * `ensure` re-anchors when the pre-gesture fingerprint mismatches.
     */
    fingerprint: string;
}

function fingerprintOf(mesh: HalfEdgeMesh): string {
    return `${mesh.vertices.size}:${mesh.halfEdges.size}:${mesh.faces.size}`;
}

/** Baseline per mesh. Absent = not yet established. */
const _baselines = new WeakMap<HalfEdgeMesh, Baseline>();

function anchorBaseline(mesh: HalfEdgeMesh): void {
    _baselines.set(mesh, {
        violations: new Set(violationsOf(mesh)),
        fingerprint: fingerprintOf(mesh),
    });
}

/**
 * Run one check, timing it, and feed the measured-cost budget. The
 * CURRENT check always completes — the mesh in hand keeps its
 * guarantee; the budget only decides whether FUTURE gestures on this
 * mesh do.
 */
function violationsOf(mesh: HalfEdgeMesh): string[] {
    const t0 = _now();
    const result = runValidate(mesh);
    const elapsed = _now() - t0;
    if (mesh.vertices.size >= RATE_MIN_VERTICES) _msPerVertex = elapsed / mesh.vertices.size;

    const state = shedStateOf(mesh);
    // A mesh that can be checked by scope goes by its size alone (`gateApplies`).
    if (!state.shed && !scopable(mesh)) {
        if (elapsed > POSTCONDITION_BUDGET_MS * BUDGET_HARD_OVERAGE) {
            // Far past budget — do not stall a second gesture to confirm.
            engageShed(mesh, 'cost-budget', elapsed);
        } else if (elapsed > POSTCONDITION_BUDGET_MS) {
            state.strikes++;
            if (state.strikes >= 2) engageShed(mesh, 'cost-budget', elapsed);
        } else {
            state.strikes = 0;
        }
    }
    return result;
}

function runValidate(mesh: HalfEdgeMesh): string[] {
    try {
        // '+1': the gate runs after the command's orientation pass
        // (`finishMeshStep`), so a closed solid still inside out here is a
        // defect, not a transient (rule 10).
        return editLane().validateMesh(mesh, '+1');
    } catch (e) {
        // Topology too corrupt to walk. Represent as a violation string:
        // on a post-check this refuses the command; on a baseline it is
        // tolerated by the delta (same message → not "fresh"), so an
        // already-unwalkable mesh does not brick every gesture.
        return [
            `validateMesh itself threw — topology too corrupt to walk: ` +
                `${e instanceof Error ? e.message : String(e)}`,
        ];
    }
}

function gateApplies(target: unknown): target is HalfEdgeMesh {
    if (!_enabled) return false;
    if (!(target instanceof HalfEdgeMesh)) return false;
    if (_scoped.has(target)) return true;

    const state = shedStateOf(target);
    if (state.shed) {
        // Release the latch once the mesh is comfortably smaller than it
        // was when we gave up — a user who deletes most of a large model
        // gets the refusal guarantee back instead of staying unprotected
        // for the rest of the session.
        if (target.vertices.size <= state.shed.atVertexCount * SHED_RELEASE_FRACTION) {
            state.shed = null;
            state.strikes = 0;
        } else {
            return false;
        }
    }

    // Checked by scope, or whole while the scoped validator loads (the
    // step is synchronous, so it cannot arrive between a step's baseline
    // and its check); unchecked only once shed.
    if (target.vertices.size > _maxVertices) {
        return engageShed(target, 'vertex-cap', null) !== 'shed';
    }
    // A mesh with a change journal: by scope from a fixed size, whole
    // below it, never by the clock.
    if (scopable(target)) {
        if (target.vertices.size >= _scopedFrom) enterScoped(target);
        return true;
    }
    // Without a journal (ADR-120's switch off, never a shipped build) the
    // choice is a whole check or none, and the measured budget makes it.
    // A check this session's rate (or, before one, the default) puts far
    // past the budget sheds now, as its first measured check would,
    // without stalling a gesture on it.
    const predicted = (_msPerVertex ?? DEFAULT_MS_PER_VERTEX) * target.vertices.size;
    if (predicted > POSTCONDITION_BUDGET_MS * BUDGET_HARD_OVERAGE) {
        return engageShed(target, 'cost-budget', predicted) !== 'shed';
    }
    return true;
}

/**
 * Establish the mesh's baseline if it has none — called by
 * the command manager BEFORE a command mutates the mesh, so the
 * first checked gesture on a mesh (including one loaded already
 * invalid) is judged against its true pre-gesture state. One
 * `validateMesh` on first contact only; afterwards the accepted
 * post-state of each command carries the baseline forward.
 * @internal
 */
export function ensureMeshPostconditionBaseline(target: unknown): void {
    if (!gateApplies(target)) return;
    const tracker = _scoped.get(target);
    if (tracker) {
        // The scope starts here: writes since the last command (a load, a
        // preview) are not this command's.
        tracker.take();
        if (!_baselines.has(target)) _baselines.set(target, { violations: new Set(), fingerprint: fingerprintOf(target) });
        return;
    }
    const existing = _baselines.get(target);
    if (existing && existing.fingerprint === fingerprintOf(target)) return;
    // Absent, or the mesh was mutated OUTSIDE the command loop since the
    // baseline was anchored (in-place load / scene-graph restore — the
    // entity counts moved): re-anchor on the true pre-gesture state.
    anchorBaseline(target);
}

/**
 * Judge a command's post-state (execute edge). Returns `null` to
 * accept (baseline advanced to the post-state) or a refusal record —
 * in which case the CALLER owns the rollback and the baseline is left
 * untouched. Never throws and never mutates the mesh.
 * @internal
 */
export function checkMeshPostconditionAfterExecute(
    command: Command,
): MeshPostconditionRefusal | null {
    const target = command.validationTarget;
    if (!gateApplies(target)) return null;
    const tracker = _scoped.get(target);
    if (tracker) return checkScoped(command, target, tracker);

    const baseline = _baselines.get(target);
    const post = violationsOf(target);
    if (!baseline) {
        // No baseline (e.g. the mesh shrank back under the size cap
        // mid-session, so `ensure` was skipped while it was large):
        // fresh-vs-pre-existing is undecidable, and the delta
        // requirement's spirit is "never brick" — accept, anchor the
        // baseline here, and let the idle-time watchdog report.
        _baselines.set(target, {
            violations: new Set(post),
            fingerprint: fingerprintOf(target),
        });
        return null;
    }
    const fresh = post.filter(v => !baseline.violations.has(v));

    if (fresh.length > 0) {
        return {
            commandName: command.name ?? 'unknown',
            freshViolations: fresh,
            preExistingViolations: baseline.violations.size,
            vertexCount: target.vertices.size,
        };
    }

    const after = { violations: new Set(post), fingerprint: fingerprintOf(target) };
    _baselines.set(target, after);
    _stepStates.set(command, { target, before: baseline, after });
    return null;
}

/**
 * The accepted states a command moved its mesh between, for the undo and
 * redo edges: undo puts the mesh back in
 * `before`, redo in `after`, so the baseline is restored from them instead
 * of a whole check. Held per command, so a dropped command takes its
 * states with it. Baselines are replaced, never changed, on a mesh checked
 * whole, so the two are shared, not copied.
 */
interface StepStates { target: HalfEdgeMesh; before: Baseline; after: Baseline }
const _stepStates = new WeakMap<Command, StepStates>();

/**
 * A merged history entry (a coalesced or grouped run) moves the mesh
 * between the run's ends: its states are the oldest entry's before and
 * the newest's after. Nothing is carried when either is unknown or the
 * run spans meshes; that entry's undo then checks whole, as before.
 * @internal
 */
export function carryMeshPostconditionStates(run: readonly Command[], merged: Command): void {
    const first = _stepStates.get(run[0]);
    const last = _stepStates.get(run[run.length - 1]);
    if (!first || !last || first.target !== last.target) return;
    _stepStates.set(merged, { target: first.target, before: first.before, after: last.after });
}

/**
 * Re-anchor the baseline to the mesh's current state — called after
 * undo / redo (both restore previously-accepted snapshots; refusing
 * an undo would trap the user, so those edges never refuse) and by
 * any load path that rebuilds the mesh in place.
 * @internal
 */
export function refreshMeshPostconditionBaseline(target: unknown, command?: Command, edge?: 'undo' | 'redo'): void {
    if (!gateApplies(target)) return;
    const tracker = _scoped.get(target);
    if (tracker) {
        // Undo and redo restore accepted states, and are never refused.
        tracker.take();
        return;
    }
    if (command && edge && restoreStepState(target, command, edge)) return;
    anchorBaseline(target);
}

/**
 * The undo or redo edge of a command the gate accepted: the baseline is the
 * state it restores, read back from the command's accepted states, and
 * what the edge wrote is checked by scope where the command keeps its
 * delta and the scoped validator is loaded, so a restore that lands
 * corrupt is still counted in the baseline as a whole check would count
 * it. `false` (check whole) when the command's states are unknown or the
 * mesh's entity counts do not match the state it should be in (a write
 * outside the command loop since).
 */
function restoreStepState(target: HalfEdgeMesh, command: Command, edge: 'undo' | 'redo'): boolean {
    const states = _stepStates.get(command);
    if (!states || states.target !== target) return false;
    const state = edge === 'undo' ? states.before : states.after;
    if (state.fingerprint !== fingerprintOf(target)) return false;
    let violations = state.violations;
    const sv = scopedValidation;
    const delta = sv ? snapshotChangesOf(command) : null;
    if (sv && delta) {
        const { fresh } = sv.checkWrites(target, sv.writtenByDelta(target, delta), violations);
        if (fresh.length > 0) violations = new Set([...violations, ...fresh]);
    }
    _baselines.set(target, { violations, fingerprint: state.fingerprint });
    return true;
}

/**
 * Drop the mesh's baseline, so the next command on it anchors a fresh one
 * before it runs. For a restore that rewrites many meshes in place at once
 * (a scene-graph snapshot undo): re-validating every one of them there
 * would cost a full pass per mesh, and most are never edited again.
 * @internal
 */
export function forgetMeshPostconditionBaseline(target: unknown): void {
    if (target instanceof HalfEdgeMesh) _baselines.delete(target);
}

/**
 * Route a refusal to the injected channel. Separated from the check so
 * the command manager can complete the rollback FIRST and report
 * after the kernel is back in its accepted state.
 * @internal
 */
export function reportMeshPostconditionRefusal(
    refusal: MeshPostconditionRefusal,
): void {
    notifyRefusal(refusal);
}

/**
 * Test hygiene — restore module defaults. Baselines and shed latches
 * are WeakMap-held and per-mesh, so fresh test meshes never need
 * clearing; this resets the flag, both handlers, and the clock.
 * @internal
 */
export function _resetMeshPostconditionGate(): void {
    _enabled = MESH_POSTCONDITION_GATE_DEFAULT;
    _refusalHandler = defaultRefusalHandler;
    _skipHandler = defaultSkipHandler;
    _setMeshPostconditionClock(null);
    _setMeshPostconditionMaxVertices(null);
    _setMeshPostconditionScopedFrom(null);
    _setMeshPostconditionScoped(null);
}
