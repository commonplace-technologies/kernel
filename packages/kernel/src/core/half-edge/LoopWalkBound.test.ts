/**
 * Face detection must not cap how LONG a legitimate loop can be.
 *
 * `walkCandidateLoop` (the `detectFace` / `detectFacePair` walker),
 * `punchHole`, `fillHole`, `propagateFaceAlongWireChain` and the
 * slit-promotion pass were bounded by `config.maxFaceDetectionDepth` = 50.
 * That was meant as the corrupt-chain guard, but a fixed constant
 * also refused every legitimate loop longer than 50 edges:
 * `addPolygonPrismShell` threw for a 51-gon, and a 51-segment polygon drawn
 * with the Line tool closed with no face. All of those walks are now
 * bounded by `mesh.loopWalkBound()` (`halfEdges.size + 1`), the bound
 * `walkFaceLoop`, validator rule 2 and `isLoopSimple` already used.
 *
 * This file locks three things:
 *  - Many-sided prisms build validator-clean with χ = 2, in an axis frame at
 *    the origin and in a tilted frame far from it at building scale.
 *  - A many-sided polygon drawn edge by edge closes into one face.
 *  - The guard still guards: a corrupt rho-shaped `.next` chain still
 *    terminates, mints nothing and throws where it threw before.
 */
import { attachWire } from './VertexRing';
import { describe, it, expect, vi } from 'vitest';
import { Vector3 } from '../math/linear';
import { HalfEdgeMesh, type HalfEdge } from './HalfEdgeMesh';
import { addPolygonPrismShell } from './CuboidBuilder';
import { detectFace, walkCandidateLoop } from './FaceDetection';
import { validateMesh, computeEulerPoincareCounts } from './MeshValidator';
import { sketchDrawSegment } from '../arrangement/ArrangementFaceSync';

interface Frame {
    name: string;
    origin: Vector3;
    normal: Vector3;
    radius: number;
}

const FRAMES: Frame[] = [
    { name: 'XY plane at the origin', origin: new Vector3(0, 0, 0), normal: new Vector3(0, 0, 1), radius: 5 },
    {
        name: 'tilted plane far off-origin, building scale',
        origin: new Vector3(-3500, 2100, 12.5),
        normal: new Vector3(0.3, -0.7, 0.65).normalize(),
        radius: 40,
    },
];

/** A regular N-gon, counter-clockwise about `frame.normal`. */
function ngon(n: number, frame: Frame): Vector3[] {
    const n0 = frame.normal.clone().normalize();
    const seed = Math.abs(n0.x) < 0.9 ? new Vector3(1, 0, 0) : new Vector3(0, 1, 0);
    const u = seed.sub(n0.clone().multiplyScalar(seed.dot(n0))).normalize();
    const v = new Vector3().crossVectors(n0, u);
    return Array.from({ length: n }, (_, i) => {
        const t = (2 * Math.PI * i) / n;
        return frame.origin.clone()
            .addScaledVector(u, frame.radius * Math.cos(t))
            .addScaledVector(v, frame.radius * Math.sin(t));
    });
}

function expectClosedSolid(mesh: HalfEdgeMesh, n: number): void {
    expect(validateMesh(mesh, '+1')).toEqual([]);
    const { V, E, F, H, C, G } = computeEulerPoincareCounts(mesh);
    expect({ V, E, F, H, C, G }).toEqual({ V: 2 * n, E: 3 * n, F: n + 2, H: 0, C: 1, G: 0 });
    expect(V - E + F - H).toBe(2);
}

describe('many-sided prisms (addPolygonPrismShell)', () => {
    for (const frame of FRAMES) {
        describe(frame.name, () => {
            for (const n of [49, 50, 51, 64, 128, 512]) {
                it(`${n}-gon prism is validator-clean, χ = 2, with two ${n}-edge caps`, () => {
                    const mesh = new HalfEdgeMesh();
                    const faces = addPolygonPrismShell(mesh, ngon(n, frame), frame.radius * 0.6);
                    expect(faces).toHaveLength(n + 2);
                    expectClosedSolid(mesh, n);
                    const caps = faces.filter((f) => mesh.getFaceEdges(f).length === n);
                    expect(caps).toHaveLength(2);
                });
            }

            it('a negative extrusion of a 64-gon is still right-side out', () => {
                const mesh = new HalfEdgeMesh();
                addPolygonPrismShell(mesh, ngon(64, frame), -frame.radius * 0.6);
                expectClosedSolid(mesh, 64);
            });
        });
    }

    it('closing an N-gon reads each neighboring face normal once, not once per edge', () => {
        // The closing edge's second side is the ring's OUTER boundary: all N
        // twins sit on the one freshly-minted cap. `detectFace`'s outer-
        // boundary rejection used to recompute that cap's normal per edge,
        // which is O(N²) now that the walk is no longer capped at 50.
        // Counted, not timed (the count-gate discipline).
        const n = 512;
        const mesh = new HalfEdgeMesh();
        const pts = ngon(n, FRAMES[0]);
        const first = mesh.addVertex(pts[0].clone());
        let prev = first;
        for (let i = 1; i < n; i++) prev = mesh.makeEdgeVertex(prev, pts[i].clone()).vertex;
        const spy = vi.spyOn(mesh, 'getFaceVertices');
        const closing = mesh.makeFaceEdge(prev, first);
        expect(closing.face).not.toBeNull();
        expect(mesh.faces.size).toBe(1);
        expect(spy.mock.calls.length).toBeLessThan(16);
        spy.mockRestore();
    });
});

