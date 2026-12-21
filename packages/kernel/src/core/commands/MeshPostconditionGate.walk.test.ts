/**
 * The write-time gate's per-step check on a large model reads what the
 * step wrote, never a whole map of the mesh (count-based, as the gate's
 * cost contract is: `MeshPostconditionGate.perf.test.ts`).
 *
 * Once a mesh is checked scoped (from `POSTCONDITION_SCOPED_FROM_VERTICES`
 * on), every edit pays for this check, a Boolean included. A rule that
 * walks the whole model there turns each edit's cost into the model's: on
 * a 50,000-face façade a Boolean went from about 170 ms to about 290 ms
 * when the check began to read the whole mesh's signed volume and
 * closedness on every step (2026-11-30), until those were kept from the
 * journal (`KeptSolidChecks`, 2026-12-03). This test counts the entries
 * the check iterates out of the mesh's `faces`, `halfEdges` and `vertices`
 * maps, and allows none.
 *
 * The cross-checks that tests turn on (`CHECK_LOCAL_READS`) walk the model
 * on purpose, to compare it with what is kept; they are off here, as they
 * are in the shipped kernel.
 */
import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest';
import { Vector3 } from '../math/linear';
import { HalfEdgeMesh, type Face } from '../half-edge/HalfEdgeMesh';
import { addCuboidShell } from '../half-edge/CuboidBuilder';
import type { Command } from './Command';
import {
    _isMeshPostconditionScoped,
    _resetMeshPostconditionGate,
    _setMeshPostconditionScopedFrom,
    checkMeshPostconditionAfterExecute,
    ensureMeshPostconditionBaseline,
    loadMeshPostconditionScoped,
    setMeshPostconditionGate,
} from './MeshPostconditionGate';

vi.mock('../half-edge/LocalReach', async (importOriginal) => ({
    ...(await importOriginal<typeof import('../half-edge/LocalReach')>()),
    CHECK_LOCAL_READS: false,
}));

type MapName = 'faces' | 'halfEdges' | 'vertices';

/**
 * Count the entries read out of `mesh`'s three maps by iteration while
 * `counting.on`, and where the reads came from (the first frames of the
 * stack), so a failure names the walk.
 */
function countWalks(mesh: HalfEdgeMesh) {
    const counting = { on: false, read: { faces: 0, halfEdges: 0, vertices: 0 } as Record<MapName, number>, from: new Set<string>() };
    for (const name of ['faces', 'halfEdges', 'vertices'] as const) {
        const map = mesh[name] as Map<string, unknown>;
        for (const method of ['values', 'keys', 'entries', Symbol.iterator] as const) {
            const original = Map.prototype[method] as (this: Map<string, unknown>) => Iterator<unknown>;
            Object.defineProperty(map, method, {
                configurable: true,
                value(this: Map<string, unknown>) {
                    const inner = original.call(this);
                    if (!counting.on) return inner;
                    counting.from.add(`${name}: ${new Error().stack?.split('\n').slice(2, 5).map((l) => l.trim()).join(' < ')}`);
                    return {
                        [Symbol.iterator]() { return this; },
                        next() {
                            const r = inner.next();
                            if (!r.done) counting.read[name]++;
                            return r;
                        },
                    };
                },
            });
        }
        const forEach = Map.prototype.forEach;
        Object.defineProperty(map, 'forEach', {
            configurable: true,
            value(this: Map<string, unknown>, ...args: Parameters<Map<string, unknown>['forEach']>) {
                if (counting.on) {
                    counting.read[name] += this.size;
                    counting.from.add(`${name}: ${new Error().stack?.split('\n').slice(2, 5).map((l) => l.trim()).join(' < ')}`);
                }
                return forEach.apply(this, args);
            },
        });
    }
    return counting;
}

/** One gated step: the baseline before, `edit`, then the check, counted when `counting` is given. */
function step(mesh: HalfEdgeMesh, name: string, edit: () => void, counting?: { on: boolean }): void {
    const command = { name, validationTarget: mesh, execute() { /* the edit runs below */ }, undo() { /* never undone */ } } satisfies Command;
    ensureMeshPostconditionBaseline(mesh);
    edit();
    if (counting) counting.on = true;
    try {
        expect(checkMeshPostconditionAfterExecute(command)).toBeNull();
    } finally {
        if (counting) counting.on = false;
    }
}

/** The top face of the box whose corners lie in `[x, x + 2]`. */
function topOf(mesh: HalfEdgeMesh, x: number): Face {
    return [...mesh.faces.values()].find((f) => mesh.getFaceVertices(f).every((v) => v.position.z > 0.5 && v.position.x >= x && v.position.x <= x + 2))!;
}

describe('the gate on a large model walks none of it', () => {
    beforeAll(async () => {
        await loadMeshPostconditionScoped();
        setMeshPostconditionGate(true);
        _setMeshPostconditionScopedFrom(0);
    });
    afterAll(() => _resetMeshPostconditionGate());

    it('a push and a new shell are checked without iterating the mesh', () => {
        const mesh = new HalfEdgeMesh();
        for (let i = 0; i < 1000; i++) addCuboidShell(mesh, { min: new Vector3(i * 3, 0, 0), max: new Vector3(i * 3 + 2, 2, 1) });
        // First contact takes the baseline and keeps what the later checks read: that one walks the model.
        step(mesh, 'first', () => mesh.extrudeFace(topOf(mesh, 0), 0.5));
        expect(_isMeshPostconditionScoped(mesh)).toBe(true);

        const counting = countWalks(mesh);
        for (let k = 1; k <= 3; k++) step(mesh, `push ${k}`, () => mesh.extrudeFace(topOf(mesh, 300 * k), 0.25), counting);
        step(mesh, 'new box', () => addCuboidShell(mesh, { min: new Vector3(0, 10, 0), max: new Vector3(1, 11, 1) }), counting);

        expect({ read: counting.read, from: [...counting.from] }).toEqual({ read: { faces: 0, halfEdges: 0, vertices: 0 }, from: [] });
    }, 120_000);
});
