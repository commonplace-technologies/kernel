/**
 * Rule 8f reads a longer inner loop with a curved edge through its dense
 * boundary. A hole whose rim is scalloped round a smaller hole beside it
 * (NIST FTC 08: a pocket's outline curving round each bolt hole) has a
 * corner polygon that cuts each scallop at its chord, so the smaller
 * hole tested "inside" it and the part's face was refused.
 */
import { describe, expect, it } from 'vitest';
import { Vector3 } from '../math/linear';
import { HalfEdgeMesh } from './HalfEdgeMesh';
import { buildBrepShell, isBrepShellRefusal, type BrepShellSpec } from './BrepShellBuilder';
import { validateMesh } from './MeshValidator';
import { normalizeArcBasis, type EdgeCurve } from './EdgeCurve';

const Z = new Vector3(0, 0, 1);
const arc = (cx: number, cy: number, radius: number, normal: Vector3, refAxis: Vector3, startAngle: number, sweepAngle: number): EdgeCurve =>
    normalizeArcBasis({ type: 'arc', center: new Vector3(cx, cy, 0), radius, normal, refAxis, startAngle, sweepAngle });

/** A square sheet with a hole whose top edge is scalloped down round a circular hole of radius `r` at (0, 0.5). */
function sheet(r: number): BrepShellSpec {
    const p = (x: number, y: number) => new Vector3(x, y, 0);
    const vertices = [
        p(-10, -10), p(10, -10), p(10, 10), p(-10, 10), // 0–3 outer
        p(-6, 0), p(-2, 0), p(2, 0), p(6, 0), p(6, -6), p(-6, -6), // 4–9 the scalloped hole
        p(r, 0.5), p(-r, 0.5), // 10–11 the circle
    ];
    const edges = [
        { from: 0, to: 1 }, { from: 1, to: 2 }, { from: 2, to: 3 }, { from: 3, to: 0 },
        // Clockwise: along the top (the scallop dipping to y = −2), down the right, back along the bottom.
        { from: 4, to: 5 },
        { from: 5, to: 6, curve: arc(0, 0, 2, Z, new Vector3(-1, 0, 0), 0, Math.PI) },
        { from: 6, to: 7 }, { from: 7, to: 8 }, { from: 8, to: 9 }, { from: 9, to: 4 },
        // Clockwise about +z: two half circles.
        { from: 10, to: 11, curve: arc(0, 0.5, r, Z.clone().negate(), new Vector3(1, 0, 0), 0, Math.PI) },
        { from: 11, to: 10, curve: arc(0, 0.5, r, Z.clone().negate(), new Vector3(1, 0, 0), Math.PI, Math.PI) },
    ];
    const use = (edge: number) => ({ edge, reversed: false });
    return {
        vertices, edges,
        faces: [{ surface: { kind: 'planar' }, loops: [[0, 1, 2, 3].map(use), [4, 5, 6, 7, 8, 9].map(use), [10, 11].map(use)] }],
    };
}

function errorsOf(spec: BrepShellSpec): string[] {
    const mesh = new HalfEdgeMesh();
    const r = buildBrepShell(mesh, spec);
    if (isBrepShellRefusal(r)) throw new Error(r.detail);
    return validateMesh(mesh, '+1', { expectClosed: false });
}

describe('rule 8f: a short loop beside a scalloped hole', () => {
    it('a circle in the scallop, below the hole rim\'s chord, is not inside the hole', () => {
        expect(errorsOf(sheet(1))).toEqual([]);
    });

    it('a circle that reaches across the scallop into the hole still overlaps it', () => {
        expect(errorsOf(sheet(2.5)).some((e) => /short curved loop\) overlaps innerLoops/.test(e))).toBe(true);
    });
});