describe('a many-sided polygon drawn edge by edge closes into a face', () => {
    for (const frame of FRAMES) {
        for (const n of [51, 60, 200]) {
            it(`${n} Line-tool segments (makeFaceEdgeWithCrossings) close one ${n}-edge face — ${frame.name}`, () => {
                const mesh = new HalfEdgeMesh();
                const vs = ngon(n, frame).map((p) => mesh.addVertex(p));
                for (let i = 0; i < n; i++) sketchDrawSegment(mesh, vs[i], vs[(i + 1) % n]);
                expect(mesh.faces.size).toBe(1);
                const [face] = mesh.faces.values();
                expect(mesh.getFaceEdges(face)).toHaveLength(n);
                expect(validateMesh(mesh)).toEqual([]);
            });
        }
    }

    it('a 60-segment loop drawn on a 64-gon prism\'s top routes as a hole, and fills back', () => {
        // punchHole / fillHole used the same 50-step cap.
        const frame = FRAMES[0];
        const mesh = new HalfEdgeMesh();
        addPolygonPrismShell(mesh, ngon(64, frame), 3);
        const top = [...mesh.faces.values()].find((f) =>
            mesh.getFaceVertices(f).every((v) => Math.abs(v.position.z - 3) < 1e-9)
            && mesh.getFaceEdges(f).length === 64)!;
        expect(top).toBeDefined();
        const inner = ngon(60, { ...frame, origin: new Vector3(0, 0, 3), radius: 2 });
        const vs = inner.map((p) => mesh.addVertex(p));
        for (let i = 0; i < 60; i++) sketchDrawSegment(mesh, vs[i], vs[(i + 1) % 60]);
        expect(top.innerLoops).toHaveLength(1);
        expect(mesh.getFaceEdges(top, 0)).toHaveLength(60);
        expect(validateMesh(mesh)).toEqual([]);
        mesh.fillHole(top, 0);
        expect(top.innerLoops).toHaveLength(0);
    });
});

describe('the bound still guards against a corrupt .next chain', () => {
    it('is the half-edge count plus one', () => {
        const mesh = new HalfEdgeMesh();
        addPolygonPrismShell(mesh, ngon(64, FRAMES[0]), 3);
        expect(mesh.loopWalkBound()).toBe(mesh.halfEdges.size + 1);
    });

    /**
     * A 64-edge open wire chain. Its `.next` walk runs out along one side
     * and back along the other (128 half-edges). Re-pointing one `.next`
     * back into the middle of that walk makes a rho that never returns to
     * its start.
     */
    function rho(mesh = new HalfEdgeMesh()): { mesh: HalfEdgeMesh; start: HalfEdge } {
        let prev = mesh.addVertex(new Vector3(0, 0, 0));
        const first = mesh.halfEdges.size;
        for (let i = 1; i <= 64; i++) prev = mesh.makeEdgeVertex(prev, new Vector3(i, (i % 2) * 0.5, 0)).vertex;
        // ADR-109 phase 4: free wires are detached; thread the chain so
        // its `.next` walk is the ring walk, as it was.
        for (const h of [...mesh.halfEdges.values()].slice(first)) attachWire(h, mesh.loopWalkBound(), 'test');
        const start = [...mesh.halfEdges.values()][first];
        const walk: HalfEdge[] = [];
        let h: HalfEdge | null = start;
        do {
            walk.push(h);
            h = h.next;
        } while (h && h !== start);
        expect(walk).toHaveLength(128);
        walk[100].next = walk[10];
        walk[100].twin!.rotationNext = walk[10]; // the ring the walks read (ADR-109 phase 4)
        return { mesh, start };
    }

    it('walkCandidateLoop gives up on a rho instead of spinning', () => {
        const { mesh, start } = rho();
        expect(walkCandidateLoop(mesh, start)).toBeNull();
    });

    it('detectFace on a rho mints no face', () => {
        const { mesh, start } = rho();
        detectFace(mesh, start);
        expect(mesh.faces.size).toBe(0);
    });

    it('punchHole on a rho throws instead of registering a broken inner loop', () => {
        const mesh = new HalfEdgeMesh();
        addPolygonPrismShell(mesh, ngon(64, { ...FRAMES[0], origin: new Vector3(1000, 0, 0) }), 3);
        const face = [...mesh.faces.values()][0];
        const { start } = rho(mesh);
        expect(() => mesh.punchHole(face, start)).toThrow(/punchHole/);
        expect(face.innerLoops).toHaveLength(0);
    });
});
