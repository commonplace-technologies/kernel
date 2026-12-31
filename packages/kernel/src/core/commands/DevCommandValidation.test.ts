/**
 * Dev-build per-command mesh validation (write-time
 * invariant catching).
 *
 * Pins the four contract corners:
 *   (a) flag ON + a command that corrupts the mesh inside its callback
 *       → a validation report fires synchronously, attributed to that
 *       exact command and action;
 *   (b) flag OFF (the suite's DEFAULT — MODE='test' / CPT_KERNEL_SELF_CHECK
 *       gate it) → zero `validateMesh` calls, so the ~4,700-test suite
 *       pays nothing for the dev-build hook;
 *   (c) the perf escape hatch — meshes above
 *       `DEV_VALIDATION_MAX_VERTICES` are skipped (strictly `>`);
 *   (d) reporting is loud (console.error default), non-destructive
 *       (no rollback), suppressed on identical repeats, and re-armed
 *       when the mesh validates clean again.
 */
import { describe, it, expect, vi, afterAll, afterEach, beforeAll } from 'vitest';
import { Vector3 } from '../math/linear';
import type { Command } from './Command';
import { SnapshotCommand } from './MeshCommands';
import { MeshHistory } from './MeshHistory';
import { HalfEdgeMesh } from '../half-edge/HalfEdgeMesh';
import type { HalfEdge } from '../half-edge/HalfEdgeMesh';
import { addCuboidShell } from '../half-edge/CuboidBuilder';
import { validateMesh } from '../half-edge/MeshValidator';
import {
    DEV_COMMAND_VALIDATION_DEFAULT,
    DEV_VALIDATION_MAX_VERTICES,
    isDevCommandValidationEnabled,
    setDevCommandValidation,
    setDevCommandValidationFailureHandler,
    validateMeshAfterCommand,
    _resetDevCommandValidation,
    type CommandValidationFailure,
} from './DevCommandValidation';
import { _resetMeshPostconditionGate, setMeshPostconditionGate } from './MeshPostconditionGate';

// Wrap the real validateMesh in a spy so tests can assert it is (not)
// called without changing its behavior. The DevCommandValidation
// module receives the same wrapped binding via the module graph.
vi.mock('../half-edge/MeshValidator', async (importOriginal) => {
    const actual = await importOriginal<typeof import('../half-edge/MeshValidator')>();
    return { ...actual, validateMesh: vi.fn(actual.validateMesh) };
});
const validateMeshSpy = vi.mocked(validateMesh);

// The postcondition gate validates too, and refuses the corrupting
// commands before this hook could report them; the file counts this hook's
// calls alone, so the gate is off here whatever the suite's settings.
beforeAll(() => { setMeshPostconditionGate(false); });
afterAll(() => { _resetMeshPostconditionGate(); });

afterEach(() => {
    _resetDevCommandValidation();
    vi.clearAllMocks();
});

// ── Fixtures ────────────────────────────────────────────────────────────────

function cubeMesh(): HalfEdgeMesh {
    const mesh = new HalfEdgeMesh();
    addCuboidShell(mesh, { min: new Vector3(0, 0, 0), max: new Vector3(1, 1, 1) });
    return mesh;
}

function someHalfEdges(mesh: HalfEdgeMesh, count: number): HalfEdge[] {
    return [...mesh.halfEdges.values()].slice(0, count);
}

function collectFailures(): CommandValidationFailure[] {
    const failures: CommandValidationFailure[] = [];
    setDevCommandValidationFailureHandler(f => failures.push(f));
    return failures;
}

// ── Gating ──────────────────────────────────────────────────────────────────

describe('DevCommandValidation — gating (the DEV/TEST resolution)', () => {
    it('defaults OFF under vitest: the test context vetoes DEV', () => {
        // Vitest reports DEV=true with MODE='test' (+ CPT_KERNEL_SELF_CHECK;
        // this runner does NOT set import.meta.env.TEST). Gating on DEV
        // alone would run validateMesh after every command in every test.
        // This pin is the deliberate resolution: tests opt IN via
        // setDevCommandValidation.
        expect(DEV_COMMAND_VALIDATION_DEFAULT).toBe(false);
        expect(isDevCommandValidationEnabled()).toBe(DEV_COMMAND_VALIDATION_DEFAULT);
    });

    it('(b) flag disabled (the vitest default): zero validateMesh calls across execute/undo/redo', () => {
        const failures = collectFailures();
        const mesh = cubeMesh();
        const [he] = someHalfEdges(mesh, 1);
        const cm = new MeshHistory();
        const cmd = new SnapshotCommand(mesh, () => { he.twin = null; }, 'Corrupt Twin');

        validateMeshSpy.mockClear();
        cm.execute(cmd);
        cm.undo();
        cm.redo();

        expect(validateMeshSpy).not.toHaveBeenCalled();
        expect(failures).toHaveLength(0);
    });

    it('setDevCommandValidation flips the live flag both ways', () => {
        setDevCommandValidation(true);
        expect(isDevCommandValidationEnabled()).toBe(true);
        setDevCommandValidation(false);
        expect(isDevCommandValidationEnabled()).toBe(false);
    });
});

