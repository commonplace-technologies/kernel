/**
 * ADR-018 Phase 1 + 2 — entry point for the random kernel fuzzer.
 *
 * Vitest invokes this via `npm test`; `npm run fuzz` runs only this
 * file at a higher seed budget. Each seed builds a fresh
 * `HalfEdgeMesh`, walks an op sequence drawn from one of several
 * alphabets, and asserts `validateMesh` stays clean throughout. Any
 * failure prints the minimized sequence + the pre-step mesh JSON,
 * ready to copy into the corpus directory.
 *
 * Phase 2 adds:
 *   - L3 + L4 alphabet — `addCuboidShell`, `addPolygonPrismShell`,
 *     `addVoidShell`, `makeDevelopableBezierFace`.
 *   - Biased sequence generators — multi-shell, multi-void,
 *     ruled-twist, Lang–Röschel mix (see `generators/biasedSequences`).
 *   - Per-run noise-floor telemetry (`FuzzTelemetry`).
 *   - `npm run fuzz:soak` reads `FUZZ_NUM_RUNS` to crank the seed
 *     budget without changing the PR-gating defaults here.
 *
 * The on-PR seed budget (50 runs) is small enough that the gate is
 * fast (~seconds) and deterministic. The longer soak runs separately
 * (`npm run fuzz:soak`) and doesn't block PRs.
 */
import { describe, it, expect, beforeAll, vi } from 'vitest';
import { loadDevelopedArcEvaluator } from '../../../../packages/kernel/src/core/half-edge/DevelopedArcCore';
import * as fc from 'fast-check';
import { Vector3 } from '../../../../packages/kernel/src/core/math/linear';
import { addPolygonPrismShell } from '../../../../packages/kernel/src/core/half-edge/CuboidBuilder';
import { HalfEdgeMesh } from '../../../../packages/kernel/src/core/half-edge/HalfEdgeMesh';
import { validateMesh } from '../../../../packages/kernel/src/core/half-edge/MeshValidator';
import { runSequence, failureToCorpusEntry, type FuzzSequenceItem } from './GeometricFuzzer';
import type { FuzzOp } from './FuzzOp';
import { KNOWN_KERNEL_BUGS, knownKernelBug } from './knownKernelBugs';
import { arbOpSequence } from './generators/arbOpSequence';
import {
    arbMultiShellSequence,
    arbMultiVoidSequence,
    arbRuledTwistSequence,
    arbLangRoschelMixSequence,
    arbMixNewKindsSequence,
    arbCoincidentShellSequence,
} from './generators/biasedSequences';
import { FuzzTelemetry } from './Telemetry';
import {
    DEFAULT_ALPHABET,
    PHASE_2_ALPHABET,
    MIX_NEW_KINDS_ALPHABET,
    L1_OPS,
    L2_OPS,
    L3_OPS,
    F5_FAMILY_OPS,
    F5_MIX_OPS,
} from './operations';
import { addCuboidShellOp, makeDevelopableBezierFaceOp } from './operations/L3-surfaces';
import { extrudeFaceOp, filletSolidEdgeOp } from './operations/L2-constructors';
import { moveVertexOp, addVertexOp, makeEdgeVertexOp } from './operations/L1-euler';
import { addPrismOnFaceOp, drawFromSharedCornerOp } from './operations/CoincidentShells';

/**
 * Seed budget for the on-PR run. Tuneable via the `FUZZ_NUM_RUNS`
 * environment variable so a developer can crank it up locally before
 * landing a kernel-touching feature without editing this file.
 *
 * The default (50) is intentionally modest. A 5000-seed soak surfaces
 * real kernel bugs — see `corpus/README.md` for the workflow when one
 * appears. The PR-gating cadence has to stay fast and deterministic;
 * the fuzz job is for "did we regress something the corpus already
 * pinned?", not for "is the kernel free of all bugs?".
 */
const PR_NUM_RUNS = process.env.FUZZ_NUM_RUNS
    ? Math.max(1, Number.parseInt(process.env.FUZZ_NUM_RUNS, 10))
    : 50;

