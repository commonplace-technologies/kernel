/**
 * ADR-080 Phase 2 (first slice) — planar clusters on solids.
 *
 * Covers the cluster route of the D4 sync (`sketchDrawSegment`):
 *   - cluster identification (`PlanarClusters`) on a cuboid;
 *   - the reported workflow: draw a splitting edge across a
 *     cuboid face (corner diagonal AND the midpoint-to-midpoint form
 *     with `splitEdge` pre-splits), then offset one half;
 *   - erase round-trip of an interior splitting edge;
 *   - two-stroke split through a slit (ADR-058 Path Y labels);
 *   - order-invariance of crossing draws on a solid face;
 *   - equivalence with the legacy path on cases where legacy is
 *     known-correct (single/parallel chords), Phase-0 fuzz style;
 *   - eligibility fallbacks: anything outside the slice's scope must
 *     take the legacy path and match a legacy-cutter twin run exactly;
 *   - the legacy erase classification on a solid face.
 *
 * The per-op edge-construction validator is armed for the whole
 * suite; `validateMesh` + the closed-shell Euler count V − E + F = 2
 * are asserted after every mutation.
 */
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { Vector3 } from '../math/linear';
import { HalfEdgeMesh } from '../half-edge/HalfEdgeMesh';
import type { Face, Vertex } from '../half-edge/HalfEdgeMesh';
import { validateMesh } from '../half-edge/MeshValidator';
import { isDetachedWire } from '../half-edge/VertexRing';
import { faceOfWire } from '../half-edge/FaceRegion.testutil';
import {
    enableEdgeConstructionValidation,
    disableEdgeConstructionValidation,
} from '../half-edge/DevEdgeConstructionValidation';
import { addCuboidShell } from '../half-edge/CuboidBuilder';
import { eraseEdges, legacyEraseEdges } from '../controller/EraseController';
import { sketchDrawSegment } from './ArrangementFaceSync';
import {
    buildPlaneFrame,
    collectCluster,
    findSeedFace,
    planeDistance,
    planePointToWorld,
    projectToPlane,
} from './PlanarClusters';
import { kernelLine } from '../half-edge/KernelLine.testutil';

function expectClean(mesh: HalfEdgeMesh, label: string) {
    const errors = validateMesh(mesh);
    expect(errors, `${label}: ${JSON.stringify(errors)}`).toHaveLength(0);
}

/** V − E + F (E = logical edges). Closed genus-0 shell ⇒ 2. */
function euler(mesh: HalfEdgeMesh): number {
    return mesh.vertices.size - mesh.halfEdges.size / 2 + mesh.faces.size;
}

function weld(mesh: HalfEdgeMesh, x: number, y: number, z: number): Vertex {
    const pos = new Vector3(x, y, z);
    return mesh.findVertexAt(pos, 1e-6) ?? mesh.addVertex(pos);
}

/** Draw through the routed entry point (the line tool call shape). */
function draw(
    mesh: HalfEdgeMesh,
    a: [number, number, number],
    b: [number, number, number],
) {
    return sketchDrawSegment(mesh, weld(mesh, ...a), weld(mesh, ...b));
}

/** Draw through the legacy cutter directly (no arrangement attempt). */
function drawLegacy(
    mesh: HalfEdgeMesh,
    a: [number, number, number],
    b: [number, number, number],
) {
    return kernelLine(mesh, weld(mesh, ...a), weld(mesh, ...b));
}

/** Net 3D area of a face (Newell outer − holes). */
function faceArea3D(mesh: HalfEdgeMesh, face: Face): number {
    const newellArea = (vs: Vertex[]): number => {
        const n = new Vector3();
        for (let i = 0; i < vs.length; i++) {
            const p = vs[i].position;
            const q = vs[(i + 1) % vs.length].position;
            n.x += (p.y - q.y) * (p.z + q.z);
            n.y += (p.z - q.z) * (p.x + q.x);
            n.z += (p.x - q.x) * (p.y + q.y);
        }
        return n.length() / 2;
    };
    let net = newellArea(mesh.getFaceVertices(face, 'outer'));
    for (let i = 0; i < face.innerLoops.length; i++) {
        net -= newellArea(mesh.getFaceVertices(face, i));
    }
    return net;
}

function areaMultiset(mesh: HalfEdgeMesh): string {
    return [...mesh.faces.values()]
        .map((f) => faceArea3D(mesh, f).toFixed(9))
        .sort()
        .join(',');
}

/** Unit test cuboid: [0,2]×[0,2]×[0,1]. Top face at z=1, area 4. */
function makeCuboid(mesh: HalfEdgeMesh): void {
    addCuboidShell(mesh, { min: new Vector3(0, 0, 0), max: new Vector3(2, 2, 1) });
}

