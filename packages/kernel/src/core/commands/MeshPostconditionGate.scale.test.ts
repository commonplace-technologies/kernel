/**
 * The write-time gate on a large model: a step's check costs what the step
 * wrote, not the model (`KeptSolidChecks`, 2026-12-03).
 *
 * Count-based, as the gate's cost contract is (`MeshPostconditionGate.perf.test.ts`):
 * after the first check on a model, a step's whole-solid rules measure
 * again only the faces the step wrote, and never walk the model again.
 *
 * With `GATE_BENCH=1` it also times the gate's check of a step on a
 * façade of window panels (50,000 faces by default, `GATE_BENCH_FACES`)
 * and prints the median, as the shipped kernel runs it:
 *
 *   CPT_KERNEL_SELF_CHECK=0 GATE_BENCH=1 npx vitest run packages/kernel/src/core/commands/MeshPostconditionGate.scale.test.ts
 *
 * Measured on a 4-core cloud machine (2026-12-03), median of 18 steps at
 * 50,000 faces: 75–81 ms a step when every step walked the model, 0.65–0.76
 * ms kept from the journal. The first check on a model takes every face's
 * share (about 130 ms, against 90–120 ms for one whole check before).
 */
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { Vector3 } from '../math/linear';
import { HalfEdgeMesh, type Face } from '../half-edge/HalfEdgeMesh';
import { addCuboidShell } from '../half-edge/CuboidBuilder';
import { meshGLToHalfEdge } from '../half-edge/MeshGLConverter';
import { _keptShareMeasures } from '../half-edge/KeptSolidChecks';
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

const BENCH = process.env.GATE_BENCH === '1';
const BENCH_FACES = Number(process.env.GATE_BENCH_FACES ?? 50_000);

/** One gated step: the baseline before, `edit`, the check after; the check's time. */
function step(mesh: HalfEdgeMesh, name: string, edit: () => void): number {
    const command = { name, validationTarget: mesh, execute() { /* the edit runs below */ }, undo() { /* never undone */ } } satisfies Command;
    ensureMeshPostconditionBaseline(mesh);
    edit();
    const t0 = performance.now();
    const refusal = checkMeshPostconditionAfterExecute(command);
    const ms = performance.now() - t0;
    expect(refusal).toBeNull();
    return ms;
}

/** The top face of the box whose corners lie in `[x, x + 2]`. */
function topOf(mesh: HalfEdgeMesh, x: number): Face {
    return [...mesh.faces.values()].find((f) => mesh.getFaceVertices(f).every((v) => v.position.z > 0.5 && v.position.x >= x && v.position.x <= x + 2))!;
}

describe('the gate on a large model', () => {
    beforeAll(async () => {
        await loadMeshPostconditionScoped();
        setMeshPostconditionGate(true);
        _setMeshPostconditionScopedFrom(0);
    });
    afterAll(() => _resetMeshPostconditionGate());

    it('a step measures again only the faces it wrote', () => {
        const mesh = new HalfEdgeMesh();
        for (let i = 0; i < 1000; i++) addCuboidShell(mesh, { min: new Vector3(i * 3, 0, 0), max: new Vector3(i * 3 + 2, 2, 1) });
        // First contact: the baseline, then a first step that keeps every face's share.
        step(mesh, 'first', () => mesh.extrudeFace(topOf(mesh, 0), 0.5));
        expect(_isMeshPostconditionScoped(mesh)).toBe(true);
        for (let k = 1; k <= 5; k++) {
            const before = _keptShareMeasures();
            step(mesh, `push ${k}`, () => mesh.extrudeFace(topOf(mesh, 300 * k), 0.25));
            const measured = _keptShareMeasures() - before;
            // The pushed face, its four sides and the four neighbors they split: not the 6,000 faces.
            expect(measured).toBeGreaterThan(0);
            expect(measured).toBeLessThanOrEqual(12);
        }
        const before = _keptShareMeasures();
        step(mesh, 'new box', () => addCuboidShell(mesh, { min: new Vector3(0, 10, 0), max: new Vector3(1, 11, 1) }));
        expect(_keptShareMeasures() - before).toBe(6);
    });

    it.runIf(BENCH)(`times the gate's check of a step on a ${BENCH_FACES}-face façade`, () => {
        const { mesh, panels } = facade(BENCH_FACES);
        // Each step: a box set in front of a panel, then that box pushed out.
        const box = (k: number): Vector3 => panels[Math.floor((k * panels.length) / 10)];
        const times: number[] = [];
        let first = 0;
        for (let k = 0; k <= 9; k++) {
            const o = box(k);
            const added = step(mesh, `box ${k}`, () => addCuboidShell(mesh, { min: new Vector3(o.x + 1, -1, o.z + 1), max: new Vector3(o.x + 2, -0.5, o.z + 2) }));
            const front = [...mesh.faces.values()].slice(-6).find((f) => mesh.getFaceVertices(f).every((v) => v.position.y === -1))!;
            const pushed = step(mesh, `push ${k}`, () => mesh.extrudeFace(front, 0.2));
            if (k > 0) times.push(added, pushed); // the first pair warms up
            else first = added;
        }
        times.sort((a, b) => a - b);
        const mid = times[times.length >> 1];
        process.stdout.write(`gate check, ${mesh.faces.size} faces: median ${mid.toFixed(2)} ms over ${times.length} steps (min ${times[0].toFixed(2)}, max ${times[times.length - 1].toFixed(2)}); the first check ${first.toFixed(1)} ms\n`);
    }, 600_000);
});

