/**
 * `validateMesh` rule 24 — planar flatness (on by default since 2026-11-24;
 * `checkPlanarFlatness: false` skips it).
 *
 * A face of kind `planar` has its simple outer loop, curved edges
 * sampled, within the scale-relative planarity band of its Newell plane.
 * Every other rule reads the kind and the topology, so a face that keeps
 * `planar` while its loop leaves the plane passes them all; that is how a
 * rectangle closed on a solid's edge with its far side out of the box
 * used to commit.
 *
 * Pinned in the XY plane and in a rotated, off-origin frame at building
 * scale: a bent pentagon is reported by default, and not when skipped; no false
 * positive on a flat pentagon, a corner nudged inside the band, a disc, or
 * a prism with a wire standing on its cap (the wire is a slit of the cap,
 * not part of its outline).
 */
import { describe, expect, it } from 'vitest';
import { Matrix4, Quaternion, Vector3 } from '../math/linear';
import { HalfEdgeMesh, type Vertex } from './HalfEdgeMesh';
import { addPolygonPrismShell } from './CuboidBuilder';
import { validateMesh } from './MeshValidator';

type Frame = { name: string; m: Matrix4; s: number };
const FRAMES: Frame[] = [
    { name: 'XY plane', m: new Matrix4(), s: 1 },
    {
        name: 'rotated, off-origin, building scale',
        m: new Matrix4().compose(
            new Vector3(1375, -622.5, 417.5),
            new Quaternion().setFromAxisAngle(new Vector3(0.9, 0.1, -0.4).normalize(), 0.83),
            new Vector3(1, 1, 1),
        ),
        s: 30,
    },
];
const P = (f: Frame, x: number, y: number, z = 0): Vector3 =>
    new Vector3(x * f.s, y * f.s, z * f.s).applyMatrix4(f.m);
const normalOf = (f: Frame): Vector3 => new Vector3(0, 0, 1).transformDirection(f.m);

const PENTAGON: [number, number][] = [[0, 0], [4, 0], [5, 3], [2, 5], [-1, 3]];

const flatnessErrors = (mesh: HalfEdgeMesh): string[] =>
    validateMesh(mesh, undefined, { checkPlanarFlatness: true }).filter((e) => e.includes('is not flat'));

function pentagon(f: Frame): { mesh: HalfEdgeMesh; vs: Vertex[] } {
    const mesh = new HalfEdgeMesh();
    const vs = PENTAGON.map(([x, y]) => mesh.addVertex(P(f, x, y)));
    for (let i = 0; i < vs.length; i++) mesh.makeFaceEdge(vs[i], vs[(i + 1) % vs.length]);
    expect(mesh.faces.size).toBe(1);
    expect([...mesh.faces.values()][0].surface.kind).toBe('planar');
    return { mesh, vs };
}

describe('validateMesh rule 24 — a planar face is flat', () => {
    for (const f of FRAMES) {
        describe(f.name, () => {
            it('a pentagon with a corner lifted off its plane is reported by default, and not when skipped', () => {
                const { mesh, vs } = pentagon(f);
                vs[2].position.addScaledVector(normalOf(f), 0.6 * f.s);
                expect(validateMesh(mesh, undefined, { checkPlanarFlatness: false })).toEqual([]); // every other rule passes it
                expect(validateMesh(mesh).filter((e) => e.includes('is not flat'))).toHaveLength(1);
                const errs = flatnessErrors(mesh);
                expect(errs).toHaveLength(1);
                expect(errs[0]).toContain("kind 'planar'");
            });

            it('a flat pentagon, and one with a corner nudged inside the band, are not reported', () => {
                const flat = pentagon(f);
                expect(flatnessErrors(flat.mesh)).toEqual([]);
                const nudged = pentagon(f);
                nudged.vs[2].position.addScaledVector(normalOf(f), 1e-4 * f.s);
                expect(flatnessErrors(nudged.mesh)).toEqual([]);
            });

            it('a disc (one vertex, one arc) is not reported', () => {
                const mesh = new HalfEdgeMesh();
                mesh.makeCircleEdge(P(f, 1, 2), 3 * f.s, normalOf(f));
                expect(mesh.faces.size).toBe(1);
                expect(flatnessErrors(mesh)).toEqual([]);
            });

            it('a wire standing on a prism cap is not part of the cap\'s outline', () => {
                const mesh = new HalfEdgeMesh();
                addPolygonPrismShell(mesh, PENTAGON.map(([x, y]) => P(f, x, y)), 2 * f.s);
                const top = [...mesh.vertices.values()].find((v) => v.position.distanceTo(P(f, 0, 0, 2)) < 1e-6 * f.s)
                    ?? [...mesh.vertices.values()].find((v) => v.position.distanceTo(P(f, 0, 0, -2)) < 1e-6 * f.s)!;
                const tip = mesh.addVertex(top.position.clone().addScaledVector(normalOf(f), 1.5 * f.s));
                mesh.makeFaceEdge(top, tip);
                expect(validateMesh(mesh, '+1', { checkPlanarFlatness: true })).toEqual([]);
            });

            // ADR-126: an imported flat face's tolerant edges may leave its
            // plane by their tolerance (NIST FTC 07 e2: planes 17–25 µm off
            // on edges of 1e-5 m and more); rule 35 allows it, so rule 24 does.
            it('a corner off the plane within its tolerant edges\' tolerance is not reported; beyond it, it is', () => {
                const lift = 0.6 * f.s; // as the bent pentagon above
                const tolerant = (tol: number) => {
                    const { mesh, vs } = pentagon(f);
                    vs[2].position.addScaledVector(normalOf(f), lift);
                    for (const h of mesh.halfEdges.values()) if (h.vertex === vs[2] || h.twin?.vertex === vs[2]) h.tol = tol;
                    return mesh;
                };
                expect(flatnessErrors(tolerant(lift))).toEqual([]);
                expect(flatnessErrors(tolerant(0.02 * lift))).toHaveLength(1);
            });
        });
    }
});