// The soak (`FUZZ_NUM_RUNS=2000`, 40× the PR count) runs a property in
// seconds, some past vitest's default 5 s on a loaded runner: a timeout
// there is not a finding.
if (process.env.FUZZ_NUM_RUNS) vi.setConfig({ testTimeout: 600_000 });

/**
 * Fixed seed for the on-PR run. Determinism is non-negotiable for a
 * gating test (per ADR-018). When the soak finds a new failure class,
 * the fix lands as a corpus entry — committed regression tests use
 * the corpus replay, not this seeded property run. The nightly soak
 * sets `FUZZ_SEED` (its run number) so each night draws new sequences.
 */
const PR_SEED = process.env.FUZZ_SEED ? Number.parseInt(process.env.FUZZ_SEED, 10) : 0xC0FFEE;

/**
 * Run `sequence` on an empty mesh and throw, with a corpus entry to
 * commit, on a failure whose class is not pinned in `knownKernelBugs.ts`.
 * A pinned class ends the sequence and the property goes on.
 */
function checkSequence(label: string, sequence: FuzzSequenceItem[], alphabet: FuzzOp[], telemetry?: FuzzTelemetry): void {
    const mesh = new HalfEdgeMesh();
    const startJSON = mesh.toJSON();
    const result = runSequence(mesh, sequence, alphabet);
    if (!result.failure) return;
    telemetry?.observe(result.failure);
    if (knownKernelBug(result.failure, mesh)) return;
    const entry = failureToCorpusEntry(
        `${label} fuzz failure (auto-generated)`,
        new Date().toISOString().slice(0, 10),
        startJSON,
        sequence,
        result.failure,
    );
    throw new Error(
        `${label} fuzz failure at step ${result.failure.opIndex} ` +
        `(${result.failure.opName}, kind=${result.failure.kind}):\n` +
        result.failure.errors.map((e) => `  - ${e}`).join('\n') +
        `\n\nMinimized corpus entry (commit to tests/core/tests/fuzz/corpus/):\n` +
        JSON.stringify(entry, null, 2),
    );
}

describe('ADR-018 fuzzer — L1 (Euler) alphabet', () => {
    it(`composes random L1 sequences without breaking validateMesh (numRuns=${PR_NUM_RUNS})`, () => {
        fc.assert(
            fc.property(arbOpSequence(L1_OPS, { maxLength: 30 }), (sequence) => {
                checkSequence('L1', sequence, L1_OPS);
            }),
            { numRuns: PR_NUM_RUNS, seed: PR_SEED },
        );
    });
});

describe('ADR-018 fuzzer — L1 + L2 alphabet', () => {
    it(`composes random L1+L2 sequences without breaking validateMesh (numRuns=${PR_NUM_RUNS})`, () => {
        fc.assert(
            fc.property(arbOpSequence(DEFAULT_ALPHABET, { maxLength: 30 }), (sequence) => {
                checkSequence('L1+L2', sequence, DEFAULT_ALPHABET);
            }),
            { numRuns: PR_NUM_RUNS, seed: PR_SEED },
        );
    });
});

// ───────────────────────────────────────────────────────────────────
// ADR-018 Phase 2 — L3 + L4 alphabet, biased generators, telemetry
// ───────────────────────────────────────────────────────────────────

