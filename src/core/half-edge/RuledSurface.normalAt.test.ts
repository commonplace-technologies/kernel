/**
 * ADR-026 Phase 2(a-curved) — `RuledSurface.normalAt` unit tests.
 *
 * `normalAt(mesh, face, u, v)` returns the true outward unit surface
 * normal of a ruled face at parameter `(u, v)`, computed analytically
 * as `normalize(∂S/∂u × ∂S/∂v)` over the bilinear ruled blend
 * `S(u, v) = (1 − v)·A(u) + v·B(1 − u)`.
 *
 * The two anchor cases:
 *
 *  1. **Monogon-cylinder side face** (genuinely curved, arc rails). The
 *     normal must be RADIAL (perpendicular to the +Z axis), unit-length,
 *     OUTWARD-pointing, and ROTATE with `u` (curvature-following) while
 *     being INDEPENDENT of `v` (a cylinder's straight axis-parallel
 *     ruling has a constant normal along each ruling).
 *
 *  2. **Planar ruled face** (cuboid side wall — straight rails, coplanar
 *     corners). The normal must equal the face's corner Newell normal at
 *     EVERY `(u, v)` — so the planar sub-region-bump fast path stays
 *     geometrically identical whether it uses the single Newell normal
 *     or `normalAt`.
 */
import { describe, it, expect } from 'vitest';
import { Vector3 } from '../math/linear';
import { HalfEdgeMesh, type Face } from './HalfEdgeMesh';
import { addCuboidShell, closeBottomFromNullFaceLoop } from './CuboidBuilder';
import { normalAt } from './RuledSurface';
import { sampleHalfEdgeAtParameters } from './EdgeTessellation';
import { validateMesh } from './MeshValidator';

/**
 * Build a closed monogon cylinder via `makeCircleEdge` + `extrudeFace`,
 * axis +Z, base disk at z=0. Returns the mesh and its single ruled side
 * face (the 4-half-edge wrap-around: 2 arc rails + 2 line rulings).
 * Mirrors the `buildCylinder` helper in `CylinderInnerLoop.test.ts`.
 */
function buildCylinder(radius: number, height: number): {
    mesh: HalfEdgeMesh;
    sideFace: Face;
} {
    const mesh = new HalfEdgeMesh();
    const { face: disk } = mesh.makeCircleEdge(
        new Vector3(0, 0, 0),
        radius,
        new Vector3(0, 0, 1),
    );
    const baseOuterTwin = disk.outerLoop!.twin!;
    mesh.extrudeFace(disk, height);
    closeBottomFromNullFaceLoop(mesh, baseOuterTwin);

    let sideFace: Face | null = null;
    for (const f of mesh.faces.values()) {
        let edgeCount = 0;
        let h = f.outerLoop!;
        const start = h;
        do {
            edgeCount++;
            h = h.next!;
            if (edgeCount > 20) break;
        } while (h !== start);
        if (edgeCount === 4 && f.surface.kind === 'ruled') sideFace = f;
    }
    if (!sideFace) throw new Error('buildCylinder: no ruled side face');
    return { mesh, sideFace };
}

/** Corner Newell normal of a face's outer loop, normalized. */
function cornerNewell(mesh: HalfEdgeMesh, face: Face): Vector3 {
    const verts = mesh.getFaceVertices(face);
    const n = new Vector3();
    for (let i = 0; i < verts.length; i++) {
        const a = verts[i].position;
        const b = verts[(i + 1) % verts.length].position;
        n.x += (a.y - b.y) * (a.z + b.z);
        n.y += (a.z - b.z) * (a.x + b.x);
        n.z += (a.x - b.x) * (a.y + b.y);
    }
    return n.normalize();
}

describe('RuledSurface.normalAt — curved (monogon cylinder side face)', () => {
    it('is unit-length, radial (z≈0), and outward at several (u, v)', () => {
        const { mesh, sideFace } = buildCylinder(1, 2);
        expect(validateMesh(mesh)).toEqual([]);
        const s = sideFace.surface;
        if (s.kind !== 'ruled') throw new Error('side face not ruled');

        for (const u of [0.1, 0.25, 0.5, 0.75, 0.9]) {
            for (const v of [0.2, 0.5, 0.8]) {
                const n = normalAt(mesh, sideFace, u, v);

                // Unit length.
                expect(n.length()).toBeCloseTo(1, 6);

                // Radial: the cylinder axis is +Z, so the surface normal
                // is perpendicular to Z.
                expect(Math.abs(n.z)).toBeLessThan(1e-6);

                // Outward: the surface point at this u is at radius 1 from
                // the axis; the normal's xy direction must match the
                // surface point's radial direction (dot ≈ +1).
                const surfPt = sampleHalfEdgeAtParameters(s.railA, [u])[0];
                const radialOut = new Vector3(surfPt.x, surfPt.y, 0).normalize();
                expect(n.dot(radialOut)).toBeGreaterThan(0.999);
            }
        }
    });

    it('is independent of v along each ruling (cylinder ruling is axis-parallel)', () => {
        const { mesh, sideFace } = buildCylinder(1, 2);
        for (const u of [0.15, 0.4, 0.65, 0.95]) {
            const nLo = normalAt(mesh, sideFace, u, 0.1);
            const nHi = normalAt(mesh, sideFace, u, 0.9);
            // Same direction within tolerance.
            expect(nLo.dot(nHi)).toBeGreaterThan(0.9999);
        }
    });

    it('rotates with u (curvature-following): normals at distinct u differ', () => {
        const { mesh, sideFace } = buildCylinder(1, 2);
        const n0 = normalAt(mesh, sideFace, 0.0, 0.5);
        const nQ = normalAt(mesh, sideFace, 0.25, 0.5);
        const nH = normalAt(mesh, sideFace, 0.5, 0.5);
        // A quarter turn around the cylinder rotates the radial normal
        // by ~90°, so consecutive samples are far from parallel.
        expect(Math.abs(n0.dot(nQ))).toBeLessThan(0.5);
        expect(Math.abs(nQ.dot(nH))).toBeLessThan(0.5);
    });

    it('larger-radius cylinder is still radial + outward', () => {
        const { mesh, sideFace } = buildCylinder(7.5, 3);
        const s = sideFace.surface;
        if (s.kind !== 'ruled') throw new Error('side face not ruled');
        for (const u of [0.2, 0.55, 0.8]) {
            const n = normalAt(mesh, sideFace, u, 0.5);
            expect(n.length()).toBeCloseTo(1, 6);
            expect(Math.abs(n.z)).toBeLessThan(1e-6);
            const surfPt = sampleHalfEdgeAtParameters(s.railA, [u])[0];
            const radialOut = new Vector3(surfPt.x, surfPt.y, 0).normalize();
            expect(n.dot(radialOut)).toBeGreaterThan(0.999);
        }
    });
});

