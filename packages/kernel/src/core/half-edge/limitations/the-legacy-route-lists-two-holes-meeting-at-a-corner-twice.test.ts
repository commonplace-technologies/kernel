// Regression for docs/limitations/retired/the-legacy-route-lists-two-holes-meeting-at-a-corner-twice.md
import { describe, it, expect } from 'vitest';
import { Matrix4, Vector3 } from '../../math/linear';
import { HalfEdgeMesh, type HalfEdge } from '../HalfEdgeMesh';
import { validateMesh } from '../MeshValidator';
import { sketchDrawSegment } from '../../arrangement/ArrangementFaceSync';

const TILT = new Matrix4().makeRotationAxis(new Vector3(0.36, -0.58, 0.73).normalize(), 0.71);
const FRAMES: { name: string; m: Matrix4; k: number }[] = [
    { name: 'axis-aligned', m: new Matrix4(), k: 1 },
    { name: 'rotated, off-origin', m: new Matrix4().makeTranslation(13.5, -7.25, 4.75).multiply(TILT), k: 1 },
    {
        name: 'building scale, tilted, off-origin',
        m: new Matrix4().makeTranslation(1350, -725, 475).multiply(TILT).multiply(new Matrix4().makeScale(40, 40, 40)),
        k: 40,
    },
];

/** A square face with two triangles drawn inside it, meeting at its center. */
function twoTrianglesMeetingAtAPoint(frame: (typeof FRAMES)[number], route: 'legacy' | 'arrangement') {
    const m = new HalfEdgeMesh();
    const v = (x: number, y: number) => {
        const p = new Vector3(x, y, 0).applyMatrix4(frame.m);
        return m.findVertexAt(p, 1e-6 * frame.k) ?? m.addVertex(p);
    };
    const ring = (ps: [number, number][]) => {
        for (let i = 0; i < ps.length; i++) {
            const [a, b] = [v(...ps[i]), v(...ps[(i + 1) % ps.length])];
            if (route === 'legacy') sketchDrawSegment(m, a, b);
            else sketchDrawSegment(m, a, b);
        }
    };
    ring([[0, 0], [4, 0], [4, 4], [0, 4]]);
    ring([[2, 2], [1, 1], [1, 3]]);
    ring([[2, 2], [3, 3], [3, 1]]);
    const host = [...m.faces.values()].find((f) => f.innerLoops.length > 0)!;
    return { m, host };
}

const cycleOf = (root: HalfEdge) => {
    const out = new Set<HalfEdge>();
    let h: HalfEdge = root;
    do { out.add(h); h = h.next!; } while (h !== root && out.size < 100);
    return out;
};

describe('regression: the legacy route lists two holes meeting at a corner twice (found 2026-10-18, retired 2026-10-25)', () => {
    for (const frame of FRAMES) {
        it(`legacy: one root on the ring through the corner, and every rule passes it — ${frame.name}`, () => {
            const { m, host } = twoTrianglesMeetingAtAPoint(frame, 'legacy');
            expect(m.faces.size).toBe(3);
            expect(host.innerLoops).toHaveLength(1);
            expect(cycleOf(host.innerLoops[0]).size).toBe(6);
            expect(validateMesh(m)).toEqual([]);
        });

        it(`arrangement: one root — ${frame.name}`, () => {
            const { m, host } = twoTrianglesMeetingAtAPoint(frame, 'arrangement');
            expect(m.faces.size).toBe(3);
            expect(host.innerLoops).toHaveLength(1);
            expect(validateMesh(m)).toEqual([]);
        });

        it(`CLOSED 2026-10-25: legacy lists the ring once — ${frame.name}`, () => {
            expect(twoTrianglesMeetingAtAPoint(frame, 'legacy').host.innerLoops).toHaveLength(1);
        });
    }
});