// PHASE-2 RANDOM ALPHABET — un-gated 2026-10-04 (ADR-108 K9 row 4)
//
// This property sat behind `SKIP_PENDING_COINCIDENT_FIX` (run only with
// `FUZZ_FORCE_RUN=1`) because of the coincident-shell refusal and the adjacent multi-shell
// failures it surfaced (both fixed; a cross-face
// contamination on corner-to-corner bridges and fillet on closed shells,
// both answered since by typed ADR-034 refusals). Measured 2026-10-04:
//
//   - The coincident-shell refusal is retired: a shell placed exactly on another is authored as a
//     second closed shell (`CuboidBuilder.coincidentShell.test.ts`, and the
//     "biased: coincident shells" property below).
//   - What still failed the forced run was not a kernel defect: `splitEdge`
//     on a Bézier edge needs the lazy evaluator chunk (now loaded in
//     `beforeAll`), and the L1 `makeFaceEdge` op reported a typed refusal
//     (a line from one corner of a closed shell to another through it,
//     ADR-108 K9 row 1, waiting on ADR-109) as `apply-threw`. A typed
//     refusal leaves the mesh untouched; the op now treats it as an answer.
//
// With both, the PR budget (50 runs, fixed seed) is clean, so the property
// runs on every PR like the others. `FUZZ_NUM_RUNS` raises the budget for
// a soak; `npm run fuzz:soak` (2000 runs) is clean since 2026-11-13, when
// an edge added at a corner a move or a split had folded stopped
// cross-linking the face loops there (corpus `2026-11-13-soak-*`) and each
// HalfEdgeMesh stopped being held alive by a promise reaction from its
// constructor (the soak had run out of an 8 GB heap).
const describePhase2 = describe;

describePhase2('ADR-018 fuzzer — L1+L2+L3+L4 alphabet (Phase 2)', () => {
    // The Bézier evaluators split by `splitEdge` live in the lazy chunk.
    beforeAll(async () => { await loadDevelopedArcEvaluator(); }, 60000);
    it(`composes random Phase-2 sequences without breaking validateMesh (numRuns=${PR_NUM_RUNS})`, () => {
        const telemetry = new FuzzTelemetry();
        fc.assert(
            fc.property(arbOpSequence(PHASE_2_ALPHABET, { maxLength: 25 }), (sequence) => {
                telemetry.recordSeed();
                checkSequence('Phase-2', sequence, PHASE_2_ALPHABET, telemetry);
            }),
            { numRuns: PR_NUM_RUNS, seed: PR_SEED },
        );
        // Telemetry is informational on PR runs (no assertion); on
        // soak runs, the higher seed count makes the saturation
        // signal meaningful.
        if (process.env.FUZZ_PRINT_TELEMETRY) {
            console.log(telemetry.report());
        }
    });
});

describe('ADR-018 fuzzer — biased: multi-shell skeleton', () => {
    it(`stresses multi-cuboid topology`, () => {
        // ADR-108 K9 row 3 — the solid-edge fillet runs on the shells too.
        const followUps = [extrudeFaceOp, moveVertexOp, addVertexOp, makeEdgeVertexOp, filletSolidEdgeOp];
        fc.assert(
            fc.property(arbMultiShellSequence(followUps), (sequence) => {
                checkSequence('multi-shell biased', sequence, [...L1_OPS, ...L2_OPS, ...L3_OPS]);
            }),
            { numRuns: PR_NUM_RUNS, seed: PR_SEED },
        );
    });
});

describe('ADR-018 fuzzer — biased: coincident shells (ADR-108 K9 row 4)', () => {
    it('prisms placed exactly on faces of other shells, then lines from the shared corners', () => {
        // `extrudeFace` stays out: its fuzz op extrudes by as little as
        // 1e-12, and a line drawn on a sliver that thin is a different
        // question from the one this property asks.
        const followUps = [drawFromSharedCornerOp, addPrismOnFaceOp];
        const alphabet = [addCuboidShellOp, addPrismOnFaceOp, drawFromSharedCornerOp];
        fc.assert(
            fc.property(arbCoincidentShellSequence(addPrismOnFaceOp, followUps), (sequence) => {
                checkSequence('coincident-shell biased', sequence, alphabet);
            }),
            { numRuns: PR_NUM_RUNS, seed: PR_SEED },
        );
    }, 120000);
});