describe('RuledSurface.normalAt — planar ruled face (cuboid side wall)', () => {
    it('equals the corner Newell normal at every (u, v)', () => {
        const mesh = new HalfEdgeMesh();
        addCuboidShell(mesh, { min: new Vector3(0, 0, 0), max: new Vector3(4, 6, 5) });

        // Every cuboid side wall is a ruled quad (ADR-003). Exercise all
        // ruled faces — each must return its own Newell normal uniformly.
        const ruledFaces = [...mesh.faces.values()].filter(
            (f) => f.surface.kind === 'ruled',
        );
        expect(ruledFaces.length).toBeGreaterThan(0);

        for (const face of ruledFaces) {
            const newell = cornerNewell(mesh, face);
            for (const u of [0.1, 0.5, 0.9]) {
                for (const v of [0.1, 0.5, 0.9]) {
                    const n = normalAt(mesh, face, u, v);
                    expect(n.length()).toBeCloseTo(1, 6);
                    // Exact equality with the outward Newell normal.
                    expect(n.dot(newell)).toBeGreaterThan(0.99999);
                }
            }
        }
    });

    it('returns a zero vector for a non-ruled (planar-descriptor) face', () => {
        // A `makeCircleEdge` disk is a `planar` monogon — no rails — so
        // `normalAt` has nothing to evaluate and returns the zero vector
        // (the documented "no normal available" sentinel).
        const mesh = new HalfEdgeMesh();
        const { face: disk } = mesh.makeCircleEdge(
            new Vector3(0, 0, 0),
            2,
            new Vector3(0, 0, 1),
        );
        expect(disk.surface.kind).toBe('planar');
        const n = normalAt(mesh, disk, 0.5, 0.5);
        expect(n.lengthSq()).toBe(0);
    });

    it('is the bilinear patch normal inside a twisted face whose rails differ in length', () => {
        // Fuzz hunt bucket e371f566fe, second cause: the derivative along
        // the rails was each rail's unit tangent, so inside a face whose
        // rails differ in length the normal tilted (0.012 rad on a loft
        // wall), and a Skin laid over that wall read as leaving its edge at
        // another angle.
        const mesh = new HalfEdgeMesh();
        const p00 = new Vector3(0, 0, 0), p10 = new Vector3(1, 0, 0);
        const q0 = new Vector3(0, 1, 1), q1 = new Vector3(2.5, 2, 1);
        const { edge: railA } = mesh.makeEdgeVertex(mesh.addVertex(p00), p10);
        const { edge: railB } = mesh.makeEdgeVertex(mesh.addVertex(q1), q0);
        const face = mesh.loftBetweenEdges(railA.face === null ? railA : railA.twin!, railB.face === null ? railB : railB.twin!);
        expect(face?.surface.kind).toBe('ruled');
        // S(s, t) = (1 − t)·lerp(p00, p10, s) + t·lerp(q0, q1, s).
        const bilinear = (s: number, t: number): Vector3 => {
            const su = p10.clone().sub(p00).multiplyScalar(1 - t).add(q1.clone().sub(q0).multiplyScalar(t));
            const sv = q0.clone().lerp(q1, s).sub(p00.clone().lerp(p10, s));
            return su.cross(sv).normalize();
        };
        for (const u of [0.2, 0.5, 0.8]) {
            for (const v of [0.25, 0.5, 0.75]) {
                // The face's (u, v) is (s, t) when rail A is the p00 → p10 side.
                const n = normalAt(mesh, face!, u, v);
                const s = face!.surface.kind === 'ruled' && face!.surface.railA.vertex.position.equals(p10) ? u : 1 - u;
                expect(Math.abs(n.dot(bilinear(s, v)))).toBeGreaterThan(1 - 1e-12);
            }
        }
    });
});
