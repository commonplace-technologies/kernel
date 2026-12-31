/**
 * ADR-080 W13 — the production mesh postcondition gate.
 *
 * Pins the plan's two testable clauses (decision 2026-07-17):
 *
 *  1. Fault-inject a corrupting command → the mesh is UNCHANGED (rolled
 *     back), the command never reaches the undo stack, and the refusal
 *     channel fired.
 *  2. The delta requirement: an ALREADY-INVALID mesh does not refuse
 *     every subsequent gesture — only commands introducing NEW
 *     violations are refused.
 *
 * Plus the gating contract (OFF under vitest, ON otherwise, support
 * escape hatch) and the never-refuse-undo rule.
 */
import { describe, it, expect, beforeAll, beforeEach, afterEach } from 'vitest';
import { KERNEL_SELF_CHECKS } from '../hostEnvironment';
import { Vector3 } from '../math/linear';
import { HalfEdgeMesh } from '../half-edge/HalfEdgeMesh';
import { validateMesh } from '../half-edge/MeshValidator';
import { SnapshotCommand } from './MeshCommands';
import { MeshHistory } from './MeshHistory';
import {
    setMeshPostconditionGate,
    setMeshPostconditionRefusalHandler,
    setMeshPostconditionSkipHandler,
    getMeshPostconditionStatus,
    _resetMeshPostconditionGate,
    _setMeshPostconditionClock,
    _setMeshPostconditionMaxVertices,
    _setMeshPostconditionScoped,
    _setMeshPostconditionScopedFrom,
    _isMeshPostconditionScoped,
    getMeshPostconditionStatus as statusOf,
    loadMeshPostconditionScoped,
    resolveMeshPostconditionOverride,
    MESH_POSTCONDITION_GATE_DEFAULT,
    POSTCONDITION_MAX_VERTICES,
    POSTCONDITION_BUDGET_MS,
    BUDGET_HARD_OVERAGE,
    SHED_RELEASE_FRACTION,
    type MeshPostconditionRefusal,
    type MeshPostconditionSkip,
} from './MeshPostconditionGate';

/** Quad sheet with a diagonal — two triangle faces, valid. */
function makeSplitQuad(): HalfEdgeMesh {
    const mesh = new HalfEdgeMesh();
    const v1 = mesh.addVertex(new Vector3(0, 0, 0));
    const { vertex: v2 } = mesh.makeEdgeVertex(v1, new Vector3(1, 0, 0));
    const { vertex: v3 } = mesh.makeEdgeVertex(v2, new Vector3(1, 1, 0));
    const { vertex: v4 } = mesh.makeEdgeVertex(v3, new Vector3(0, 1, 0));
    mesh.makeFaceEdge(v4, v1);
    mesh.makeFaceEdge(v1, v3);
    return mesh;
}

/**
 * Corrupt the mesh in a validator-visible way: evict a face-loop
 * half-edge from `mesh.halfEdges` while the loop still threads through
 * the object (the rule-16 loop-liveness signature — the exact shape the earlier killEdge monogon corruption produced).
 */
function corruptOneLoopEdge(mesh: HalfEdgeMesh): void {
    for (const f of mesh.faces.values()) {
        // Skip faces already corrupted this way so repeated calls damage
        // a FRESH face (a re-delete of an evicted id would be a no-op).
        if (f.outerLoop && mesh.halfEdges.has(f.outerLoop.id)) {
            mesh.halfEdges.delete(f.outerLoop.id);
            return;
        }
    }
    throw new Error('no face to corrupt');
}