// ── Write-time detection ────────────────────────────────────────────────────

describe('DevCommandValidation — write-time detection (flag enabled)', () => {
    it('(a) a SnapshotCommand that breaks a twin pointer surfaces a report at execute', () => {
        setDevCommandValidation(true);
        const failures = collectFailures();
        const mesh = cubeMesh();
        const [he] = someHalfEdges(mesh, 1);
        const cm = new MeshHistory();

        cm.execute(new SnapshotCommand(mesh, () => { he.twin = null; }, 'Corrupt Twin'));

        expect(failures).toHaveLength(1);
        expect(failures[0].commandName).toBe('Corrupt Twin');
        expect(failures[0].action).toBe('execute');
        expect(failures[0].errors.length).toBeGreaterThan(0);
        expect(failures[0].errors.some(e => /twin/i.test(e))).toBe(true);
        expect(failures[0].vertexCount).toBe(8);

        // Report, don't rollback: the mesh keeps the (corrupt) state and
        // the command committed normally — undo remains the recovery path.
        expect(he.twin).toBeNull();
        expect(cm.canUndo()).toBe(true);
    });

    it('rule 11 (vertex rotation closure) is active at this layer', () => {
        // 2026-07-25 review: this dev-only, report-don't-throw,
        // size-capped layer is the one production-adjacent caller that
        // opts in to `checkRotationClosure` — pin the option so a
        // refactor can't silently drop rule 11 back to dormant.
        setDevCommandValidation(true);
        const failures = collectFailures();
        const mesh = cubeMesh();
        const cm = new MeshHistory();

        validateMeshSpy.mockClear();
        cm.execute(new SnapshotCommand(mesh, () => {}, 'Healthy No-op'));

        expect(validateMeshSpy).toHaveBeenCalledWith(
            mesh,
            undefined,
            { checkRotationClosure: true },
        );
        // A healthy cuboid passes rule 11 — no false positives.
        expect(failures).toHaveLength(0);
    });

    it('undo back to a valid state re-arms reporting; redo of the corruption reports again', () => {
        setDevCommandValidation(true);
        const failures = collectFailures();
        const mesh = cubeMesh();
        const [he] = someHalfEdges(mesh, 1);
        const cm = new MeshHistory();

        cm.execute(new SnapshotCommand(mesh, () => { he.twin = null; }, 'Corrupt Twin'));
        expect(failures).toHaveLength(1);

        // Undo restores the pre-corruption snapshot → mesh validates clean
        // → no report, and the repeat-suppression signature resets.
        cm.undo();
        expect(failures).toHaveLength(1);

        // Redo restores the serialized corrupt afterState (fromJSON maps the
        // missing twin id back to null) → a fresh report, pinned to 'redo'.
        cm.redo();
        expect(failures).toHaveLength(2);
        expect(failures[1].action).toBe('redo');
    });

    it('the undo edge is checked too: a corrupting undo is pinned to the undo gesture', () => {
        setDevCommandValidation(true);
        const failures = collectFailures();
        const mesh = cubeMesh();
        const [he] = someHalfEdges(mesh, 1);
        const cm = new MeshHistory();
        const cmd: Command = {
            name: 'Evil Undo',
            validationTarget: mesh,
            execute() { /* valid */ },
            undo() { he.twin = null; },
        };

        cm.execute(cmd);
        expect(failures).toHaveLength(0);

        cm.undo();
        expect(failures).toHaveLength(1);
        expect(failures[0].commandName).toBe('Evil Undo');
        expect(failures[0].action).toBe('undo');
    });

    it('identical follow-up errors are suppressed; a CHANGED error set reports again', () => {
        setDevCommandValidation(true);
        const failures = collectFailures();
        const mesh = cubeMesh();
        const [heA, , heC] = someHalfEdges(mesh, 3);
        const cm = new MeshHistory();

        cm.execute(new SnapshotCommand(mesh, () => { heA.twin = null; }, 'Corrupt A'));
        expect(failures).toHaveLength(1);

        // A benign no-op command on the still-corrupt mesh: same error
        // signature → suppressed (otherwise every later command would be
        // mis-blamed for corruption it didn't introduce).
        cm.execute(new SnapshotCommand(mesh, () => { /* no-op */ }, 'No-op'));
        expect(failures).toHaveLength(1);

        // A second, different corruption changes the signature → new report,
        // correctly attributed to the command that added it.
        cm.execute(new SnapshotCommand(mesh, () => { heC.twin = null; }, 'Corrupt C'));
        expect(failures).toHaveLength(2);
        expect(failures[1].commandName).toBe('Corrupt C');
    });

    it('a healthy command chain never reports, and validates once per action', () => {
        setDevCommandValidation(true);
        const failures = collectFailures();
        const mesh = cubeMesh();
        const cm = new MeshHistory();
        const cmd = new SnapshotCommand(mesh, () => {
            mesh.addVertex(new Vector3(5, 5, 5));
        }, 'Add Vertex');

        validateMeshSpy.mockClear();
        cm.execute(cmd);
        cm.undo();
        cm.redo();

        expect(failures).toHaveLength(0);
        // Exactly one validation per command-loop edge — per-gesture cost.
        expect(validateMeshSpy).toHaveBeenCalledTimes(3);
    });
});

