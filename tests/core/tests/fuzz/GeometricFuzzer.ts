/**
 * ADR-018 Phase 1 — `GeometricFuzzer` harness.
 *
 * The core loop: take a mesh, walk a sequence of `(opName, args)`
 * tuples, validate after each step. Two failure modes:
 *
 *   1. The op's `apply` throws — usually a precondition that the
 *      `canApply` gate didn't catch, or a real kernel crash. Reported
 *      as `kind: 'apply-threw'`.
 *   2. The op succeeds but the validator, every rule on
 *      ({@link fuzzInvariants}), reports a problem the mesh did not have
 *      before. Reported as `kind: 'invariant-violation'`.
 *
 * Both cases stop the run and emit a `FuzzFailure` carrying the
 * pre-step mesh JSON, the op name + args, and the failure detail.
 * Callers (the fast-check property in `fuzz.test.ts`, the corpus
 * replayer in `corpus.test.ts`) consume `FuzzFailure` to throw a
 * descriptive error or pin a reproducer.
 *
 * **Determinism.** `runSequence` performs no I/O and reads no global
 * state. Given the same input mesh + the same op sequence, it
 * produces the same outcome on every machine — that's what makes
 * fast-check shrinking meaningful and committed corpus entries
 * replayable across worktrees.
 */
import { HalfEdgeMesh } from '../../../../packages/kernel/src/core/half-edge/HalfEdgeMesh';
import { validateMesh } from '../../../../packages/kernel/src/core/half-edge/MeshValidator';
import type { FuzzOp } from './FuzzOp';
// a runner outside vitest (the weekly LLM fuzz runs this under tsx)
// has no test setup to load the edit lane, so every replay failed at op 0
// with "still loading" (or "rule 30 is not loaded yet"). The fuzzer is a
// kernel user: it registers the lane itself, as the kernel entry does.
import '../../../../packages/kernel/src/core/half-edge/registerEditLane';

/**
 * The validator with every rule on, the opt-in ones included: what each
 * fuzz step must keep. `validateMesh(mesh)` alone leaves out the rules a
 * caller must ask for (11 rotation closure, 14 Euler–Poincaré on a closed
 * mesh, 20 coplanar fold, 24 planar flatness, 30 complex counts, 34 zero
 * area), so a run that passed it had not checked them.
 * `geometry: false` leaves out the three geometric opt-in rules (20, 24,
 * 34), which the steps after a raw position write are not held to
 * (`FuzzOp.writesPositions`).
 * Rule 36c (flat overlap) stays off: it is opt-in by ruling (2026-11-18).
 * @internal
 */
export function fuzzInvariants(mesh: HalfEdgeMesh, opts: { geometry?: boolean } = {}): string[] {
    const geometry = opts.geometry ?? true;
    let closed = mesh.faces.size > 0;
    for (const h of mesh.halfEdges.values()) if (!h.face) { closed = false; break; }
    return validateMesh(mesh, undefined, {
        expectClosed: closed,
        checkRotationClosure: true,
        checkComplexCounts: true,
        checkRotationRing: true,
        checkRadialRing: true,
        checkLoopMembership: true,
        checkFaceLiveness: true,
        checkPinchedLoops: true,
        checkCoincidentFaces: true,
        checkCoplanarFold: geometry,
        checkPlanarFlatness: geometry,
        checkZeroArea: geometry,
    });
}

/**
 * One step in a fuzz sequence — an op name (looked up against an
 * alphabet at run time) plus its args. Args are JSON-serializable
 * indices + scalars; see {@link FuzzOp} for the contract.
 * @internal
 */
export interface FuzzSequenceItem {
    /** Op name. Must match a `FuzzOp.name` in the alphabet. */
    opName: string;
    /** Op args. Shape determined by the op's `arbArgs`. */
    args: unknown;
}

/**
 * A failed run. The `meshBeforeJSON` snapshot lets the corpus
 * replayer reconstruct the exact mesh state that fed the failing
 * step — combined with `opIndex` it pins the minimal reproducer.
 * @internal
 */
export interface FuzzFailure {
    kind: 'apply-threw' | 'invariant-violation';
    /** Index in the sequence where the failure surfaced. */
    opIndex: number;
    /** Op name that triggered the failure. */
    opName: string;
    /** Op args that triggered the failure (shape depends on op). */
    args: unknown;
    /**
     * Validator errors when `kind === 'invariant-violation'`; a
     * single-element array holding the thrown message when
     * `kind === 'apply-threw'`.
     */
    errors: string[];
    /** Mesh state immediately before the failing op. JSON for replay. */
    meshBeforeJSON: unknown;
    /** The thrown error's stack when `kind === 'apply-threw'` (the hunt buckets by its top kernel frame). */
    stack?: string;
}