describe('ADR-018 fuzzer — biased: multi-void skeleton (ADR-007)', () => {
    it(`stresses signed-manifold composition surface area`, () => {
        // L1 + extrudeFace + moveVertex as follow-ups; addCuboid /
        // addVoid would dilute the multi-void bias of the skeleton.
        const followUps = [extrudeFaceOp, moveVertexOp, addVertexOp];
        fc.assert(
            fc.property(arbMultiVoidSequence(followUps), (sequence) => {
                checkSequence('multi-void biased', sequence, PHASE_2_ALPHABET);
            }),
            { numRuns: PR_NUM_RUNS, seed: PR_SEED },
        );
    });
});

describe('ADR-018 fuzzer — biased: ruled-twist skeleton (ADR-002)', () => {
    it(`stresses ruled-quad descriptors under post-author twist`, () => {
        const followUps = [moveVertexOp, extrudeFaceOp];
        fc.assert(
            fc.property(arbRuledTwistSequence(followUps), (sequence) => {
                checkSequence('ruled-twist biased', sequence, [...L1_OPS, ...L2_OPS, addCuboidShellOp]);
            }),
            { numRuns: PR_NUM_RUNS, seed: PR_SEED },
        );
    });
});

describe('ADR-018 fuzzer — biased: Lang–Röschel mix (ADR-009)', () => {
    it(`stresses developable-Bezier authoring against random background topology`, () => {
        const surround = [addVertexOp, makeEdgeVertexOp];
        fc.assert(
            fc.property(
                arbLangRoschelMixSequence(surround, makeDevelopableBezierFaceOp),
                (sequence) => {
                    checkSequence('Lang-Roschel biased', sequence, [...L1_OPS, makeDevelopableBezierFaceOp]);
                },
            ),
            { numRuns: PR_NUM_RUNS, seed: PR_SEED },
        );
    });
});

describe.runIf(KNOWN_KERNEL_BUGS.length > 0)('ADR-018 fuzzer — known kernel bugs (each fails until its fix lands)', () => {
    beforeAll(async () => { await loadDevelopedArcEvaluator(); }, 60000);
    for (const bug of KNOWN_KERNEL_BUGS) {
        it.fails(`${bug.opName ?? 'any op'}: ${bug.note}`, () => {
            const alphabet = bug.alphabet === 'coincident-shells' ? [addCuboidShellOp, addPrismOnFaceOp, drawFromSharedCornerOp] : PHASE_2_ALPHABET;
            const mesh = new HalfEdgeMesh();
            const result = runSequence(mesh, bug.sequence, alphabet as FuzzOp[]);
            // Fails while the bug is alive: the pinned sequence still shows its class.
            expect(result.failure && knownKernelBug(result.failure, mesh)).toBeFalsy();
        });
    }
});

describe('ADR-018 fuzzer telemetry — saturation surfacing', () => {
    it('FuzzTelemetry tracks unique signatures across observed failures', () => {
        const t = new FuzzTelemetry();
        // Synthetic: simulate 3 different failures, the last seen twice.
        t.recordSeed();
        t.observe({
            kind: 'invariant-violation',
            opIndex: 1,
            opName: 'extrudeFace',
            args: {},
            errors: ['validateMesh: face 12345 outer-loop closure broken'],
            meshBeforeJSON: {},
        });
        t.recordSeed();
        t.observe({
            kind: 'apply-threw',
            opIndex: 0,
            opName: 'splitEdge',
            args: {},
            errors: ['kernel: index out of range (4)'],
            meshBeforeJSON: {},
        });
        t.recordSeed();
        t.observe({
            kind: 'invariant-violation',
            opIndex: 1,
            opName: 'extrudeFace',
            args: {},
            errors: ['validateMesh: face 67890 outer-loop closure broken'],
            meshBeforeJSON: {},
        });

        const json = t.toJSON();
        // Two unique signatures: the validator-error one (numbers
        // normalized, both face IDs collapse to <n>) and the
        // splitEdge index-out-of-range one.
        expect(json.uniqueSignatures).toBe(2);
        expect(json.failingSeeds).toBe(3);
        expect(json.totalSeeds).toBe(3);
        expect(json.signatures.find((s) => s.signature.includes('extrudeFace'))?.count).toBe(2);
    });

    it('FuzzTelemetry.hasSaturated returns false until the seed floor is reached', () => {
        const t = new FuzzTelemetry();
        for (let i = 0; i < 50; i++) t.recordSeed();
        // 50 < 200 minSeeds default → never saturated.
        expect(t.hasSaturated()).toBe(false);
    });
});