// ── Perf escape hatch ───────────────────────────────────────────────────────

describe('DevCommandValidation — size threshold', () => {
    function paddedCorruptCommand(totalVertices: number): { cmd: Command; mesh: HalfEdgeMesh } {
        const mesh = cubeMesh();
        for (let i = mesh.vertices.size; i < totalVertices; i++) {
            mesh.addVertex(new Vector3(10 + i, 0, 0));
        }
        expect(mesh.vertices.size).toBe(totalVertices);
        const [he] = someHalfEdges(mesh, 1);
        const cmd: Command = {
            name: 'Corrupt big mesh',
            validationTarget: mesh,
            execute() { he.twin = null; },
            undo() { /* not exercised */ },
        };
        return { cmd, mesh };
    }

    it('(c) a mesh ABOVE DEV_VALIDATION_MAX_VERTICES skips validation entirely', () => {
        setDevCommandValidation(true);
        const failures = collectFailures();
        const infoSpy = vi.spyOn(console, 'info').mockImplementation(() => {});
        const { cmd } = paddedCorruptCommand(DEV_VALIDATION_MAX_VERTICES + 1);
        const cm = new MeshHistory();

        validateMeshSpy.mockClear();
        cm.execute(cmd);

        expect(validateMeshSpy).not.toHaveBeenCalled();
        expect(failures).toHaveLength(0);
        // The skip announces itself once so devs know attribution is off.
        expect(infoSpy).toHaveBeenCalledTimes(1);
        infoSpy.mockRestore();
    });

    it('(c2) a mesh exactly AT the cap still validates (skip is strictly greater-than)', () => {
        setDevCommandValidation(true);
        const failures = collectFailures();
        const { cmd } = paddedCorruptCommand(DEV_VALIDATION_MAX_VERTICES);
        const cm = new MeshHistory();

        validateMeshSpy.mockClear();
        cm.execute(cmd);

        expect(validateMeshSpy).toHaveBeenCalledTimes(1);
        expect(failures).toHaveLength(1);
    });
});

// ── Reporting channel ───────────────────────────────────────────────────────

describe('DevCommandValidation — reporting', () => {
    it('the default reporter is a loud console.error naming the command and the issue', () => {
        setDevCommandValidation(true); // default handler left in place
        const errSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
        const mesh = cubeMesh();
        const [he] = someHalfEdges(mesh, 1);
        const cm = new MeshHistory();

        cm.execute(new SnapshotCommand(mesh, () => { he.twin = null; }, 'Corrupt Twin'));

        expect(errSpy).toHaveBeenCalledTimes(1);
        const message = String(errSpy.mock.calls[0][0]);
        expect(message).toContain('Corrupt Twin');
        expect(message).toContain('execute');
        expect(message).toContain('THIS command introduced the corruption');
        expect(message).toContain('NOT been rolled back');
        errSpy.mockRestore();
    });

    it('a throwing failure handler cannot break the command loop', () => {
        setDevCommandValidation(true);
        setDevCommandValidationFailureHandler(() => { throw new Error('reporter bug'); });
        const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});
        const mesh = cubeMesh();
        const [he] = someHalfEdges(mesh, 1);
        const cm = new MeshHistory();

        cm.execute(new SnapshotCommand(mesh, () => { he.twin = null; }, 'Corrupt Twin'));

        // The command committed; the reporter's crash was contained.
        expect(cm.canUndo()).toBe(true);
        expect(cm.lastRefusal()).toBeNull();
        expect(warnSpy).toHaveBeenCalled();
        warnSpy.mockRestore();
    });

    it('a throwing validateMesh is reported as the failure, not swallowed', () => {
        setDevCommandValidation(true);
        const failures = collectFailures();
        const mesh = cubeMesh();
        validateMeshSpy.mockImplementationOnce(() => { throw new Error('walker exploded'); });

        validateMeshAfterCommand(
            { name: 'X', validationTarget: mesh, execute() {}, undo() {} },
            'execute',
        );

        expect(failures).toHaveLength(1);
        expect(failures[0].errors[0]).toContain('walker exploded');
    });

    it('commands without a HalfEdgeMesh validationTarget are skipped (mock kernels, camera moves)', () => {
        setDevCommandValidation(true);
        const failures = collectFailures();
        const cm = new MeshHistory();
        // Duck-typed mock kernel — instanceof keeps the hook off test doubles.
        const mockKernel = { type: 'half-edge', toJSON: () => ({}), fromJSON: () => {} };
        const withMock: Command = { name: 'Mock', validationTarget: mockKernel, execute() {}, undo() {} };
        const withNothing: Command = { name: 'NoTarget', execute() {}, undo() {} };

        validateMeshSpy.mockClear();
        cm.execute(withMock);
        cm.execute(withNothing);

        expect(validateMeshSpy).not.toHaveBeenCalled();
        expect(failures).toHaveLength(0);
    });
});