/** @internal */
export interface RunResult {
    /** Number of ops actually applied (skipped ops don't count). */
    stepsApplied: number;
    /** Number of ops the harness skipped due to `canApply` returning false. */
    stepsSkipped: number;
    /** Failure detail; null when the sequence ran clean. */
    failure: FuzzFailure | null;
}

/**
 * Walk an op sequence against `mesh`, validating after each applied
 * op. Stops on the first failure. Skips ops whose `canApply` gate
 * doesn't hold (those don't count as failures — fast-check shrinking
 * naturally drives the skip count down).
 *
 * `mesh` is mutated in place. Callers who need to keep the input
 * intact should pass a clone.
 * @internal
 */
export function runSequence(
    mesh: HalfEdgeMesh,
    sequence: FuzzSequenceItem[],
    alphabet: FuzzOp[],
): RunResult {
    const opByName = new Map<string, FuzzOp>();
    for (const op of alphabet) opByName.set(op.name, op);

    let applied = 0;
    let skipped = 0;
    // After a raw position write the geometric rules read a mesh the
    // fuzzer bent by hand (a ruled quad twisted into a bow tie, a `planar`
    // face off flat), and what a later op does to such a face is not that
    // op's defect: from then on the sequence is held to the topological
    // rules alone.
    let geometryBent = false;

    for (let i = 0; i < sequence.length; i++) {
        const item = sequence[i];
        const op = opByName.get(item.opName);
        if (!op) {
            // An op name not in the alphabet is a programmer error,
            // not a fuzz failure — surface it loudly.
            throw new Error(
                `runSequence: unknown op '${item.opName}' at step ${i} ` +
                `(alphabet has ${alphabet.length} ops)`,
            );
        }
        if (!op.canApply(mesh)) {
            skipped++;
            continue;
        }

        // Snapshot before applying, so a failure has the immediate
        // pre-state pinned for replay. Cheap (toJSON walks the maps);
        // skipped ops don't pay this cost.
        const beforeJSON = mesh.toJSON();

        try {
            op.apply(mesh, item.args as never);
        } catch (err) {
            return {
                stepsApplied: applied,
                stepsSkipped: skipped,
                failure: {
                    kind: 'apply-threw',
                    opIndex: i,
                    opName: item.opName,
                    args: item.args,
                    errors: [err instanceof Error ? err.message : String(err)],
                    meshBeforeJSON: beforeJSON,
                    stack: err instanceof Error ? err.stack : undefined,
                },
            };
        }

        applied++;

        geometryBent ||= op.writesPositions === true;
        const errs = fuzzInvariants(mesh, { geometry: !geometryBent });
        if (errs.length > 0) {
            return {
                stepsApplied: applied,
                stepsSkipped: skipped,
                failure: {
                    kind: 'invariant-violation',
                    opIndex: i,
                    opName: item.opName,
                    args: item.args,
                    errors: errs,
                    meshBeforeJSON: beforeJSON,
                },
            };
        }
    }

    return { stepsApplied: applied, stepsSkipped: skipped, failure: null };
}

/**
 * Corpus entry shape — the persistent JSON format under
 * `tests/core/tests/fuzz/corpus/`. Each entry pins one minimized
 * failing seed: the mesh state at the start of the sequence, the
 * sequence itself, and the failure detail that fired post-step.
 *
 * Replay = `new HalfEdgeMesh().fromJSON(meshStartJSON)` →
 * `runSequence(..., sequence, alphabet)` → expect failure to NOT
 * reproduce. When it still reproduces, the underlying bug isn't fixed
 * yet and the corpus replay fails; when it doesn't reproduce, the fix
 * stuck and the regression test stays green.
 * @internal
 */
export interface CorpusEntry {
    /** Free-form description — a one-liner naming the failure class. */
    description: string;
    /** Date the entry was minimized + committed (YYYY-MM-DD). */
    discoveredAt: string;
    /** The mesh state at the start of the sequence. */
    meshStartJSON: unknown;
    /** The minimized failing op sequence. */
    sequence: FuzzSequenceItem[];
    /** Expected failure detail at the time of minimization. */
    expectedFailure: {
        kind: FuzzFailure['kind'];
        opIndex: number;
        opName: string;
        /** A substring (or full match) of one of the error strings. */
        errorMatch: string;
    };
}

/**
 * Build a {@link CorpusEntry} from a {@link RunResult}'s failure +
 * the mesh state at the start of the sequence. Caller picks the
 * `description` and `discoveredAt`. The result is plain JSON-
 * serializable.
 * @internal
 */
export function failureToCorpusEntry(
    description: string,
    discoveredAt: string,
    meshStartJSON: unknown,
    sequence: FuzzSequenceItem[],
    failure: FuzzFailure,
): CorpusEntry {
    return {
        description,
        discoveredAt,
        meshStartJSON,
        sequence,
        expectedFailure: {
            kind: failure.kind,
            opIndex: failure.opIndex,
            opName: failure.opName,
            errorMatch: failure.errors[0] ?? '',
        },
    };
}