describe('MeshPostconditionGate', () => {
    let refusals: MeshPostconditionRefusal[];

    beforeEach(() => {
        setMeshPostconditionGate(true);
        refusals = [];
        setMeshPostconditionRefusalHandler(r => refusals.push(r));
    });

    afterEach(() => {
        _resetMeshPostconditionGate();
    });

    it('gating contract: OFF by default with the self-checks on; escape hatch is bidirectional and test-blind', () => {
        // The kernel's own suite runs with the self-checks on (vitest.config.ts); the nightly shipped-settings run, off.
        expect(MESH_POSTCONDITION_GATE_DEFAULT).toBe(!KERNEL_SELF_CHECKS);
        expect(resolveMeshPostconditionOverride(false, '0')).toBe(false);
        expect(resolveMeshPostconditionOverride(false, '1')).toBe(true);
        expect(resolveMeshPostconditionOverride(false, null)).toBeNull();
        expect(resolveMeshPostconditionOverride(false, 'junk')).toBeNull();
        expect(resolveMeshPostconditionOverride(true, '0')).toBeNull();
    });

    it('testable clause 1: a fault-injected corrupting command is refused — mesh unchanged, nothing pushed, channel fired', () => {
        const mesh = makeSplitQuad();
        const cm = new MeshHistory();
        const before = JSON.stringify(mesh.toJSON());

        cm.execute(new SnapshotCommand(mesh, () => corruptOneLoopEdge(mesh), 'Corrupting Gesture'));

        // Rolled back byte-identically; never committed.
        expect(JSON.stringify(mesh.toJSON())).toBe(before);
        expect(cm.undoCount()).toBe(0);
        expect(validateMesh(mesh)).toEqual([]);
        // The refusal channel fired with attribution.
        expect(refusals).toHaveLength(1);
        expect(refusals[0].commandName).toBe('Corrupting Gesture');
        expect(refusals[0].freshViolations.length).toBeGreaterThan(0);
        expect(refusals[0].preExistingViolations).toBe(0);
    });

    it('clean gestures commit exactly as before the gate existed', () => {
        const mesh = makeSplitQuad();
        const cm = new MeshHistory();

        cm.execute(new SnapshotCommand(mesh, () => {
            mesh.addVertex(new Vector3(5, 5, 0));
        }, 'Add Vertex'));

        expect(cm.undoCount()).toBe(1);
        expect(refusals).toHaveLength(0);
        expect(mesh.vertices.size).toBe(5);
    });

    it('testable clause 2 (delta): an already-invalid mesh does not refuse subsequent clean gestures', () => {
        const mesh = makeSplitQuad();
        // Pre-existing damage BEFORE the gate ever sees the mesh — models
        // a latent bug or an imported invalid file.
        corruptOneLoopEdge(mesh);
        const preErrors = validateMesh(mesh);
        expect(preErrors.length).toBeGreaterThan(0);

        const cm = new MeshHistory();
        cm.execute(new SnapshotCommand(mesh, () => {
            mesh.addVertex(new Vector3(5, 5, 0));
        }, 'Innocent Gesture'));

        // NOT refused — the violations pre-date the gesture (the
        // absolute-check design would have bricked the model here).
        expect(refusals).toHaveLength(0);
        expect(cm.undoCount()).toBe(1);
        expect(mesh.vertices.size).toBe(5);
    });

    it('delta: on an already-invalid mesh, a command introducing NEW violations is still refused — and only the new ones are reported', () => {
        const mesh = makeSplitQuad();
        corruptOneLoopEdge(mesh); // pre-existing baseline damage
        const baselineErrors = new Set(validateMesh(mesh));

        const cm = new MeshHistory();
        // First command anchors the baseline (clean commit).
        cm.execute(new SnapshotCommand(mesh, () => {
            mesh.addVertex(new Vector3(5, 5, 0));
        }, 'Anchor'));
        expect(refusals).toHaveLength(0);

        // Now a gesture that corrupts ANOTHER face's loop.
        cm.execute(new SnapshotCommand(mesh, () => corruptOneLoopEdge(mesh), 'Second Corruption'));

        expect(refusals).toHaveLength(1);
        expect(refusals[0].preExistingViolations).toBeGreaterThan(0);
        // Every reported violation is genuinely fresh (not in baseline).
        for (const v of refusals[0].freshViolations) {
            expect(baselineErrors.has(v)).toBe(false);
        }
        // The undo stack still holds only the anchor commit.
        expect(cm.undoCount()).toBe(1);
    });

    it('out-of-band mutation (in-place load, no command) re-anchors the baseline — no serial false refusals', () => {
        const mesh = makeSplitQuad();
        const cm = new MeshHistory();
        // Anchor a CLEAN baseline through a committed gesture.
        cm.execute(new SnapshotCommand(mesh, () => {
            mesh.addVertex(new Vector3(5, 5, 0));
        }, 'Anchor'));
        expect(refusals).toHaveLength(0);

        // Mutate OUTSIDE the command loop — models an in-place fromJSON
        // load of an invalid file / a scene-graph restore. The entity
        // counts move, invalidating the stale-clean baseline.
        corruptOneLoopEdge(mesh);
        expect(validateMesh(mesh).length).toBeGreaterThan(0);

        // The next innocent gesture must NOT be refused (and must not
        // brick every gesture after it) — `ensure` re-anchors on the
        // fingerprint mismatch before judging.
        cm.execute(new SnapshotCommand(mesh, () => {
            mesh.addVertex(new Vector3(6, 6, 0));
        }, 'Innocent After Load'));

        expect(refusals).toHaveLength(0);
        expect(cm.undoCount()).toBe(2);
    });

    it('undo and redo edges never refuse — they re-anchor the baseline', () => {
        const mesh = makeSplitQuad();
        const cm = new MeshHistory();
        cm.execute(new SnapshotCommand(mesh, () => {
            mesh.addVertex(new Vector3(5, 5, 0));
        }, 'Add Vertex'));

        cm.undo();
        expect(refusals).toHaveLength(0);
        expect(mesh.vertices.size).toBe(4);

        cm.redo();
        expect(refusals).toHaveLength(0);
        expect(mesh.vertices.size).toBe(5);
        expect(cm.undoCount()).toBe(1);
    });

    it('the snapshot cache survives a refusal — the next clean command commits correctly', () => {
        const mesh = makeSplitQuad();
        const cm = new MeshHistory();

        cm.execute(new SnapshotCommand(mesh, () => corruptOneLoopEdge(mesh), 'Refused'));
        cm.execute(new SnapshotCommand(mesh, () => {
            mesh.addVertex(new Vector3(7, 7, 0));
        }, 'Clean After Refusal'));

        expect(cm.undoCount()).toBe(1);
        expect(mesh.vertices.size).toBe(5);
        expect(validateMesh(mesh)).toEqual([]);

        // And the committed command undoes to the pre-refusal state.
        cm.undo();
        expect(mesh.vertices.size).toBe(4);
        expect(validateMesh(mesh)).toEqual([]);
    });

    it('gate disabled → corrupting commands commit (pre-W13 behavior), so the flag is a true kill switch', () => {
        setMeshPostconditionGate(false);
        const mesh = makeSplitQuad();
        const cm = new MeshHistory();

        cm.execute(new SnapshotCommand(mesh, () => corruptOneLoopEdge(mesh), 'Corrupting Gesture'));

        expect(refusals).toHaveLength(0);
        expect(cm.undoCount()).toBe(1);
        expect(validateMesh(mesh).length).toBeGreaterThan(0);
    });

    it('size cap: above the vertex backstop the gate sheds refusal (never stalls a large-model gesture)', () => {
        // The shipping backstop is 250k; allocating that
        // many vertices in a unit test buys nothing, so the cap value is
        // overridden and the CONSTANT is asserted separately below.
        // The shed a mesh too large to check whole still takes when it
        // cannot be checked by scope (scoped checks are below).
        _setMeshPostconditionScoped(false);
        _setMeshPostconditionMaxVertices(200);
        const mesh = makeSplitQuad();
        for (let i = 0; i < 201; i++) {
            mesh.addVertex(new Vector3(10 + (i % 100), Math.floor(i / 100), 5));
        }
        const cm = new MeshHistory();

        cm.execute(new SnapshotCommand(mesh, () => corruptOneLoopEdge(mesh), 'Large-Model Gesture'));

        expect(refusals).toHaveLength(0);
        expect(cm.undoCount()).toBe(1);
    });

    describe('scoped checks: a mesh too large to check whole stays armed', () => {
        // Off first paint: loaded once a mesh is too large to check whole.
        beforeAll(() => loadMeshPostconditionScoped());
        const largeMesh = (): HalfEdgeMesh => {
            _setMeshPostconditionMaxVertices(200);
            const mesh = makeSplitQuad();
            for (let i = 0; i < 201; i++) mesh.addVertex(new Vector3(10 + (i % 100), Math.floor(i / 100), 5));
            return mesh;
        };

        it('refuses a corrupting gesture by checking only what it wrote', () => {
            const mesh = largeMesh();
            const cm = new MeshHistory();
            const before = JSON.stringify(mesh.toJSON());
            cm.execute(new SnapshotCommand(mesh, () => corruptOneLoopEdge(mesh), 'Large-Model Gesture'));
            expect(refusals).toHaveLength(1);
            expect(cm.undoCount()).toBe(0);
            expect(JSON.stringify(mesh.toJSON())).toBe(before);
            expect(getMeshPostconditionStatus(mesh)).toEqual({ armed: true, reason: null });
        });

        it('accepts clean gestures, and keeps refusing after them', () => {
            const mesh = largeMesh();
            const cm = new MeshHistory();
            for (let i = 0; i < 3; i++) {
                expect(cm.execute(new SnapshotCommand(mesh, () => { mesh.addVertex(new Vector3(50 + i, 50, 0)); }, `Clean ${i}`))).toBe(true);
            }
            cm.undo();
            cm.redo();
            expect(refusals).toHaveLength(0);
            cm.execute(new SnapshotCommand(mesh, () => corruptOneLoopEdge(mesh), 'Corrupt'));
            expect(refusals).toHaveLength(1);
        });

        it('does not refuse a gesture over corruption that was there before it (never brick)', () => {
            const mesh = largeMesh();
            // A twin that does not point back: a corruption a saved state holds too.
            const hs = [...mesh.halfEdges.values()];
            const h = hs.find((x) => x.face)!;
            h.twin = hs.find((x) => x !== h && x !== h.twin && x.twin !== h)!;
            expect(validateMesh(mesh).some((v) => v.includes(h.id))).toBe(true);
            const pre = validateMesh(mesh);
            const cm = new MeshHistory();
            // Touch its region: the half-edge's head moves.
            const ok = cm.execute(new SnapshotCommand(mesh, () => { h.vertex.position.x += 0.001; }, 'Nudge'));
            expect(ok, JSON.stringify([refusals, JSON.stringify(cm.lastRefusal()), pre, validateMesh(mesh)])).toBe(true);
            expect(refusals).toHaveLength(0);
            expect(cm.undoCount()).toBe(1);
    });
    });

    // -----------------------------------------------------------------
    // the size hole: the shed is measured, visible, and
    // releasable instead of a silent constant.
    // -----------------------------------------------------------------

    describe('measured shed + visibility', () => {
        let skips: MeshPostconditionSkip[];
        /** ms the fake clock advances per `_now()` call → per-check elapsed. */
        let delta: number;

        beforeEach(() => {
            // The shed a mesh too large to check whole takes when it
            // cannot be checked by scope (no change journal).
            _setMeshPostconditionScoped(false);
            skips = [];
            setMeshPostconditionSkipHandler(s => skips.push(s));
            delta = 1;
            let t = 0;
            _setMeshPostconditionClock(() => (t += delta));
        });

        /** A committed gesture that keeps the mesh valid. */
        const cleanGesture = (cm: MeshHistory, mesh: HalfEdgeMesh, n: number): void => {
            cm.execute(new SnapshotCommand(mesh, () => {
                mesh.addVertex(new Vector3(20 + n, 20 + n, 0));
            }, `Clean ${n}`));
        };

        it('the backstop constant is the raised, measured one (25k → 100k)', () => {
            // Pins the deliberate widening so a silent revert to 25k —
            // which is what shed the guarantee at ~31 ms/gesture — shows
            // up as a failing test rather than as lost coverage.
            expect(POSTCONDITION_MAX_VERTICES).toBe(100_000);
            expect(POSTCONDITION_BUDGET_MS).toBe(100);
        });

        it('two consecutive over-budget checks shed the gate — and say so exactly once', () => {
            const mesh = makeSplitQuad();
            const cm = new MeshHistory();

            delta = 1;
            cleanGesture(cm, mesh, 1); // baseline + post, both cheap
            expect(getMeshPostconditionStatus(mesh).armed).toBe(true);

            delta = POSTCONDITION_BUDGET_MS + 10; // strike 1
            cleanGesture(cm, mesh, 2);
            expect(getMeshPostconditionStatus(mesh).armed).toBe(true);
            expect(skips).toHaveLength(0);

            delta = POSTCONDITION_BUDGET_MS + 10; // strike 2 → shed
            cleanGesture(cm, mesh, 3);
            expect(getMeshPostconditionStatus(mesh)).toEqual({
                armed: false,
                reason: 'cost-budget',
            });
            expect(skips).toHaveLength(1);
            expect(skips[0].reason).toBe('cost-budget');
            expect(skips[0].measuredMs).toBeGreaterThan(POSTCONDITION_BUDGET_MS);
            expect(skips[0].vertexCount).toBe(mesh.vertices.size);

            // And it really is shed: a corrupting gesture now commits.
            delta = 1;
            cm.execute(new SnapshotCommand(mesh, () => corruptOneLoopEdge(mesh), 'Now Unguarded'));
            expect(refusals).toHaveLength(0);
            expect(validateMesh(mesh).length).toBeGreaterThan(0);

            // Announced once per mesh, not once per gesture.
            delta = POSTCONDITION_BUDGET_MS + 10;
            cleanGesture(cm, mesh, 4);
            expect(skips).toHaveLength(1);
        });

        it('a single over-budget outlier (a GC pause) does NOT disarm the gate', () => {
            const mesh = makeSplitQuad();
            const cm = new MeshHistory();

            delta = 1;
            cleanGesture(cm, mesh, 1);
            delta = POSTCONDITION_BUDGET_MS + 10; // one strike
            cleanGesture(cm, mesh, 2);
            delta = 1; // …recovered; strikes reset
            cleanGesture(cm, mesh, 3);
            delta = POSTCONDITION_BUDGET_MS + 10; // one strike again
            cleanGesture(cm, mesh, 4);

            expect(skips).toHaveLength(0);
            expect(getMeshPostconditionStatus(mesh).armed).toBe(true);

            // Still refusing corruption — the net survived the outliers.
            delta = 1;
            cm.execute(new SnapshotCommand(mesh, () => corruptOneLoopEdge(mesh), 'Corrupting'));
            expect(refusals).toHaveLength(1);
            expect(validateMesh(mesh)).toEqual([]);
        });

        it('one check far past budget sheds immediately — a huge mesh is not stalled twice', () => {
            const mesh = makeSplitQuad();
            const cm = new MeshHistory();

            delta = 1;
            cleanGesture(cm, mesh, 1);
            delta = POSTCONDITION_BUDGET_MS * BUDGET_HARD_OVERAGE + 1;
            cleanGesture(cm, mesh, 2);

            expect(skips).toHaveLength(1);
            expect(getMeshPostconditionStatus(mesh).armed).toBe(false);
        });

        it('the shed latch RELEASES when the mesh shrinks well below the count it engaged at', () => {
            const mesh = makeSplitQuad();
            const cm = new MeshHistory();

            // Grow, then shed on cost.
            const filler: string[] = [];
            for (let i = 0; i < 100; i++) {
                filler.push(mesh.addVertex(new Vector3(30 + i, 30, 0)).id);
            }
            delta = POSTCONDITION_BUDGET_MS * BUDGET_HARD_OVERAGE + 1;
            cleanGesture(cm, mesh, 1);
            expect(getMeshPostconditionStatus(mesh).armed).toBe(false);
            const shedAt = mesh.vertices.size;

            // Delete most of the model, out of band (as a load would).
            delta = 1;
            mesh.deleteEntities(new Set(filler.slice(0, 60)));
            expect(mesh.vertices.size).toBeLessThan(shedAt * SHED_RELEASE_FRACTION);

            // The next gesture re-arms, and corruption is refused again.
            cm.execute(new SnapshotCommand(mesh, () => corruptOneLoopEdge(mesh), 'Corrupting After Shrink'));
            expect(refusals).toHaveLength(1);
            expect(validateMesh(mesh)).toEqual([]);
            expect(getMeshPostconditionStatus(mesh).armed).toBe(true);
        });

        it('a mesh this session\'s measured rate puts far past budget sheds without its exploratory check', () => {
            let clockReads = 0;
            let t = 0;
            _setMeshPostconditionClock(() => { clockReads++; return (t += delta); });
            const cm = new MeshHistory();
            const filled = (n: number): HalfEdgeMesh => {
                const m = makeSplitQuad();
                for (let i = 0; i < n; i++) m.addVertex(new Vector3(30 + i, 30, 0));
                return m;
            };
            // A 2k-vertex mesh checks at 0.04 ms per vertex: within budget.
            const small = filled(2_000);
            delta = 0.04 * small.vertices.size;
            cleanGesture(cm, small, 1);
            expect(getMeshPostconditionStatus(small).armed).toBe(true);

            // 10k vertices at that rate is ~400 ms, over 3x the budget:
            // shed before any check runs on it.
            const large = filled(10_000);
            clockReads = 0;
            cleanGesture(cm, large, 2);
            expect(clockReads).toBe(0);
            expect(getMeshPostconditionStatus(large)).toEqual({ armed: false, reason: 'cost-budget' });
            expect(skips.at(-1)?.measuredMs).toBeGreaterThan(POSTCONDITION_BUDGET_MS * BUDGET_HARD_OVERAGE);
        });

        it('the skip announcement is per-MESH, not per-session (a second model is told too)', () => {
            const cm = new MeshHistory();
            const a = makeSplitQuad();
            const b = makeSplitQuad();

            delta = POSTCONDITION_BUDGET_MS * BUDGET_HARD_OVERAGE + 1;
            cleanGesture(cm, a, 1);
            cleanGesture(cm, b, 2);

            expect(skips).toHaveLength(2);
            expect(getMeshPostconditionStatus(a).armed).toBe(false);
            expect(getMeshPostconditionStatus(b).armed).toBe(false);
        });

        it('a throwing skip handler does not break the command loop', () => {
            setMeshPostconditionSkipHandler(() => {
                throw new Error('broken skip reporter');
            });
            const mesh = makeSplitQuad();
            const cm = new MeshHistory();
            delta = POSTCONDITION_BUDGET_MS * BUDGET_HARD_OVERAGE + 1;
            expect(() => cleanGesture(cm, mesh, 1)).not.toThrow();
            expect(cm.undoCount()).toBe(1);
        });

        it('status reports why the net is off — including the kill switch', () => {
            const mesh = makeSplitQuad();
            expect(getMeshPostconditionStatus(mesh)).toEqual({ armed: true, reason: null });
            expect(getMeshPostconditionStatus({})).toEqual({ armed: false, reason: 'not-a-mesh' });
            setMeshPostconditionGate(false);
            expect(getMeshPostconditionStatus(mesh)).toEqual({
                armed: false,
                reason: 'gate-disabled',
            });
        });
    });

    it('a throwing refusal handler does not break the command loop', () => {
        setMeshPostconditionRefusalHandler(() => {
            throw new Error('broken reporter');
        });
        const mesh = makeSplitQuad();
        const cm = new MeshHistory();
        const before = JSON.stringify(mesh.toJSON());

        expect(() =>
            cm.execute(new SnapshotCommand(mesh, () => corruptOneLoopEdge(mesh), 'Corrupting Gesture')),
        ).not.toThrow();
        expect(JSON.stringify(mesh.toJSON())).toBe(before);
    });
});