// Smoke check: the harness itself round-trips a trivial sequence.
// Pinned so a regression in `runSequence` (e.g. signature drift)
// can't hide behind the larger fc.property runs.
describe('ADR-018 fuzzer harness — smoke', () => {
    it('runSequence applies an empty sequence cleanly', () => {
        const mesh = new HalfEdgeMesh();
        const result = runSequence(mesh, [], DEFAULT_ALPHABET);
        expect(result.failure).toBeNull();
        expect(result.stepsApplied).toBe(0);
        expect(result.stepsSkipped).toBe(0);
    });

    it('runSequence applies a single addVertex cleanly', () => {
        const mesh = new HalfEdgeMesh();
        const result = runSequence(
            mesh,
            [{ opName: 'addVertex', args: [1, 2, 3] }],
            DEFAULT_ALPHABET,
        );
        expect(result.failure).toBeNull();
        expect(result.stepsApplied).toBe(1);
        expect(mesh.vertices.size).toBe(1);
    });

    it('runSequence skips an op whose canApply returns false', () => {
        const mesh = new HalfEdgeMesh();
        // splitEdge needs at least one half-edge — none exist in an
        // empty mesh, so the op skips rather than fails.
        const result = runSequence(
            mesh,
            [{ opName: 'splitEdge', args: { edgeIdx: 0, pos: [0, 0, 0] } }],
            DEFAULT_ALPHABET,
        );
        expect(result.failure).toBeNull();
        expect(result.stepsApplied).toBe(0);
        expect(result.stepsSkipped).toBe(1);
    });

    // An op of the test's own whose `apply` throws, and one that breaks
    // the mesh, so the harness's two failure kinds are checked against an
    // op that certainly fails (no op of the alphabet does on purpose).
    const throwingOp: FuzzOp<{ n: number }> = {
        name: 'throwsOnPurpose',
        layer: 1,
        weight: 1,
        canApply: (mesh) => mesh.vertices.size > 0,
        arbArgs: fc.record({ n: fc.nat() }),
        apply: (_mesh, { n }) => { throw new RangeError(`kernel: index ${n} out of range`); },
    };
    const corruptingOp: FuzzOp<null> = {
        name: 'corruptsOnPurpose',
        layer: 1,
        weight: 1,
        canApply: (mesh) => mesh.halfEdges.size > 0,
        arbArgs: fc.constant(null),
        apply: (mesh) => { mesh.halfEdges.values().next().value!.twin = null as never; },
    };
    const harnessAlphabet = [...DEFAULT_ALPHABET, throwingOp as FuzzOp, corruptingOp as FuzzOp];

    it('runSequence reports apply-throws as a failure with the args and the mesh before it pinned', () => {
        const mesh = new HalfEdgeMesh();
        const sequence: FuzzSequenceItem[] = [
            { opName: 'addVertex', args: [1, 2, 3] },
            { opName: 'addVertex', args: [4, 5, 6] },
            { opName: 'throwsOnPurpose', args: { n: 7 } },
            { opName: 'addVertex', args: [7, 8, 9] },
        ];
        const result = runSequence(mesh, sequence, harnessAlphabet);
        expect(result.stepsApplied).toBe(2);
        expect(result.failure).not.toBeNull();
        const failure = result.failure!;
        expect(failure.kind).toBe('apply-threw');
        expect(failure.opIndex).toBe(2);
        expect(failure.opName).toBe('throwsOnPurpose');
        expect(failure.args).toEqual({ n: 7 });
        expect(failure.errors).toEqual(['kernel: index 7 out of range']);
        // The run stopped at the throw: the step after it never ran.
        expect(mesh.vertices.size).toBe(2);
        // The pinned mesh is the one the op saw, and it replays.
        const replay = new HalfEdgeMesh();
        replay.fromJSON(failure.meshBeforeJSON as ReturnType<HalfEdgeMesh['toJSON']>);
        expect([...replay.vertices.values()].map((v) => v.position.toArray())).toEqual([[1, 2, 3], [4, 5, 6]]);
        const again = runSequence(replay, [sequence[2]], harnessAlphabet);
        expect(again.failure?.kind).toBe('apply-threw');
        // And the corpus entry built from it names the step and the message.
        const entry = failureToCorpusEntry('throws on purpose', '2026-11-24', new HalfEdgeMesh().toJSON(), sequence, failure);
        expect(entry.expectedFailure).toEqual({ kind: 'apply-threw', opIndex: 2, opName: 'throwsOnPurpose', errorMatch: 'kernel: index 7 out of range' });
    });

    it('runSequence reports a broken mesh as an invariant violation after the op that broke it', () => {
        const mesh = new HalfEdgeMesh();
        const result = runSequence(mesh, [
            { opName: 'addVertex', args: [0, 0, 0] },
            { opName: 'makeEdgeVertex', args: { baseIdx: 0, pos: [1, 0, 0] } },
            { opName: 'corruptsOnPurpose', args: null },
        ], harnessAlphabet);
        expect(result.failure?.kind).toBe('invariant-violation');
        expect(result.failure?.opIndex).toBe(2);
        expect(result.failure?.errors.some((e) => /twin is null/.test(e))).toBe(true);
    });

    it('runSequence checks the opt-in rules: a face a constructor collapsed to zero area is a failure', () => {
        // Rule 34 (zero-area faces) is on in a bare `validateMesh(mesh)` too
        // (since 2026-11-25); the harness asks for it (`fuzzInvariants`). The op is a constructor
        // (it does not declare `writesPositions`) that squashes a box's top
        // face onto one of its edges, so the face stays flat but encloses nothing.
        const collapsesOnPurpose: FuzzOp<null> = {
            name: 'collapsesOnPurpose',
            layer: 3,
            weight: 1,
            canApply: () => true,
            arbArgs: fc.constant(null),
            apply: (mesh) => {
                const square = [[0, 0], [1, 0], [1, 1], [0, 1]].map(([x, y]) => new Vector3(x, y, 0));
                addPolygonPrismShell(mesh, square, 1);
                const top = [...mesh.faces.values()].find((f) => mesh.getFaceVertices(f, 'outer').every((v) => v.position.z === 1))!;
                for (const v of mesh.getFaceVertices(top, 'outer')) if (v.position.y === 1) v.position.y = 0;
            },
        };
        const mesh = new HalfEdgeMesh();
        const result = runSequence(mesh, [{ opName: 'collapsesOnPurpose', args: null }], [collapsesOnPurpose as FuzzOp]);
        expect(result.failure?.kind).toBe('invariant-violation');
        expect(result.failure?.errors.some((e) => /zero-area face/.test(e))).toBe(true);
        expect(validateMesh(mesh).some((e) => /zero-area face/.test(e))).toBe(true);
    });

    it('runSequence rejects unknown op names with a clear error', () => {
        const mesh = new HalfEdgeMesh();
        expect(() =>
            runSequence(
                mesh,
                [{ opName: 'definitelyNotAnOp', args: null }],
                DEFAULT_ALPHABET,
            ),
        ).toThrowError(/unknown op 'definitelyNotAnOp'/);
    });
});

