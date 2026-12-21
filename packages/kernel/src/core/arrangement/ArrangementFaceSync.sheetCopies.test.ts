/**
 * ADR-110 phase 4 — the drawn chain `sketchDrawSegment` returns after a
 * draw closes a sheet on a box's edges, when the joins merged the sheet's
 * copies of the box's vertices back into them (`closingSheet`). Found by
 * the tool fuzzer (`rectangle-touching-box-vertex-ring`).
 *
 * A rectangle in the plane of a box's top, over one corner of the top
 * face, drawn side by side: the last side runs across the top face (it
 * divides it), and the part outside the top face closes as a flange
 * joined onto the two top edges at that corner. The chain read the last
 * side's ends through the sheet's copies, which the joins had deleted,
 * and walked a deleted vertex's ring (`VertexRingCorruption`). A copy the
 * join merged away is the box's own vertex. Three frames turned about Z.
 */
import { describe, expect, it } from 'vitest';
import { Vector3 } from '../math/linear';
import { HalfEdgeMesh } from '../half-edge/HalfEdgeMesh';
import { addOrientedCuboidShell } from '../half-edge/CuboidBuilder';
import { validateMesh } from '../half-edge/MeshValidator';
import { sketchDrawSegment } from './ArrangementFaceSync';
import { resolveDrawVertex } from '../controller/DrawCommit';

interface Frame { o: Vector3; u: Vector3; v: Vector3; s: number }

function aboutZ(o: Vector3, deg: number, s: number): Frame {
    const a = (deg * Math.PI) / 180;
    return { o, u: new Vector3(Math.cos(a), Math.sin(a), 0), v: new Vector3(-Math.sin(a), Math.cos(a), 0), s };
}

const FRAMES: Record<string, Frame> = {
    'axis-aligned': aboutZ(new Vector3(), 0, 1),
    'turned 35° about Z, off the origin': aboutZ(new Vector3(-6, 3.5, 0), 35, 1),
    'building scale, turned 110° about Z, off the origin': aboutZ(new Vector3(1375, -622.5, 0), 110, 30),
};

const at = (f: Frame, x: number, y: number, z: number): Vector3 =>
    f.o.clone().addScaledVector(f.u, x * f.s).addScaledVector(f.v, y * f.s).add(new Vector3(0, 0, z * f.s));

const RULES = { checkLoopMembership: true, checkFaceLiveness: true, checkRotationRing: true, checkRadialRing: true } as const;

for (const [name, f] of Object.entries(FRAMES)) {
    describe(name, () => {
        it('a rectangle over a corner of the top face divides it and closes a flange beside it', () => {
            const mesh = new HalfEdgeMesh();
            // A box turned 45°: its top face's corner at x = √2 points along +x.
            const r = Math.SQRT2;
            addOrientedCuboidShell(mesh, [at(f, r, 0, 0), at(f, 0, r, 0), at(f, -r, 0, 0), at(f, 0, -r, 0)], 2 * f.s);
            const c = [at(f, 1, 1, 2), at(f, 3, 1, 2), at(f, 3, -1, 2), at(f, 1, -1, 2)];
            let last: ReturnType<typeof sketchDrawSegment> = [];
            for (let i = 0; i < 4; i++) {
                const a = resolveDrawVertex(mesh, c[i]);
                const b = resolveDrawVertex(mesh, c[(i + 1) % 4]);
                last = sketchDrawSegment(mesh, a, b);
            }
            // The top face divided, and the flange: 6 + 1 + 1.
            expect(mesh.faces.size).toBe(8);
            // The chain returned is live half-edges of the mesh.
            expect(last.length).toBeGreaterThan(0);
            for (const h of last) expect(mesh.halfEdges.get(h.id)).toBe(h);
            expect(validateMesh(mesh, undefined, RULES)).toEqual([]);
        });
    });
}
