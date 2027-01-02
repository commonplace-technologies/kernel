// How far a stored arc or ellipse may reach at load (backport of the (#1897) cases).
import { describe, expect, it } from 'vitest';
import { Vector3 } from '../math/linear';
import { addCuboidShell } from './CuboidBuilder';
import { HalfEdgeMesh } from './HalfEdgeMesh';
import { writtenGeometryProblem } from './StoredGeometryCheck';

type Saved = { vertices: Array<{ position: unknown }>; halfEdges: Array<Record<string, unknown>>; faces: Array<Record<string, unknown>>; carriers?: unknown; curveGrids?: unknown };

function box(): Saved {
    const mesh = new HalfEdgeMesh();
    addCuboidShell(mesh, { min: new Vector3(0, 0, 0), max: new Vector3(2, 1, 1) });
    return JSON.parse(JSON.stringify(mesh.toJSON())) as Saved;
}

/** What the load check says of the box with `curve` on its first half-edge, or `null`. */
function curveProblem(curve: unknown, edit?: (doc: Saved) => void): string | null {
    const doc = box();
    doc.halfEdges[0].curve = curve;
    edit?.(doc);
    return writtenGeometryProblem(doc as unknown as Record<string, unknown>);
}

const arc = (fields: Record<string, unknown>) => ({ type: 'arc', center: [0, 0, 0], normal: [0, 0, 1], radius: 1, startAngle: 0, sweepAngle: 1, refAxis: [1, 0, 0], ...fields });
const HOLDS = /^The curve of half-edge \S+ holds (.+) where it needs a finite number in range\.$/;
const held = (problem: string | null) => problem?.match(HOLDS)?.[1] ?? problem;

describe('the load check: how far a stored arc or ellipse may reach', () => {
    // The kernel writes these: a plane nearly along a cylinder's axis cuts an ellipse millions of times the model's size across, of which an edge sweeps a sliver.
    const ellipse = (fields: Record<string, unknown>) => ({ type: 'ellipse', center: [1, 0, 0], axisU: [7.5e6, 0, 0], axisV: [0, 0.75, 0], startAngle: Math.PI / 2, sweepAngle: 6e-8, ...fields });

    it('loads a conic whose center and axes lie far out, when it starts within reach and is no longer than it', () => {
        expect(curveProblem(ellipse({}))).toBeNull();
        expect(curveProblem(arc({ center: [1 - 1e11, 0, 0], radius: 1e11, sweepAngle: 1e-11 }))).toBeNull();
    });

    it('refuses one longer than the reach, or starting past it', () => {
        expect(held(curveProblem(ellipse({ sweepAngle: 0.01 })))).toBe('7500000');
        expect(held(curveProblem(arc({ radius: 1e6 })))).toBe('1000000');
        expect(held(curveProblem(ellipse({ startAngle: 0 })))).toBe('7500001');
        expect(held(curveProblem(arc({ center: [0, 0, 0], radius: 1e11, sweepAngle: 1e-11 })))).toBe('100000000000');
    });

    it('holds its center and axes to a trillion', () => {
        expect(held(curveProblem(ellipse({ axisU: [1.1e12, 0, 0], sweepAngle: 1e-14 })))).toBe('1100000000000');
    });
});