// ───────────────────────────────────────────────────────────────────
// ADR-018 F5 family — new face / edge kinds smoke run (2026-05-11)
// ───────────────────────────────────────────────────────────────────

/**
 * F5 family smoke run — 50 sequences × up to 20 ops each, biased
 * toward the eight new-kind generators in `L3-surfaces` (`F5_FAMILY_OPS`)
 * and the three mix scenarios in `L4-composition` (`F5_MIX_OPS`).
 *
 * Three assertions:
 *
 *   1. No kernel exceptions (`apply-threw` failures from `runSequence`).
 *   2. Every produced mesh passes `validateMesh` after every step
 *      (`invariant-violation` failures from `runSequence`).
 *   3. Telemetry shows each new-kind generator was hit at least once
 *      during the run (proves the bias actually fires every variant
 *      within the seed budget — if any never fires, the bias is mis-
 *      shapen and the test fails with a clear "generator never hit"
 *      message).
 *
 * Note on assertion #3: the "hit" check counts ops where `canApply`
 * returned true AND `apply` was called by the harness; ops whose pre-
 * conditions never held (e.g. their `canApply` returned false for every
 * mesh state in the run) wouldn't count. All F5 generators today have
 * `canApply: () => true`, so every seed has the chance to fire each
 * one.
 */
