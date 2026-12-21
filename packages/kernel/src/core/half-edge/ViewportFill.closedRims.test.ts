/**
 * The viewport draws an imported solid closed: every triangle edge of the
 * frame's fill meets another triangle's, so no rim point is left on the
 * side of a neighbor's triangle (a T-junction).
 *
 * The frame drew trimmed faces from the tessellation core and planar and
 * NURBS faces from the display path's own sampling; where they met, the
 * two sides of a rim were sampled apart, leaving open rim points on ten
 * of the eleven NIST CTC/FTC parts (here CTC 01 312, FTC 11 512; CTC 03
 * was already closed). A curved mesh now draws every face but its ruled strips
 * from the core (plan 2026-11-24, slices T5–T7). The planar flat fill left
 * four on FTC 09, where two holes of a plate run along one line and
 * `earcut` joined the line's ends past the holes' corners
 * (`splitAtRingPointsOnEdges`).
 *
 * Points are compared after rounding to a millionth of the part's size.
 * A part's open surface bodies are not checked.
 */
import { beforeAll, describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { readStepBodies } from '../io/generated-import/stepBodies';
import { kernelTessellation } from './KernelTessellation';
import { loadDevelopedArcEvaluator } from './DevelopedArcCore';
import './CurvedSurfaceBuilders';
import { loadKernel } from '../kernelLoad';
import type { HalfEdgeMesh } from './HalfEdgeMesh';
import { meshOf } from './ModelTable';

const NIST = 'test-models/cases/files/public/nist';

beforeAll(async () => { await Promise.all([loadDevelopedArcEvaluator(), loadKernel()]); }, 60_000);

/** Rim points on a triangle edge no other triangle of the frame shares. */
function openPoints(mesh: HalfEdgeMesh): number {
    let lo = [Infinity, Infinity, Infinity], hi = [-Infinity, -Infinity, -Infinity];
    for (const v of mesh.vertices.values()) {
        const p = v.position;
        lo = [Math.min(lo[0], p.x), Math.min(lo[1], p.y), Math.min(lo[2], p.z)];
        hi = [Math.max(hi[0], p.x), Math.max(hi[1], p.y), Math.max(hi[2], p.z)];
    }
    const q = 1e-6 * Math.hypot(hi[0] - lo[0], hi[1] - lo[1], hi[2] - lo[2]);
    const frame = kernelTessellation(mesh).frame({ curvature: false, faceDebug: false });
    const edges = new Map<string, number>();
    for (const face of frame.faces) {
        const P = face.positions;
        const key = (i: number) => `${Math.round(P[3 * i] / q)}|${Math.round(P[3 * i + 1] / q)}|${Math.round(P[3 * i + 2] / q)}`;
        for (let t = 0; t < face.triangleVertexCount; t += 3) {
            for (let e = 0; e < 3; e++) {
                const a = key(t + e), b = key(t + (e + 1) % 3);
                if (a === b) continue;
                const k = a < b ? `${a}#${b}` : `${b}#${a}`;
                edges.set(k, (edges.get(k) ?? 0) + 1);
            }
        }
    }
    const open = new Set<string>();
    for (const [k, n] of edges) if (n === 1) for (const p of k.split('#')) open.add(p);
    return open.size;
}

describe('the viewport draws imported solids closed', () => {
    for (const part of ['nist_ctc_01_asme1_rd', 'nist_ctc_03_asme1_rc', 'nist_ftc_09_asme1_rd', 'nist_ftc_11_asme1_rb',
        // A trimmed fillet's cell line crosses its rim a hair from a vertex:
        // the face's outline point there must land on the rim.
        'nist_ftc_10_asme1_rb']) {
        it(part, async () => {
            const r = await readStepBodies(new Uint8Array(readFileSync(`${NIST}/${part}.stp`)));
            if (!r.ok) throw new Error(`${r.error.code}: ${r.error.message}`);
            let solids = 0;
            for (const { model } of r.bodies) {
                const mesh = meshOf(model);
                if ([...mesh.halfEdges.values()].some((h) => !h.face || !h.twin?.face)) continue;
                solids++;
                expect(openPoints(mesh)).toBe(0);
            }
            expect(solids).toBeGreaterThan(0);
        }, 300_000);
    }
});