// ─── The façade ───────────────────────────────────────────────────────

/**
 * Precast panels side by side, each a slab with a 4 × 4 grid of windows
 * through it (70 faces: two faces with 16 holes, four sides, 64 reveals),
 * one mesh of disjoint closed shells. Returns each panel's lower corner.
 */
function facade(faces: number): { mesh: HalfEdgeMesh; panels: Vector3[] } {
    const pos: number[] = [], tris: number[] = [];
    const index = new Map<string, number>();
    const vertex = (key: string, p: [number, number, number]): number => {
        let i = index.get(key);
        if (i === undefined) { i = pos.length / 3; pos.push(...p); index.set(key, i); }
        return i;
    };
    /** Quad a b c d wound so its normal points along `out`. */
    const quad = (a: number, b: number, c: number, d: number, out: [number, number, number]): void => {
        const P = (i: number) => new Vector3(pos[i * 3], pos[i * 3 + 1], pos[i * 3 + 2]);
        const n = P(b).sub(P(a)).cross(P(c).sub(P(a)));
        if (n.x * out[0] + n.y * out[1] + n.z * out[2] >= 0) tris.push(a, b, c, a, c, d);
        else tris.push(a, d, c, a, c, b);
    };
    const count = Math.round(faces / 70);
    const cols = Math.ceil(Math.sqrt(count * 2));
    const m = 0.6, w = 1.2, h = 1.4, t = 0.25;
    const breaks = (size: number): number[] => { const b = [0]; for (let i = 0; i < 4; i++) b.push(b[b.length - 1] + m, b[b.length - 1] + m + size); b.push(b[b.length - 1] + m); return b; };
    const A = breaks(w), B = breaks(h);
    const width = A[A.length - 1], height = B[B.length - 1];
    const panels: Vector3[] = [];
    for (let k = 0; k < count; k++) {
        const ox = (k % cols) * (width + 0.05), oz = Math.floor(k / cols) * (height + 0.05);
        panels.push(new Vector3(ox, 0, oz));
        const vx = (i: number, j: number, c: 0 | 1) => vertex(`${k}:${i}:${j}:${c}`, [ox + A[i], c * t, oz + B[j]]);
        for (let i = 0; i + 1 < A.length; i++) for (let j = 0; j + 1 < B.length; j++) {
            if (i % 2 === 1 && j % 2 === 1) {
                quad(vx(i, j, 0), vx(i + 1, j, 0), vx(i + 1, j, 1), vx(i, j, 1), [0, 0, 1]);
                quad(vx(i, j + 1, 0), vx(i + 1, j + 1, 0), vx(i + 1, j + 1, 1), vx(i, j + 1, 1), [0, 0, -1]);
                quad(vx(i, j, 0), vx(i, j + 1, 0), vx(i, j + 1, 1), vx(i, j, 1), [1, 0, 0]);
                quad(vx(i + 1, j, 0), vx(i + 1, j + 1, 0), vx(i + 1, j + 1, 1), vx(i + 1, j, 1), [-1, 0, 0]);
                continue;
            }
            quad(vx(i, j, 0), vx(i + 1, j, 0), vx(i + 1, j + 1, 0), vx(i, j + 1, 0), [0, -1, 0]);
            quad(vx(i, j, 1), vx(i + 1, j, 1), vx(i + 1, j + 1, 1), vx(i, j + 1, 1), [0, 1, 0]);
        }
        const li = A.length - 1, lj = B.length - 1;
        for (let i = 0; i < li; i++) {
            quad(vx(i, 0, 0), vx(i + 1, 0, 0), vx(i + 1, 0, 1), vx(i, 0, 1), [0, 0, -1]);
            quad(vx(i, lj, 0), vx(i + 1, lj, 0), vx(i + 1, lj, 1), vx(i, lj, 1), [0, 0, 1]);
        }
        for (let j = 0; j < lj; j++) {
            quad(vx(0, j, 0), vx(0, j + 1, 0), vx(0, j + 1, 1), vx(0, j, 1), [-1, 0, 0]);
            quad(vx(li, j, 0), vx(li, j + 1, 0), vx(li, j + 1, 1), vx(li, j, 1), [1, 0, 0]);
        }
    }
    const mesh = meshGLToHalfEdge({ numProp: 3, vertProperties: new Float64Array(pos), triVerts: new Uint32Array(tris) }, { mergeCoplanar: true });
    return { mesh, panels };
}
