/**
 * A flexible fold whose panels slip along each other (`contact: 'slip'`):
 * a crumple stage that `stop` cannot reach (its drive meets paper on the
 * way and locks) is reached by slipping, with no paper through paper and
 * a valid mesh; and a step's sweep read exactly ({@link meetDuring}).
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { meshVerbContext } from '../commands/MeshHistory';
import { Vector3 } from '../math/linear';
import { _resetMeshPostconditionGate, setMeshPostconditionGate } from '../commands/MeshPostconditionGate';
import { validateMesh } from '../half-edge/MeshValidator';
import { kernelQuery } from '../half-edge/KernelQuery';
import { fold } from '../verbs/foldVerb';
import { activeMesh } from '../verbs/VerbCore';
import { readFoldSheet } from './FoldSheet';
import { drawPattern } from './FoldSheet.testutil';
import { PanelContact } from './PanelContact';
import { meetDuring } from './ContactSweep';
import crumple from './SlipContact.crumple.json';
import '../arrangement/ArrangementFaceSync';

type Point = readonly number[];

/** Every crease's angle, degrees, in the whole state `state` (one point per pattern point), by edge id. */
function anglesOf(mesh: ReturnType<typeof drawPattern>['mesh'], index: ReadonlyMap<string, number>, state: readonly Point[]): { edgeId: string; degrees: number }[] {
    const third = new Map<string, number>();
    for (const t of crumple.tris) for (let k = 0; k < 3; k++) third.set(`${t[k]}>${t[(k + 1) % 3]}`, t[(k + 2) % 3]);
    const X = state.map((p) => new Vector3(p[0], p[1], p[2]));
    return [...mesh.halfEdges.values()].filter((h) => h.face && h.twin?.face && h.id < h.twin.id).map((h) => {
        const p = index.get(h.twin!.vertex.id)!, q = index.get(h.vertex.id)!;
        const l = third.get(`${p}>${q}`)!, r = third.get(`${q}>${p}`)!;
        const e = X[q].clone().sub(X[p]);
        const nl = e.clone().cross(X[l].clone().sub(X[p])).normalize();
        const nr = X[r].clone().sub(X[p]).cross(e).normalize();
        let degrees = (Math.acos(Math.max(-1, Math.min(1, nl.dot(nr)))) * 180) / Math.PI;
        if (nl.dot(X[r].clone().sub(X[p])) > 0) degrees = -degrees;
        return { edgeId: h.id, degrees };
    });
}

describe("fold contact: 'slip'", () => {
    beforeEach(() => setMeshPostconditionGate(true));
    afterEach(() => _resetMeshPostconditionGate());

    it('reaches a crumple stage that stop locks short of (stop took 85 s to lock; slip reaches in a few)', async () => {
        const points = crumple.points as [number, number][];
        const { mesh, vertices } = drawPattern(points, crumple.outline, crumple.creases as [number, number][]);
        const index = new Map(vertices.map((v, i) => [v.id, i]));
        const ctx = meshVerbContext(mesh);
        const faceIds = [...mesh.faces.keys()];
        const [before, after] = crumple.stages as Point[][];
        // Stage 35 by passing (it is clear of itself; the way there need not be).
        const first = await fold(ctx, { faceIds, angles: anglesOf(mesh, index, before), whole: true, allowedStrain: 0.05, contact: 'pass' });
        expect(first.value?.outcome).toBe('reached');
        const m0 = activeMesh(ctx);
        const r = await fold(ctx, { faceIds: [...m0.faces.keys()], angles: anglesOf(m0, index, after), whole: true, allowedStrain: 0.05, contact: 'slip' });
        expect(r.value?.outcome).toBe('reached');
        const m = activeMesh(ctx);
        const q = kernelQuery(m)!;
        const read = readFoldSheet(q, q.faceIds());
        if (!read.ok) throw new Error(read.reason);
        expect(new PanelContact(read.sheet).penetrates(Float64Array.from(read.sheet.positions))).toBe(false);
        expect(validateMesh(m)).toEqual([]);
    }, 120_000);

    it('stops at contact, naming the faces, where tips meet head-on and slipping cannot go on (was locked)', async () => {
        // Two triangular flaps on either side of a base, their tips toward each other once folded.
        const { mesh } = drawPattern([[-0.5, 0.5], [1, 0], [3, 0], [4.5, 0.5], [3, 1], [1, 1]], [0, 1, 2, 3, 4, 5], [[1, 5], [2, 4]]);
        const ctx = meshVerbContext(mesh);
        const flat = readFoldSheet(kernelQuery(mesh)!, kernelQuery(mesh)!.faceIds());
        if (!flat.ok) throw new Error(flat.reason);
        const flaps = new Set(flat.sheet.panelIds.filter((_, p) => flat.sheet.panelVertices[p].length === 3));
        let r: Awaited<ReturnType<typeof fold>> | undefined;
        for (const degrees of [60, 90, 120, 150, 170]) {
            const q = kernelQuery(activeMesh(ctx))!;
            const read = readFoldSheet(q, q.faceIds());
            if (!read.ok) throw new Error(read.reason);
            r = await fold(ctx, { faceIds: q.faceIds(), angles: read.sheet.creases.map((c) => ({ edgeId: c.edgeId, degrees })), whole: true, allowedStrain: 0.03, contact: 'slip' });
            if (r.value?.outcome !== 'reached') break;
        }
        expect(r?.value?.outcome).toBe('contact');
        expect(new Set(r?.value?.touchingFaceIds)).toEqual(flaps);
    }, 60_000);
});