function topFace(mesh: HalfEdgeMesh): Face {
    for (const f of mesh.faces.values()) {
        const vs = mesh.getFaceVertices(f, 'outer');
        if (vs.length >= 3 && vs.every((v) => Math.abs(v.position.z - 1) < 1e-9)) return f;
    }
    throw new Error('no top face');
}

function facesAtZ(mesh: HalfEdgeMesh, z: number): Face[] {
    return [...mesh.faces.values()].filter((f) => {
        const vs = mesh.getFaceVertices(f, 'outer');
        return vs.length >= 3 && vs.every((v) => Math.abs(v.position.z - z) < 1e-9);
    });
}

describe('ADR-080 Phase 2 — planar clusters on solids (arrangement route)', () => {
    beforeEach(() => {
        enableEdgeConstructionValidation();
    });
    afterEach(() => {
        disableEdgeConstructionValidation();
    });

    it('corner diagonal splits the cuboid top face — derived, validator-clean, Euler holds', () => {
        const mesh = new HalfEdgeMesh();
        makeCuboid(mesh);
        const top = topFace(mesh);
        top.color = '#ff0000';
        top.semanticType = 'roof';
        const sideIds = new Set(
            [...mesh.faces.keys()].filter((id) => id !== top.id),
        );

        const chain = draw(mesh, [0, 0, 1], [2, 2, 1]);

        expect(chain).toHaveLength(1);
        expect(mesh.faces.size).toBe(7);
        expect(mesh.vertices.size).toBe(8);
        expect(mesh.halfEdges.size / 2).toBe(13);
        expect(euler(mesh)).toBe(2);
        expectClean(mesh, 'diagonal split');

        // The original top Face OBJECT survives as one half, attributes intact.
        const tops = facesAtZ(mesh, 1);
        expect(tops).toHaveLength(2);
        expect(tops).toContain(top);
        expect(top.color).toBe('#ff0000');
        expect(top.semanticType).toBe('roof');
        for (const f of tops) {
            expect(faceArea3D(mesh, f)).toBeCloseTo(2, 9);
            const n = mesh.computePathNormal(mesh.getFaceVertices(f, 'outer'));
            expect(n.z).toBeGreaterThan(0.999); // winding/orientation preserved
        }
        // The 5 non-top faces are byte-untouched (same objects, same ids).
        for (const id of sideIds) expect(mesh.faces.has(id)).toBe(true);
    });

    it('midpoint-to-midpoint split (the reported workflow), then offset one half', () => {
        const mesh = new HalfEdgeMesh();
        makeCuboid(mesh);
        const top = topFace(mesh);

        // The tool pre-splits the boundary edges via snapping.
        const topEdges = mesh.getFaceEdges(top, 'outer');
        const south = topEdges.find(
            (h) =>
                Math.abs(h.vertex.position.y - 0) < 1e-9 &&
                Math.abs(h.twin!.vertex.position.y - 0) < 1e-9,
        )!;
        const north = topEdges.find(
            (h) =>
                Math.abs(h.vertex.position.y - 2) < 1e-9 &&
                Math.abs(h.twin!.vertex.position.y - 2) < 1e-9,
        )!;
        const m1 = mesh.splitEdge(south, new Vector3(1, 0, 1));
        const m2 = mesh.splitEdge(north, new Vector3(1, 2, 1));
        expectClean(mesh, 'after boundary pre-splits');

        const chain = sketchDrawSegment(mesh, m1, m2);
        expect(chain).toHaveLength(1);
        expect(mesh.faces.size).toBe(7);
        expect(mesh.vertices.size).toBe(10);
        expect(mesh.halfEdges.size / 2).toBe(15);
        expect(euler(mesh)).toBe(2);
        expectClean(mesh, 'midpoint split');
        const tops = facesAtZ(mesh, 1);
        expect(tops).toHaveLength(2);
        expect(tops).toContain(top);
        for (const f of tops) expect(faceArea3D(mesh, f)).toBeCloseTo(2, 9);

        // Offset one half — the derived face is ordinary kernel state.
        const half = tops.find((f) => f !== top) ?? tops[0];
        mesh.extrudeFace(half, 0.5);
        expect(euler(mesh)).toBe(2);
        expectClean(mesh, 'after offset of the derived half');
    });

    it('erase of the splitting diagonal round-trips through the cluster route', () => {
        const mesh = new HalfEdgeMesh();
        makeCuboid(mesh);
        const top = topFace(mesh);
        top.color = '#00ff00';
        const chain = draw(mesh, [0, 0, 1], [2, 2, 1]);
        expect(mesh.faces.size).toBe(7);
        const halvesBefore = facesAtZ(mesh, 1);

        const result = eraseEdges(mesh, new Set([chain[0].id]));

        expect(result.edgesErased).toBe(1);
        expect(result.facesMerged).toBe(1);
        expect(result.facesDeleted).toBe(0);
        expect(mesh.faces.size).toBe(6);
        expect(mesh.vertices.size).toBe(8);
        expect(mesh.halfEdges.size / 2).toBe(12);
        expect(euler(mesh)).toBe(2);
        expectClean(mesh, 'after diagonal erase');
        // Identity carries: the merged top is one of the two half Face objects.
        expect(halvesBefore).toContain(facesAtZ(mesh, 1)[0]);
    });

    it('midpoint-chord erase heals the boundary — routes through the cluster sync (slice 3)', () => {
        const mesh = new HalfEdgeMesh();
        makeCuboid(mesh);
        const top = topFace(mesh);
        const topEdges = mesh.getFaceEdges(top, 'outer');
        const south = topEdges.find(
            (h) =>
                Math.abs(h.vertex.position.y) < 1e-9 &&
                Math.abs(h.twin!.vertex.position.y) < 1e-9,
        )!;
        const north = topEdges.find(
            (h) =>
                Math.abs(h.vertex.position.y - 2) < 1e-9 &&
                Math.abs(h.twin!.vertex.position.y - 2) < 1e-9,
        )!;
        const m1 = mesh.splitEdge(south, new Vector3(1, 0, 1));
        const m2 = mesh.splitEdge(north, new Vector3(1, 2, 1));
        const chain = sketchDrawSegment(mesh, m1, m2);
        expect(mesh.faces.size).toBe(7);

        // Erasing the chord strands m1/m2 as boundary pass-throughs. Since
        // the third slice this ROUTES: the arrangement declines to heal the
        // protected constraint endpoints, the cell-diff merge derives the
        // face-kill, and reconcile mirrors the boundary heal on the mesh
        // with the legacy KVE — so the legacy coplanar-merge `killEdge` is
        // never reached.
        const killSpy = vi.spyOn(HalfEdgeMesh.prototype, 'killEdge');
        let result;
        try {
            result = eraseEdges(mesh, new Set([chain[0].id]));
            expect(killSpy).not.toHaveBeenCalled();
        } finally {
            killSpy.mockRestore();
        }

        expect(result.facesMerged).toBe(1);
        expect(result.facesDeleted).toBe(0);
        expect(mesh.faces.size).toBe(6);
        expect(mesh.vertices.size).toBe(8); // m1 / m2 healed away
        expect(euler(mesh)).toBe(2);
        expectClean(mesh, 'after routed midpoint-chord heal-erase');
        expect(facesAtZ(mesh, 1)).toHaveLength(1);
    });

    it('two-stroke split: a slit (a wire in the face), then completion derives the second face', () => {
        const mesh = new HalfEdgeMesh();
        makeCuboid(mesh);
        const top = topFace(mesh);

        // Stroke 1: corner → center (dangling slit).
        const slit = draw(mesh, [0, 0, 1], [1, 1, 1]);
        expect(slit).toHaveLength(1);
        expect(mesh.faces.size).toBe(6); // no premature face
        // ADR-109 phase 4: the slit is a wire lying in the top.
        expect(isDetachedWire(slit[0])).toBe(true);
        expect(faceOfWire(mesh, slit[0])).toBe(top);
        expect(mesh.getFaceVertices(top, 'outer')).toHaveLength(4); // the outline: no slit in it
        expect(euler(mesh)).toBe(2);
        expectClean(mesh, 'slit stroke');

        // Stroke 2: center → opposite corner completes the diagonal.
        draw(mesh, [1, 1, 1], [2, 2, 1]);
        expect(mesh.faces.size).toBe(7);
        expect(mesh.vertices.size).toBe(9);
        expect(mesh.halfEdges.size / 2).toBe(14);
        expect(euler(mesh)).toBe(2);
        expectClean(mesh, 'two-stroke split completed');
        expect([...mesh.halfEdges.values()].some(isDetachedWire)).toBe(false); // the slit became boundary
        for (const f of facesAtZ(mesh, 1)) expect(faceArea3D(mesh, f)).toBeCloseTo(2, 9);
    });

    it('order-invariance: crossing diagonals derive identical faces in either order', () => {
        const orders: Array<Array<[[number, number, number], [number, number, number]]>> = [
            [
                [[0, 0, 1], [2, 2, 1]],
                [[2, 0, 1], [0, 2, 1]],
            ],
            [
                [[2, 0, 1], [0, 2, 1]],
                [[0, 0, 1], [2, 2, 1]],
            ],
        ];
        const signatures = new Set<string>();
        for (const order of orders) {
            const mesh = new HalfEdgeMesh();
            makeCuboid(mesh);
            for (const [a, b] of order) draw(mesh, a, b);
            expect(mesh.faces.size).toBe(9); // 4 triangles + bottom + 4 sides
            expect(euler(mesh)).toBe(2);
            expectClean(mesh, `order ${JSON.stringify(order)}`);
            signatures.add(`${mesh.faces.size}|${areaMultiset(mesh)}`);
        }
        expect(signatures.size).toBe(1);
    });

    it('cuboid BASE face (z=0, entangled for Phase 1) routes through the cluster sync', () => {
        const mesh = new HalfEdgeMesh();
        makeCuboid(mesh);
        // Phase 1's sketch adoption refuses this plane (vertices carry
        // off-plane edges); the cluster route must pick it up.
        draw(mesh, [0, 0, 0], [2, 2, 0]);
        expect(mesh.faces.size).toBe(7);
        expect(euler(mesh)).toBe(2);
        expectClean(mesh, 'base-face diagonal');
        const bottoms = facesAtZ(mesh, 0);
        expect(bottoms).toHaveLength(2);
        for (const f of bottoms) {
            expect(faceArea3D(mesh, f)).toBeCloseTo(2, 9);
            const n = mesh.computePathNormal(mesh.getFaceVertices(f, 'outer'));
            expect(n.z).toBeLessThan(-0.999); // outward (−Z) winding preserved
        }
    });

    it('legacy equivalence where legacy is known-correct: single + parallel chords (fuzz style)', () => {
        // Deterministic mini-corpus of full-crossing chords with
        // pre-split boundary endpoints — the workflow legacy handles
        // correctly today. The arrangement route must agree exactly on face count,
        // area multiset, Euler, and validator cleanliness.
        const xs = [0.5, 1.0, 1.5];
        const run = (arrangement: boolean): string => {
            const mesh = new HalfEdgeMesh();
            makeCuboid(mesh);
            for (const x of xs) {
                const top = facesAtZ(mesh, 1).find((f) => {
                    const vs = mesh.getFaceVertices(f, 'outer');
                    const minX = Math.min(...vs.map((v) => v.position.x));
                    const maxX = Math.max(...vs.map((v) => v.position.x));
                    return x > minX && x < maxX;
                })!;
                const edges = mesh.getFaceEdges(top, 'outer');
                const south = edges.find(
                    (h) =>
                        Math.abs(h.vertex.position.y) < 1e-9 &&
                        Math.abs(h.twin!.vertex.position.y) < 1e-9,
                )!;
                const north = edges.find(
                    (h) =>
                        Math.abs(h.vertex.position.y - 2) < 1e-9 &&
                        Math.abs(h.twin!.vertex.position.y - 2) < 1e-9,
                )!;
                const m1 = mesh.splitEdge(south, new Vector3(x, 0, 1));
                const m2 = mesh.splitEdge(north, new Vector3(x, 2, 1));
                if (arrangement) sketchDrawSegment(mesh, m1, m2);
                else kernelLine(mesh, m1, m2);
                expect(euler(mesh)).toBe(2);
                expectClean(mesh, `chords(${arrangement ? 'arrangement' : 'legacy'}) x=${x}`);
            }
            return `${mesh.vertices.size}/${mesh.halfEdges.size}/${mesh.faces.size}|${areaMultiset(mesh)}`;
        };
        expect(run(true)).toBe(run(false));
    });

    it('out-of-scope gestures fall back to the legacy path and match a legacy-cutter twin run', () => {
        const scenarios: Array<{
            label: string;
            act: (mesh: HalfEdgeMesh, drawWith: typeof draw) => void;
        }> = [
            // NOTE: "T-junction onto an unsplit boundary edge"
            // (`draw([1,0,1],[1,1,1])`) MOVED to the third slice — it now
            // routes through the arrangement with a paired 3D `splitEdge`
            // (see `ClusterFaceSync.tsplits.test.ts`), producing a cleaner
            // topology than legacy (which leaves a disconnected free vertex
            // sitting on the boundary edge). Only genuinely out-of-scope
            // gestures remain here.
            {
                // Segment runs past the face boundary (outside region).
                label: 'draw beyond the face boundary',
                act: (mesh, drawWith) => drawWith(mesh, [1, 1, 1], [3, 3, 1]),
            },
            {
                // Off-plane draw (a vertical post from the top face).
                label: 'off-plane post',
                act: (mesh, drawWith) => drawWith(mesh, [1, 1, 1], [1, 1, 2]),
            },
        ];
        for (const { label, act } of scenarios) {
            const runScenario = (arrangement: boolean): string => {
                const mesh = new HalfEdgeMesh();
                makeCuboid(mesh);
                act(mesh, arrangement ? draw : drawLegacy);
                expectClean(mesh, `${label} (${arrangement ? 'arrangement' : 'legacy'})`);
                return `${mesh.vertices.size}/${mesh.halfEdges.size}/${mesh.faces.size}|${areaMultiset(mesh)}`;
            };
            expect(runScenario(true), label).toBe(runScenario(false));
        }
    });
});