/**
 * A mesh that turns too costly to check whole DURING a command still has
 * that command checked. The gate decides whole or scoped at the baseline
 * (before the command) and again at the check (after it). When the check
 * is the first to say "scoped", a write tracker opened there starts after
 * the command's writes, and a scoped check of no writes passed anything.
 * The vertex cap tips it, or the cost predicted from the wall clock, so on
 * a loaded machine a step the gate refuses could commit: NIST FTC 10 (AP242
 * e2), an Offset imprint with vertices over the tolerance cap, refused on
 * an idle machine and committed on the corpus host (2026-11-28).
 */
describe('MeshPostconditionGate: a mesh that turns scoped during a command', () => {
    let refusals: MeshPostconditionRefusal[];
    beforeAll(() => loadMeshPostconditionScoped());
    beforeEach(() => {
        setMeshPostconditionGate(true);
        refusals = [];
        setMeshPostconditionRefusalHandler((r) => refusals.push(r));
    });
    afterEach(() => _resetMeshPostconditionGate());

    const addLooseVertices = (mesh: HalfEdgeMesh, n: number): void => {
        for (let i = 0; i < n; i++) mesh.addVertex(new Vector3(10 + (i % 50), Math.floor(i / 50), 5));
    };

    it('still refuses the command when it crosses the vertex cap', () => {
        const mesh = makeSplitQuad();
        _setMeshPostconditionMaxVertices(mesh.vertices.size + 10);
        const cm = new MeshHistory();
        const ok = cm.execute(new SnapshotCommand(mesh, () => { addLooseVertices(mesh, 20); corruptOneLoopEdge(mesh); }, 'Grow and corrupt'));
        expect(ok).toBe(false);
        expect(refusals).toHaveLength(1);
    });

    it('still refuses the command after a slow baseline check (a loaded machine)', () => {
        const mesh = makeSplitQuad();
        addLooseVertices(mesh, 2_000); // enough vertices for a check to measure the rate
        let t = 0, step = 1;
        _setMeshPostconditionClock(() => (t += step));
        const cm = new MeshHistory();
        // Over the budget, under the hard overage: the mesh stays whole for
        // this command, but the rate measured puts the grown mesh past the
        // hard overage at the check.
        step = POSTCONDITION_BUDGET_MS * (BUDGET_HARD_OVERAGE - 0.5);
        const ok = cm.execute(new SnapshotCommand(mesh, () => {
            step = 1;
            addLooseVertices(mesh, 2_000);
            corruptOneLoopEdge(mesh);
        }, 'Grow and corrupt'));
        expect(ok).toBe(false);
        expect(refusals).toHaveLength(1);
    });

    it('gives the same verdicts on a fast machine and a slow one', () => {
        // The same gestures on the same meshes, below and at the size from
        // which a mesh is checked by scope, under a clock that reads each
        // check as instant and one that reads it as ten times the hard
        // overage: the verdicts, and how each mesh is checked, match.
        _setMeshPostconditionScopedFrom(400);
        const run = (msPerRead: number): string[] => {
            let t = 0;
            _setMeshPostconditionClock(() => (t += msPerRead));
            refusals = [];
            const out: string[] = [];
            for (const extra of [100, 600]) {
                const mesh = makeSplitQuad();
                addLooseVertices(mesh, extra);
                const cm = new MeshHistory();
                for (let i = 0; i < 3; i++) {
                    out.push(String(cm.execute(new SnapshotCommand(mesh, () => { mesh.addVertex(new Vector3(90 + i, 90, 0)); }, `Clean ${i}`))));
                }
                out.push(String(cm.execute(new SnapshotCommand(mesh, () => corruptOneLoopEdge(mesh), 'Corrupt'))));
                out.push(JSON.stringify(statusOf(mesh)), `scoped ${_isMeshPostconditionScoped(mesh)}`);
            }
            out.push(`refusals ${refusals.length}`);
            return out;
        };
        const fast = run(0);
        const slow = run(POSTCONDITION_BUDGET_MS * BUDGET_HARD_OVERAGE * 10);
        expect(slow).toEqual(fast);
        expect(fast.filter((x) => x === 'false')).toHaveLength(2);
        expect(fast.filter((x) => x.startsWith('scoped'))).toEqual(['scoped false', 'scoped true']);
    });
});
