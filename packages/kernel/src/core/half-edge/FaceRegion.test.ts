import { describe, it, expect } from 'vitest';
import { Vector3 } from '../math/linear';
import { HalfEdgeMesh } from './HalfEdgeMesh';
import { isDetachedWire } from './VertexRing';
import { wireInFaceAt } from './FaceRegion';
import { resolveDrawVertex } from '../controller/DrawCommit';
import { sketchDrawSegment } from '../arrangement/ArrangementFaceSync';

type P = [number, number, number];

describe('FaceRegion — a wire at a tip of wires inside a flat face', () => {
    // The tip of a slit drawn into a floor holds only wires. One lying in
    // the floor is the floor's (its component meets the floor's loop);
    // one standing up from the tip leaves the floor's plane and is not,
    // or a face's region walks up it (ADR-080 W19b, census seq 455).
    const frames: Array<[string, (p: P) => Vector3]> = [
        ['axis-aligned', (p) => new Vector3(...p)],
        ['tilted, off the origin', (p) => new Vector3(...p).applyAxisAngle(new Vector3(1, 2, 0.5).normalize(), 0.7).add(new Vector3(3.1, -2.2, 1.7))],
    ];
    for (const [name, at] of frames) {
        it(`${name}: the wire in the floor is in it, the wire standing up is not`, () => {
            const m = new HalfEdgeMesh();
            const c = ([[0, 0, 0], [4, 0, 0], [4, 4, 0], [0, 4, 0]] as P[]).map((p) => resolveDrawVertex(m, at(p)));
            for (let i = 0; i < 4; i++) sketchDrawSegment(m, c[i], c[(i + 1) % 4]);
            expect(m.faces.size).toBe(1);
            const floor = [...m.faces.values()][0];
            const tip = resolveDrawVertex(m, at([1, 1.5, 0]));
            sketchDrawSegment(m, c[0], tip);
            const flat = resolveDrawVertex(m, at([2, 1.5, 0]));
            sketchDrawSegment(m, tip, flat);
            const up = resolveDrawVertex(m, at([1.3, 1.2, 3]));
            sketchDrawSegment(m, tip, up);
            const inFloor = m.findHalfEdge(tip, flat)!;
            const standing = m.findHalfEdge(tip, up)!;
            expect(isDetachedWire(inFloor) && isDetachedWire(standing)).toBe(true);
            expect(wireInFaceAt(m, inFloor, floor)).toBe(true);
            expect(wireInFaceAt(m, standing, floor)).toBe(false);
        });
    }
});
