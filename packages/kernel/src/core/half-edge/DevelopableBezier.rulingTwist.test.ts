/**
 * The Lang–Röschel ladder (every control quad planar) does not make a
 * (1, 3) patch developable: its rulings can still twist. These pin the
 * twist check that closes that hole, at every place that decides the
 * `developable-bezier` kind: the check itself, the face builder, the
 * Developable Brush preview, the validator and a document saved before.
 */
import { describe, it, expect } from 'vitest';
import { Vector3 } from '../math/linear';
import { HalfEdgeMesh } from './HalfEdgeMesh';
import type { BezierCurve } from './EdgeCurve';
import { isLangRoschelDevelopable } from '../math/BezierMath';
import { brushResidual, isDevelopableRailPair, ladderRatios, rulingResidual } from '../math/DevelopabilityResidual';
import { rulingTwistRatio } from '../math/RulingTwist';
import { validateMesh } from './MeshValidator';
import { railViewOf } from './RailHostViewBuild';

type Controls = [Vector3, Vector3, Vector3, Vector3];
const v = (x: number, y: number, z: number): Vector3 => new Vector3(x, y, z);
const cubic = (controls: Controls): BezierCurve => ({ type: 'bezier-cubic', controls });

const RAIL_A: Controls = [v(0.346, 0.822, 0.33), v(-1.303, 0.905, 0.446), v(-0.537, 0.581, 0.365), v(0.294, 0.028, 0.547)];

/**
 * `B_{j+1} = A_j + a_j(A_{j+1} − A_j) + b_j(B_j − A_j)`: B_{j+1} lies in the
 * plane of A_j, A_{j+1}, B_j, so every control quad is planar whatever the
 * `(a_j, b_j)`. Constant `(a, b)` is developable; varying ones, in general,
 * are not.
 */
function ladderPartner(a: Controls, b0: Vector3, ab: readonly (readonly [number, number])[]): Controls {
    const b: Vector3[] = [b0];
    for (let j = 0; j < 3; j++) {
        const [s, t] = ab[j];
        b.push(a[j].clone()
            .addScaledVector(a[j + 1].clone().sub(a[j]), s)
            .addScaledVector(b[j].clone().sub(a[j]), t));
    }
    return b as Controls;
}

const B0 = v(-0.391, 0.659, -0.152);
const TWISTED = ladderPartner(RAIL_A, B0, [[-0.67, 0.4], [1.3, -0.8], [0.5, 1.2]]);
const CONSTANT = ladderPartner(RAIL_A, B0, [[0.7, 1.1], [0.7, 1.1], [0.7, 1.1]]);

function maxResidual(a: Controls, b: Controls): number {
    let worst = 0;
    for (let i = 0; i <= 40; i++) worst = Math.max(worst, rulingResidual(cubic(a), cubic(b), i / 40));
    return worst;
}

/** Two wire rails, rail B walked P3 → P0 as the developable-bezier loop wants. */
function railMesh(a: Controls, b: Controls) {
    const mesh = new HalfEdgeMesh();
    const railA = mesh.makeBezierEdge(mesh.addVertex(a[0].clone()), mesh.addVertex(a[3].clone()), cubic(a));
    const railB = mesh.makeBezierEdge(mesh.addVertex(b[3].clone()), mesh.addVertex(b[0].clone()), cubic(b));
    return { mesh, railA, railB };
}

