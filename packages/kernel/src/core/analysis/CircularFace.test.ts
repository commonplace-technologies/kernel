/**
 * ADR-134 S2 — one recognizer for "is this face a circular cylinder or
 * cone" (`circularFace`, on `circularRailPair`), read by Buildability and
 * by the unfold instead of a sampled re-derivation.
 *
 * The imported cone wall of `cone-frustum.step` is a full turn: its first
 * and last rulings coincide, so the sampled cone test (an apex estimated
 * from those two rulings) had nothing to go on, fell to the cylinder test,
 * failed it, and walked the strip: not exact, and its rails 0.17 % short
 * (chord sums at 32 samples). Read off the frame, it is an annular sector
 * with rails `|w|·r` long.
 */
import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { Vector3 } from '../math/linear';
import type { Face, HalfEdgeMesh } from '../half-edge/HalfEdgeMesh';
import type { ArcCurve } from '../half-edge/EdgeCurve';
import { HalfEdgeMesh as Mesh } from '../half-edge/HalfEdgeMesh';
import { readStep } from '../../../../kernel-step/src/stepApi';
import { buildClassOf } from './Buildability';
import { circularFace } from './CircularFace';
import { unfoldFace } from './Unfold';
import { meshOf } from '../half-edge/ModelTable';

async function circularFaces(path: string): Promise<{ mesh: HalfEdgeMesh; faces: Face[] }> {
    const r = await readStep(new Uint8Array(readFileSync(path)));
    if (!r.ok) throw new Error(`${path}: ${r.error.message}`);
    const mesh = meshOf(r.bodies[0].model);
    return { mesh, faces: [...mesh.faces.values()].filter((f) => circularFace(f) !== null) };
}

const MODELS = [
    'as1_pe_203.stp',
    'occt/assembly-xcaf.step',
    'occt/box-blind-hole.step',
    'occt/box-round-hole.step',
    'occt/cone-frustum.step',
    'occt/cone-point.step',
    'occt/cylinder-with-tessellation.step',
    'occt/cylinder.step',
];

describe('imported cylinders and cones, recognized off their rails', () => {
    for (const name of MODELS) {
        it(`${name}: every recognized face is developable and, if ruled, unrolls exactly`, async () => {
            const { mesh, faces } = await circularFaces(`test-models/import/step/${name}`);
            expect(faces.length).toBeGreaterThan(0);
            for (const f of faces) {
                expect(buildClassOf(mesh, f)).toBe('developable');
                if (f.surface.kind !== 'ruled') continue;
                const c = circularFace(f)!;
                const r = unfoldFace(f, 32)!;
                expect(r.exact).toBe(true);
                // The rails' lengths are the arcs', not chord sums.
                expect(Math.abs(r.railALength / (Math.abs(c.w) * c.rA) - 1)).toBeLessThan(1e-12);
                // Every ruling keeps its slant length.
                const slant = Math.hypot(c.rB - c.rA, c.zB - c.zA);
                for (const [a, b] of r.rulings) expect(Math.abs(a.distanceTo(b) / slant - 1)).toBeLessThan(1e-12);
            }
        }, 60_000);
    }

    it('cone-frustum: the full-turn cone wall is an annular sector of the cone\'s own radii', async () => {
        const { faces } = await circularFaces('test-models/import/step/occt/cone-frustum.step');
        const wall = faces.find((f) => f.surface.kind === 'ruled')!;
        const c = circularFace(wall)!;
        expect(c.full).toBe(true);
        const r = unfoldFace(wall, 32)!;
        const slant = Math.hypot(c.rB - c.rA, c.zB - c.zA);
        const RA = (c.rA * slant) / Math.abs(c.rB - c.rA);
        for (const p of r.railA2D) expect(Math.abs(p.length() / RA - 1)).toBeLessThan(1e-12);
        // Rail A's sector arc is its 3D circle's length: 2π·rA.
        const last = r.railA2D[r.railA2D.length - 1];
        expect(Math.abs((Math.atan2(last.y, last.x) * RA) / (2 * Math.PI * c.rA) - 1)).toBeLessThan(1e-12);
    }, 60_000);

    it('an oblique cylinder is not recognized and is not unrolled as exact', () => {
        const mesh = new Mesh();
        const rail = (c: Vector3) => {
            const arc: ArcCurve = {
                type: 'arc', center: c, normal: new Vector3(0, 0, 1), radius: 1,
                startAngle: Math.PI, sweepAngle: -Math.PI, refAxis: new Vector3(1, 0, 0),
            };
            return mesh.makeArcEdge(mesh.addVertex(c.clone().add(new Vector3(-1, 0, 0))), mesh.addVertex(c.clone().add(new Vector3(1, 0, 0))), arc, true);
        };
        const face = mesh.loftBetweenEdges(rail(new Vector3(0, 0, 0)), rail(new Vector3(1, 0, 2)).twin!)!;
        expect(circularFace(face)).toBeNull();
        expect(unfoldFace(face, 32)!.exact).toBe(false);
    });
});
