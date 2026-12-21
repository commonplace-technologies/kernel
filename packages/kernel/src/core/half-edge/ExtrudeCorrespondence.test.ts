/**
 * Sweep, Revolve and Loft move each new top vertex onto the matching
 * corner of the profile. Until 2026-10-15 they matched by the index of
 * `extrudeFace`'s return, whose order turns one corner further at every
 * extrude after the first, so every strip after the first was twisted by
 * a corner: validator-clean, wrong volume. Ground truth here is
 * geometric: a strip between two placements of a square that are
 * parallel copies of each other is four FLAT quads; a straight sweep is a
 * box; a faceted revolve of a square is a sum of prismatoids.
 */
import { describe, it, expect } from 'vitest';
import { Vector3 } from '../math/linear';

import { HalfEdgeMesh, type Face } from './HalfEdgeMesh';
import { computeFaceFlux } from './FaceArea';
import { validateMesh } from './MeshValidator';
import { sweepProfileAlongPath } from './Sweep';
import { revolveProfileFaceted } from './Revolve';
import { loftFaceThroughProfiles } from './Loft';

function square(mesh: HalfEdgeMesh, at: (x: number, y: number) => Vector3, r: number): Face {
    const v0 = mesh.addVertex(at(-r, -r));
    const v1 = mesh.makeEdgeVertex(v0, at(r, -r)).vertex;
    const v2 = mesh.makeEdgeVertex(v1, at(r, r)).vertex;
    const v3 = mesh.makeEdgeVertex(v2, at(-r, r)).vertex;
    return mesh.makeFaceEdge(v3, v0).face!;
}

/** Largest distance of a quad's fourth corner from the plane of its first three, over every four-corner face. */
function worstQuadTwist(mesh: HalfEdgeMesh): number {
    let worst = 0;
    for (const f of mesh.faces.values()) {
        const p = mesh.getFaceVertices(f).map((v) => v.position);
        if (p.length !== 4) continue;
        const n = p[1].clone().sub(p[0]).cross(p[2].clone().sub(p[0])).normalize();
        worst = Math.max(worst, Math.abs(p[3].clone().sub(p[0]).dot(n)));
    }
    return worst;
}

function volume(mesh: HalfEdgeMesh, o: Vector3): number {
    let v = 0;
    for (const f of mesh.faces.values()) v += computeFaceFlux(mesh, f, o) / 3;
    return v;
}

const FRAMES = [
    { name: 'at the origin', o: new Vector3(), s: 1 },
    { name: 'off-origin, building scale', o: new Vector3(250, -130, 12), s: 20 },
];

describe('an extrude chain keeps the profile\'s corners in order', () => {
    for (const fr of FRAMES) {
        describe(fr.name, () => {
            it('Sweep along a straight path in several stations is a box', () => {
                for (const segments of [2, 3, 5]) {
                    const path = new HalfEdgeMesh();
                    const a = path.addVertex(fr.o.clone());
                    const { edge } = path.makeEdgeVertex(a, fr.o.clone().add(new Vector3(10, 3, 1).multiplyScalar(fr.s)));
                    const mesh = new HalfEdgeMesh();
                    const r = 0.4 * fr.s;
                    const face = square(mesh, (x, y) => new Vector3(x, y, 0), r);
                    sweepProfileAlongPath(mesh, face, [edge], segments);
                    expect(validateMesh(mesh, undefined, { expectClosed: true })).toEqual([]);
                    expect(worstQuadTwist(mesh)).toBeLessThan(1e-9 * fr.s);
                    const L = new Vector3(10, 3, 1).length() * fr.s;
                    expect(Math.abs(Math.abs(volume(mesh, fr.o)) - 4 * r * r * L)).toBeLessThan(1e-9 * r * r * L);
                }
            });

            it('Revolve of a square: every side quad is flat (a faceted ring, not a twisted one)', () => {
                for (const segments of [3, 4, 8]) {
                    const mesh = new HalfEdgeMesh();
                    const r = 0.4 * fr.s;
                    const R = 6 * fr.s;
                    const face = square(mesh, (x, z) => fr.o.clone().add(new Vector3(R + x, 0, z)), r);
                    revolveProfileFaceted(mesh, face, { origin: fr.o.clone(), direction: new Vector3(0, 0, 1) }, segments, Math.PI / 2);
                    expect(validateMesh(mesh, undefined, { expectClosed: true })).toEqual([]);
                    expect(worstQuadTwist(mesh)).toBeLessThan(1e-9 * fr.s);
                    // Each step is a slab 2r high whose section is the
                    // triangle-difference between the chords at R ± r:
                    // ½·sin φ·((R + r)² − (R − r)²).
                    const phi = Math.PI / 2 / segments;
                    const want = segments * 2 * r * Math.sin(phi) * (((R + r) ** 2 - (R - r) ** 2) / 2);
                    expect(Math.abs(Math.abs(volume(mesh, fr.o)) - want)).toBeLessThan(1e-9 * want);
                }
            });

            it('Loft through several parallel copies of the profile is a prism', () => {
                const mesh = new HalfEdgeMesh();
                const r = 0.5 * fr.s;
                const face = square(mesh, (x, y) => fr.o.clone().add(new Vector3(x, y, 0)), r);
                const ring = mesh.getFaceVertices(face).map((v) => v.position.clone());
                const step = new Vector3(0.3, -0.2, 1).multiplyScalar(fr.s);
                const profiles = [1, 2, 3, 4].map((k) => ring.map((p) => p.clone().addScaledVector(step, k)));
                loftFaceThroughProfiles(mesh, face, profiles);
                expect(validateMesh(mesh, undefined, { expectClosed: true })).toEqual([]);
                expect(worstQuadTwist(mesh)).toBeLessThan(1e-9 * fr.s);
                const want = 4 * r * r * 4 * step.z;
                expect(Math.abs(Math.abs(volume(mesh, fr.o)) - want)).toBeLessThan(1e-9 * want);
            });
        });
    }
});