describe('ruling twist: the ladder is not sufficient', () => {
    it('the twisted pair passes the ladder yet its rulings twist', () => {
        const ladder = ladderRatios(cubic(RAIL_A), cubic(TWISTED))!;
        expect(Math.max(...ladder)).toBeLessThan(1e-12);
        expect(maxResidual(RAIL_A, TWISTED)).toBeGreaterThan(0.9);
    });

    it('the twist ratio is zero on developables and large on the twisted pair', () => {
        expect(rulingTwistRatio(RAIL_A, TWISTED)).toBeGreaterThan(1e-3);
        expect(maxResidual(RAIL_A, CONSTANT)).toBeLessThan(1e-12);
        expect(rulingTwistRatio(RAIL_A, CONSTANT)).toBeLessThan(1e-14);
        const apex = v(1, 2, 3);
        const cone = RAIL_A.map((p) => apex.clone().lerp(p, 0.4)) as Controls;
        expect(rulingTwistRatio(RAIL_A, cone)).toBeLessThan(1e-14);
        const cylinder = RAIL_A.map((p) => p.clone().add(v(0, 0, 1))) as Controls;
        expect(rulingTwistRatio(RAIL_A, cylinder)).toBeLessThan(1e-14);
        // Rational rails with proportional weights over a cone: still exact.
        expect(rulingTwistRatio(RAIL_A, cone, [1, 2, 0.5, 1], [3, 6, 1.5, 3])).toBeLessThan(1e-14);
    });

    it('a tangent developable has no twist although its middle quad bends', () => {
        // B = A + λ·A' (A' degree-elevated to a cubic): rulings along the
        // tangents of a twisted cubic. The middle quad is not planar, so
        // the ladder's middle rung is a kernel admission rule, not a
        // condition of developability.
        const [p0, p1, p2, p3] = RAIL_A;
        const a = p1.clone().sub(p0), b = p2.clone().sub(p1), c = p3.clone().sub(p2);
        const d = [a.clone().multiplyScalar(3), a.clone().addScaledVector(b, 2), b.clone().multiplyScalar(2).add(c), c.clone().multiplyScalar(3)];
        const tangent = RAIL_A.map((p, k) => p.clone().addScaledVector(d[k], 0.3)) as Controls;
        expect(ladderRatios(cubic(RAIL_A), cubic(tangent))![1]).toBeGreaterThan(1e-2);
        expect(rulingTwistRatio(RAIL_A, tangent)).toBeLessThan(1e-14);
    });

    it('isLangRoschelDevelopable refuses the twisted pair and keeps the constant-step one', () => {
        const twisted = railMesh(RAIL_A, TWISTED);
        const verdict = isLangRoschelDevelopable(twisted.railA, twisted.railB);
        expect(verdict.ok).toBe(false);
        expect(verdict.reason).toMatch(/rulings twist/);
        const steady = railMesh(RAIL_A, CONSTANT);
        expect(isLangRoschelDevelopable(steady.railA, steady.railB).ok).toBe(true);
    });

    it('the face builder refuses the twisted pair', () => {
        const { mesh, railA, railB } = railMesh(RAIL_A, TWISTED);
        expect(mesh.makeDevelopableBezierFace(railA, railB)).toBeNull();
    });

    it('the Developable Brush preview agrees with the commit', () => {
        expect(isDevelopableRailPair(cubic(RAIL_A), cubic(TWISTED))).toBe(false);
        expect(brushResidual(cubic(RAIL_A), cubic(TWISTED), 8).developable).toBe(false);
        expect(isDevelopableRailPair(cubic(RAIL_A), cubic(CONSTANT))).toBe(true);
    });

    it('a twisted face saved as developable-bezier loads as ruled, and the validator flags the claim', () => {
        const { mesh, railA, railB } = railMesh(RAIL_A, TWISTED);
        const face = mesh.loftBetweenEdges(railA, railB);
        expect(face).not.toBeNull();
        expect(face!.surface.kind).toBe('ruled');
        if (face!.surface.kind !== 'ruled') return;
        // A document written before the twist check.
        face!.surface = { kind: 'developable-bezier', railA: face!.surface.railA, railB: face!.surface.railB };
        expect(validateMesh(mesh).some((e) => e.includes('rulings twist'))).toBe(true);
        const restored = new HalfEdgeMesh();
        restored.fromJSON(mesh.toJSON());
        const kinds = [...restored.faces.values()].map((f) => f.surface.kind);
        expect(kinds).toEqual(['ruled']);
        expect(validateMesh(restored).filter((e) => e.includes('developable-bezier'))).toEqual([]);
    });

    it('a trimmed-rail face whose source claim is developable-bezier keeps it only if its rails do not twist', () => {
        for (const [partner, kind] of [[TWISTED, 'ruled'], [CONSTANT, 'developable-bezier']] as const) {
            const { mesh, railA, railB } = railMesh(RAIL_A, partner);
            const face = mesh.loftBetweenEdges(railA, railB)!;
            face.surface = { kind: 'trimmed-rail', rails: { railA: cubic(RAIL_A), railB: cubic(partner) }, sourceKind: 'developable-bezier' };
            // The rail view the kernel's readers use.
            expect(railViewOf(face)?.surface.kind).toBe(kind);
            // And the claim as a document carries it.
            const restored = new HalfEdgeMesh();
            restored.fromJSON(mesh.toJSON());
            const s = [...restored.faces.values()][0].surface;
            expect(s.kind === 'trimmed-rail' ? s.sourceKind : null).toBe(kind);
        }
    });
});