describe('meetDuring', () => {
    /** Whether segment p–q crosses triangle T (9 numbers). */
    function segmentCrosses(p: number[], q: number[], T: number[]): boolean {
        const a = T.slice(0, 3), b = T.slice(3, 6), c = T.slice(6, 9);
        const sub = (x: number[], y: number[]) => x.map((v, i) => v - y[i]);
        const cross = (x: number[], y: number[]) => [x[1] * y[2] - x[2] * y[1], x[2] * y[0] - x[0] * y[2], x[0] * y[1] - x[1] * y[0]];
        const dot = (x: number[], y: number[]) => x[0] * y[0] + x[1] * y[1] + x[2] * y[2];
        const n = cross(sub(b, a), sub(c, a));
        const dp = dot(n, sub(p, a)), dq = dot(n, sub(q, a));
        if (dp * dq > 0 || dp === dq) return false;
        const t = dp / (dp - dq);
        const x = p.map((v, i) => v + t * (q[i] - v));
        const s1 = dot(cross(sub(b, a), sub(x, a)), n), s2 = dot(cross(sub(c, b), sub(x, b)), n), s3 = dot(cross(sub(a, c), sub(x, c)), n);
        return (s1 >= 0 && s2 >= 0 && s3 >= 0) || (s1 <= 0 && s2 <= 0 && s3 <= 0);
    }
    function trianglesMeet(A: number[], B: number[]): boolean {
        for (let i = 0; i < 3; i++) {
            const j = (i + 1) % 3;
            if (segmentCrosses(A.slice(i * 3, i * 3 + 3), A.slice(j * 3, j * 3 + 3), B)) return true;
            if (segmentCrosses(B.slice(i * 3, i * 3 + 3), B.slice(j * 3, j * 3 + 3), A)) return true;
        }
        return false;
    }

    it('agrees with dense sampling of random steps', () => {
        let seed = 7;
        const rnd = () => { seed = (seed * 1103515245 + 12345) % 2147483648; return seed / 2147483648; };
        let missed = 0, extra = 0, meets = 0;
        for (let trial = 0; trial < 400; trial++) {
            const tri = () => Array.from({ length: 9 }, () => rnd() * 2 - 1);
            const a0 = tri(), b0 = tri();
            const da = Array.from({ length: 3 }, () => (rnd() - 0.5) * 2), db = Array.from({ length: 3 }, () => (rnd() - 0.5) * 2);
            const a1 = a0.map((v, i) => v + da[i % 3] + (rnd() - 0.5) * 0.3), b1 = b0.map((v, i) => v + db[i % 3] + (rnd() - 0.5) * 0.3);
            if (trianglesMeet(a0, b0)) continue;
            let dense = false;
            for (let k = 0; k <= 2000 && !dense; k++) {
                const t = k / 2000;
                dense = trianglesMeet(a0.map((v, i) => v + t * (a1[i] - v)), b0.map((v, i) => v + t * (b1[i] - v)));
            }
            const exact = meetDuring(Float64Array.from(a0), Float64Array.from(a1), Float64Array.from(b0), Float64Array.from(b1), 1e-9);
            if (dense) meets++;
            if (dense && !exact) missed++;
            if (!dense && exact) extra++;
        }
        expect(meets).toBeGreaterThan(20);
        expect(missed).toBe(0);
        expect(extra).toBe(0);
    }, 60_000);

    it('does not read a triangle that went round the other\'s edge as through it', () => {
        // B lies in z = 0 over x ≤ 0. A, a small triangle beyond B's edge
        // (x = 0), sweeps from below to above it: through B's plane, but
        // past its edge, never over B.
        const B = Float64Array.of(0, -1, 0, -2, 0, 0, 0, 1, 0);
        const a0 = Float64Array.of(0.5, -0.1, -1, 0.6, 0.1, -1, 0.7, 0, -1);
        const a1 = Float64Array.of(0.5, -0.1, 1, 0.6, 0.1, 1, 0.7, 0, 1);
        expect(meetDuring(a0, a1, B, B, 1e-9)).toBe(false);
        // A corner of A that does cross B within the step is found.
        const c0 = Float64Array.of(-0.5, -0.1, -1, 0.6, 0.1, -1, 0.7, 0, -1);
        const c1 = Float64Array.of(-0.5, -0.1, 1, 0.6, 0.1, 1, 0.7, 0, 1);
        expect(meetDuring(c0, c1, B, B, 1e-9)).toBe(true);
    });
});
