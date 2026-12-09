/**
 * ADR-080 W13 cost contract (A1) — COUNT-BASED, per the
 * count-not-wall-clock perf-gate discipline: the production
 * postcondition costs exactly ONE `validateMesh` per gesture
 * (plus one baseline establishment on first contact with a mesh),
 * regardless of how many kernel ops the gesture performs.
 *
 * This is the ruling's builder-loop caveat resolved by construction: a
 * builder loop (`addCuboidShell` → many `makeFaceEdge`) runs INSIDE one
 * command, so an O(V) check amortizes to once per gesture — never once
 * per op (the O(n²)-on-a-build shape the plan warned about).
 *
 * Wall-clock context (measured medians, recorded for the change, not
 * asserted): validateMesh ≈ 0.30 ms at 300 vertices, 0.84 ms at 3k,
 * 4.4 ms at 12k, 10.4 ms at 24k — linear, ~0.4 µs/vertex. The
 * POSTCONDITION_MAX_VERTICES=25k cap bounds the per-gesture cost at
 * ~10 ms worst case.
 */
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { Vector3 } from '../math/linear';
import { HalfEdgeMesh } from '../half-edge/HalfEdgeMesh';
import { addCuboidShell } from '../half-edge/CuboidBuilder';
import { MeshHistory } from './MeshHistory';
import { SnapshotCommand } from './MeshCommands';
import {
    setMeshPostconditionGate,
    _resetMeshPostconditionGate,
} from './MeshPostconditionGate';

vi.mock('../half-edge/MeshValidator', async (importOriginal) => {
    const mod = await importOriginal<typeof import('../half-edge/MeshValidator')>();
    return { ...mod, validateMesh: vi.fn(mod.validateMesh) };
});
import { validateMesh } from '../half-edge/MeshValidator';

const validateCalls = () => (validateMesh as ReturnType<typeof vi.fn>).mock.calls.length;

describe('MeshPostconditionGate cost contract (count-based)', () => {
    beforeEach(() => {
        setMeshPostconditionGate(true);
        (validateMesh as ReturnType<typeof vi.fn>).mockClear();
    });

    afterEach(() => {
        _resetMeshPostconditionGate();
    });

    it('a many-op builder gesture costs ONE post-check (+ one first-contact baseline) — not one check per op', () => {
        const mesh = new HalfEdgeMesh();
        const cm = new MeshHistory();

        // A builder-loop gesture: addCuboidShell runs dozens of kernel
        // ops (vertices, edges, face detection) inside one command.
        cm.execute(new SnapshotCommand(mesh, () => {
            addCuboidShell(mesh, { min: new Vector3(0, 0, 0), max: new Vector3(1, 1, 1) });
        }, 'Draw Cuboid'));

        // First contact: 1 baseline + 1 post-check. NOT O(ops).
        expect(validateCalls()).toBe(2);
    });

    it('subsequent gestures cost exactly ONE validateMesh each (baseline carried forward)', () => {
        const mesh = new HalfEdgeMesh();
        const cm = new MeshHistory();
        cm.execute(new SnapshotCommand(mesh, () => {
            addCuboidShell(mesh, { min: new Vector3(0, 0, 0), max: new Vector3(1, 1, 1) });
        }, 'Draw Cuboid'));

        for (let i = 1; i <= 3; i++) {
            const before = validateCalls();
            cm.execute(new SnapshotCommand(mesh, () => {
                mesh.addVertex(new Vector3(10 + i, 0, 0));
            }, `Gesture ${i}`));
            expect(validateCalls() - before).toBe(1);
        }
    });

    it('gate off → zero validateMesh calls (the production kill switch really is zero-cost)', () => {
        setMeshPostconditionGate(false);
        const mesh = new HalfEdgeMesh();
        const cm = new MeshHistory();

        cm.execute(new SnapshotCommand(mesh, () => {
            addCuboidShell(mesh, { min: new Vector3(0, 0, 0), max: new Vector3(1, 1, 1) });
        }, 'Draw Cuboid'));

        expect(validateCalls()).toBe(0);
    });
});
