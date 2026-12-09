/**
 * ADR-108 K3 — a face with an edge lying in another face's plane meets
 * that face along the edge, in every frame.
 *
 * A flat sheet S (the rectangle [0, 4] × [0, 3] of a frame's plane) and a
 * flat quad F standing on an edge E of its own that lies in S's plane,
 * leaning `φ` from S. The faces meet along E clipped to S. Solved both
 * ways round: with S first, S's plane cuts F exactly along F's boundary
 * edge E (`PlaneFaceIntersection.solvePlanar`); with F first, the line in
 * S is clipped to F, along F's edge (`FaceFaceIntersection.solveFlat`).
 * Before the fix both clips read which side of E the line's last bit fell
 * on, so off the axes the curve came back short, in pieces, or not at all.
 *
 * E through S's middle at angles `ψ`, short (inside S) and long (across
 * S's outline), `φ` from 20° to 160°, in three frames.
 */
import { describe, expect, it } from 'vitest';
import { Vector3 } from './linear';
import { HalfEdgeMesh } from '../half-edge/HalfEdgeMesh';
import { RADIAL_FRAMES, addQuadSheet, at, type RadialFrame } from '../half-edge/RadialFixtures.testutil';
import { faceFaceCurvesNow } from './FaceFaceIntersection';

const DEG = Math.PI / 180;

/** The stretch of the line `c + s·d`, `s ∈ [−L, L]`, inside [0, 4] × [0, 3] (Liang–Barsky). */
function clipped(c: [number, number], d: [number, number], L: number): [[number, number], [number, number]] {
    let lo = -L, hi = L;
    for (const [p, q] of [[-d[0], c[0]], [d[0], 4 - c[0]], [-d[1], c[1]], [d[1], 3 - c[1]]]) {
        if (p === 0) continue;
        const r = q / p;
        if (p < 0) lo = Math.max(lo, r); else hi = Math.min(hi, r);
    }
    return [[c[0] + lo * d[0], c[1] + lo * d[1]], [c[0] + hi * d[0], c[1] + hi * d[1]]];
}

function build(f: RadialFrame, psi: number, L: number, phi: number) {
    const mesh = new HalfEdgeMesh();
    const S = addQuadSheet(mesh, [at(f, 0, 0, 0), at(f, 4, 0, 0), at(f, 4, 3, 0), at(f, 0, 3, 0)]).face;
    const c: [number, number] = [2, 1.5];
    const d: [number, number] = [Math.cos(psi), Math.sin(psi)];
    const m: [number, number] = [-d[1], d[0]];
    const k = [Math.cos(phi) * m[0], Math.cos(phi) * m[1], Math.sin(phi)];
    const h = 1.3;
    const P: [number, number] = [c[0] - L * d[0], c[1] - L * d[1]];
    const Q: [number, number] = [c[0] + L * d[0], c[1] + L * d[1]];
    const F = addQuadSheet(mesh, [
        at(f, P[0], P[1], 0), at(f, Q[0], Q[1], 0),
        at(f, Q[0] + h * k[0], Q[1] + h * k[1], h * k[2]), at(f, P[0] + h * k[0], P[1] + h * k[1], h * k[2]),
    ]).face;
    const [e0, e1] = clipped(c, d, L);
    return { mesh, S, F, ends: [at(f, e0[0], e0[1], 0), at(f, e1[0], e1[1], 0)] as [Vector3, Vector3] };
}

const CELLS: Array<{ psi: number; L: number; phi: number }> = [];
for (const psi of [0, 17, 45, 73, 120]) {
    for (const L of [1, 3]) {
        for (const phi of [20, 45, 90, 135, 160]) CELLS.push({ psi: psi * DEG, L, phi: phi * DEG });
    }
}
const label = (c: { psi: number; L: number; phi: number }): string =>
    `ψ ${Math.round(c.psi / DEG)}°, ${c.L === 1 ? 'inside' : 'across the outline'}, φ ${Math.round(c.phi / DEG)}°`;

for (const [name, f] of Object.entries(RADIAL_FRAMES)) {
    describe(`a face meets a sheet along its edge in the sheet's plane (${name})`, () => {
        for (const order of ['sheet first', 'standing face first'] as const) {
            it.each(CELLS.map((c) => [label(c), c] as const))(`${order}: %s`, (_l, c) => {
                const { mesh, S, F, ends } = build(f, c.psi, c.L, c.phi);
                const r = order === 'sheet first' ? faceFaceCurvesNow(S, F, { faces: mesh.faces }) : faceFaceCurvesNow(F, S, { faces: mesh.faces });
                expect(r.kind).toBe('intersection');
                if (r.kind !== 'intersection') return;
                expect(r.curves.length).toBe(1);
                const a = r.curves[0].point(0), b = r.curves[0].point(1);
                const tol = 1e-9 * f.s;
                const fwd = a.distanceTo(ends[0]) + b.distanceTo(ends[1]);
                const rev = a.distanceTo(ends[1]) + b.distanceTo(ends[0]);
                expect(Math.min(fwd, rev)).toBeLessThan(tol * 100);
            });
        }
    });
}