const F5_SMOKE_RUNS = 50;
const F5_SMOKE_MAX_LENGTH = 20;
const F5_SMOKE_SEED = 0xF5_F5;

describe('ADR-018 F5 family — new face/edge kinds smoke run', () => {
    it(
        `executes ${F5_SMOKE_RUNS} sequences of up to ${F5_SMOKE_MAX_LENGTH} ops each, ` +
        `proves bias hits every new-kind generator, validates after each step`,
        () => {
            const telemetry = new FuzzTelemetry();
            // Per-op hit counter: how many seeds executed at least
            // one op of each new-kind name. Populated by the
            // assertion harness below.
            const opHitCount = new Map<string, number>();
            const trackedOpNames = new Set<string>([
                ...F5_FAMILY_OPS.map((op) => op.name),
                ...F5_MIX_OPS.map((op) => op.name),
            ]);
            for (const name of trackedOpNames) opHitCount.set(name, 0);

            // Prefix alphabet — supplies vertex stock so the new-kind
            // generators have non-empty mesh state. Selecting just L1
            // vertex authoring ops + the cuboid shell builder keeps
            // the surface area focused on the new-kind interaction.
            const prefixAlphabet = [addVertexOp, makeEdgeVertexOp, addCuboidShellOp];
            const newKindAlphabet = [...F5_FAMILY_OPS, ...F5_MIX_OPS];

            // Single fast-check property run — the assertions live in
            // the callback so the test reports the failure shape in the
            // standard Vitest way.
            let exceptionCount = 0;
            let invariantFailureCount = 0;

            fc.assert(
                fc.property(
                    arbMixNewKindsSequence(prefixAlphabet, newKindAlphabet),
                    (sequence) => {
                        telemetry.recordSeed();
                        const mesh = new HalfEdgeMesh();
                        const startJSON = mesh.toJSON();
                        const result = runSequence(
                            mesh,
                            sequence,
                            MIX_NEW_KINDS_ALPHABET,
                        );

                        // Count hits for any op that actually executed
                        // (i.e., showed up in the sequence AND was not
                        // skipped). We approximate by counting the ops
                        // up to the failing index (or the full sequence
                        // when there's no failure) and assuming the
                        // canApply gate accepted them — that's true
                        // for every F5 op today, which all have
                        // `canApply: () => true`. The smoke check still
                        // holds if a future F5 op gains a precondition.
                        const upToIdx = result.failure ? result.failure.opIndex : sequence.length;
                        for (let i = 0; i < upToIdx; i++) {
                            const item = sequence[i];
                            if (trackedOpNames.has(item.opName)) {
                                opHitCount.set(item.opName, (opHitCount.get(item.opName) ?? 0) + 1);
                            }
                        }

                        if (result.failure) {
                            telemetry.observe(result.failure);
                            if (result.failure.kind === 'apply-threw') {
                                exceptionCount++;
                            } else {
                                invariantFailureCount++;
                            }
                            // Emit the same minimized-entry message
                            // shape as the other fuzz tests so a real
                            // failure dumps a corpus-ready blob.
                            const entry = failureToCorpusEntry(
                                'F5 family smoke-run failure (auto-generated)',
                                new Date().toISOString().slice(0, 10),
                                startJSON,
                                sequence,
                                result.failure,
                            );
                            throw new Error(
                                `F5 smoke-run fuzz failure at step ${result.failure.opIndex} ` +
                                `(${result.failure.opName}, kind=${result.failure.kind}):\n` +
                                result.failure.errors.map((e) => `  - ${e}`).join('\n') +
                                `\n\nMinimized corpus entry (commit to tests/core/tests/fuzz/corpus/):\n` +
                                JSON.stringify(entry, null, 2),
                            );
                        }

                        // Final defensive sanity check: even if
                        // `runSequence` reported success, ensure the
                        // mesh validates standalone. Belt-and-braces
                        // against an oracle bug that would let an
                        // invalid mesh slip past the harness's
                        // per-step check.
                        const finalErrs = validateMesh(mesh);
                        if (finalErrs.length > 0) {
                            throw new Error(
                                `F5 smoke-run final validateMesh failed:\n` +
                                finalErrs.map((e) => `  - ${e}`).join('\n'),
                            );
                        }
                    },
                ),
                { numRuns: F5_SMOKE_RUNS, seed: F5_SMOKE_SEED },
            );

            // Bias-verification: every F5 generator must have been hit
            // by at least one seed. If one isn't, either the bias is
            // mis-shapen (a config bug) or the alphabet doesn't include
            // it (a wiring bug). Both are worth surfacing loudly.
            const neverHit: string[] = [];
            for (const [name, count] of opHitCount.entries()) {
                if (count === 0) neverHit.push(name);
            }
            if (neverHit.length > 0) {
                throw new Error(
                    `F5 smoke-run bias verification failed — these new-kind ops ` +
                    `never executed across ${F5_SMOKE_RUNS} seeds:\n` +
                    neverHit.map((n) => `  - ${n}`).join('\n') +
                    `\n\nThis is a wiring bug: the MIX_NEW_KINDS_BIAS is not ` +
                    `producing the expected distribution. Check the bias ` +
                    `weights in arbMixNewKindsSequence.`,
                );
            }

            // Smoke-output report (info only; CI scrapes the test
            // duration and pass/fail).
            const report = {
                seeds: F5_SMOKE_RUNS,
                maxStepsPerSeed: F5_SMOKE_MAX_LENGTH,
                exceptionCount,
                invariantFailureCount,
                opHits: Object.fromEntries(opHitCount.entries()),
            };
            // Print only when explicitly requested (avoids noise in
            // the normal `npm test` output).
            if (process.env.FUZZ_PRINT_TELEMETRY) {
                console.log('F5 smoke-run report:', JSON.stringify(report, null, 2));
                console.log(telemetry.report());
            }

            // Sanity check on the totals — every tracked op must have
            // hit at least once (covered by `neverHit` above), and
            // exceptions / invariant violations must both be zero on
            // a passing run.
            expect(exceptionCount).toBe(0);
            expect(invariantFailureCount).toBe(0);
            // Defensive: opHitCount totals should equal the number of
            // tracked new-kind generators (8 + 3 = 11).
            expect(opHitCount.size).toBe(11);
        },
    );

    it('MIX_NEW_KINDS_ALPHABET includes every F5 generator + mix scenario', () => {
        // Wiring smoke check — protects against a future refactor
        // dropping a generator from the alphabet without anyone
        // noticing. F5_FAMILY_OPS has 8 entries (the eight new-kind
        // generators) and F5_MIX_OPS has 3 entries (the three mix
        // scenarios). The total tracked surface area is 11 ops.
        expect(F5_FAMILY_OPS.length).toBe(8);
        expect(F5_MIX_OPS.length).toBe(3);
        const names = new Set(MIX_NEW_KINDS_ALPHABET.map((op) => op.name));
        for (const op of F5_FAMILY_OPS) {
            expect(names.has(op.name)).toBe(true);
        }
        for (const op of F5_MIX_OPS) {
            expect(names.has(op.name)).toBe(true);
        }
    });
});