describe('ADR-080 Phase 2 — PlanarClusters identification substrate', () => {
    it('collectCluster on a cuboid top: one face, four constraint edges, +Z frame', () => {
        const mesh = new HalfEdgeMesh();
        makeCuboid(mesh);
        const top = topFace(mesh);
        const cluster = collectCluster(mesh, top, 1e-9)!;
        expect(cluster).not.toBeNull();
        expect(cluster.faceIds.size).toBe(1);
        expect(cluster.edges).toHaveLength(4);
        expect(cluster.edges.every((e) => e.kind === 'constraint')).toBe(true);
        expect(cluster.foreignHalfIds.size).toBe(4);
        expect(cluster.loopDartIds.size).toBe(4);
        expect(Math.abs(cluster.frame.normal.z)).toBeCloseTo(1, 12);
        // Every foreign half belongs to a side face, never the top.
        for (const id of cluster.foreignHalfIds) {
            expect(mesh.halfEdges.get(id)!.face).not.toBe(top);
        }
    });

    it('after a split, the top cluster has two faces and one interior edge', () => {
        enableEdgeConstructionValidation();
        try {
            const mesh = new HalfEdgeMesh();
            makeCuboid(mesh);
            draw(mesh, [0, 0, 1], [2, 2, 1]);
            const cluster = collectCluster(mesh, facesAtZ(mesh, 1)[0], 1e-9)!;
            expect(cluster).not.toBeNull();
            expect(cluster.faceIds.size).toBe(2);
            expect(cluster.edges.filter((e) => e.kind === 'interior')).toHaveLength(1);
            expect(cluster.edges.filter((e) => e.kind === 'constraint')).toHaveLength(4);
        } finally {
            disableEdgeConstructionValidation();
        }
    });

    it('findSeedFace picks the face whose plane and region carry the segment', () => {
        const mesh = new HalfEdgeMesh();
        makeCuboid(mesh);
        const top = topFace(mesh);
        expect(findSeedFace(mesh, new Vector3(0.5, 0.5, 1), new Vector3(1.5, 1.5, 1), 1e-9)).toBe(
            top,
        );
        // Off-plane segment: no seed.
        expect(
            findSeedFace(mesh, new Vector3(0.5, 0.5, 1), new Vector3(1.5, 1.5, 2), 1e-9),
        ).toBeNull();
        // In-plane but outside every face region: no seed.
        expect(
            findSeedFace(mesh, new Vector3(3, 3, 1), new Vector3(4, 4, 1), 1e-9),
        ).toBeNull();
    });

    it('plane frame round-trips points and measures distance', () => {
        const frame = buildPlaneFrame(new Vector3(0, 0, 1), new Vector3(1, 2, 3));
        const p = new Vector3(4, 5, 3);
        const q = planePointToWorld(frame, projectToPlane(frame, p));
        expect(q.distanceTo(p)).toBeLessThan(1e-12);
        expect(planeDistance(frame, new Vector3(0, 0, 7))).toBeCloseTo(4, 12);
        // u × v = n (right-handed).
        const cross = new Vector3().crossVectors(frame.u, frame.v);
        expect(cross.distanceTo(frame.normal)).toBeLessThan(1e-12);
    });
});

describe('ADR-080 Phase 2 — the legacy erase, called directly', () => {
    it('solid-face erases keep the legacy classification untouched', () => {
        const mesh = new HalfEdgeMesh();
        makeCuboid(mesh);
        const chain = kernelLine(mesh, 
            weld(mesh, 0, 0, 1),
            weld(mesh, 2, 2, 1),
        );
        const result = legacyEraseEdges(mesh, new Set([chain[0].id]));
        expect(result.facesMerged).toBe(1);
        expect(mesh.faces.size).toBe(6);
        expectClean(mesh, 'legacy erase');
    });
});
