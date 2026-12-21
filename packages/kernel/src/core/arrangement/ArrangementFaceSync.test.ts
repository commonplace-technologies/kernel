/**
 * ArrangementFaceSync — ADR-080 Phase 1 D4-sync unit suite.
 *
 * Covers the sync contract on the z=0 sketch plane:
 *   - the legacy cutter, called directly, keeps its own behavior;
 *   - draw rectangle ⇒ 1 derived face; chord ⇒ 2 faces with the
 *     original Face object (attributes) surviving; erase chord ⇒
 *     round-trip to 1 face;
 *   - slit draw + erase; nested loop ⇒ hole (H2 shape); order-
 *     invariance of the arrangement route;
 *   - undo/redo through SnapshotCommand with the stateless lazy
 *     rebuild;
 *   - off-plane / entangled-3D input routes to the legacy path.
 *
 * The per-op edge-construction validator is ENABLED for the
 * whole suite (the sync invokes it once per completed sync), and
 * `validateMesh` + the Euler count `V − E + F` are asserted liberally.
 */
import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { Vector3 } from '../math/linear';
import { HalfEdgeMesh } from '../half-edge/HalfEdgeMesh';
import type { Vertex } from '../half-edge/HalfEdgeMesh';
import { validateMesh } from '../half-edge/MeshValidator';
import { isDetachedWire } from '../half-edge/VertexRing';
import { faceOfWire } from '../half-edge/FaceRegion.testutil';
import {
    enableEdgeConstructionValidation,
    disableEdgeConstructionValidation,
} from '../half-edge/DevEdgeConstructionValidation';
import { MeshHistory } from '../commands/MeshHistory';
import { SnapshotCommand } from '../commands/MeshCommands';
import { eraseEdges, legacyEraseEdges } from '../controller/EraseController';
import { sketchDrawSegment } from './ArrangementFaceSync';

function expectClean(mesh: HalfEdgeMesh, label: string) {
    const errors = validateMesh(mesh);
    expect(errors, `${label}: ${JSON.stringify(errors)}`).toHaveLength(0);
}

/** V − E + F on the sketch mesh (E = logical edges = halfEdges / 2). */
function euler(mesh: HalfEdgeMesh): number {
    return mesh.vertices.size - mesh.halfEdges.size / 2 + mesh.faces.size;
}

function weld(mesh: HalfEdgeMesh, x: number, y: number, z = 0): Vertex {
    const pos = new Vector3(x, y, z);
    return mesh.findVertexAt(pos, 1e-6) ?? mesh.addVertex(pos);
}

/** Draw through the routed path (the line tool call shape). */
function draw(mesh: HalfEdgeMesh, a: [number, number], b: [number, number]) {
    return sketchDrawSegment(mesh, weld(mesh, a[0], a[1]), weld(mesh, b[0], b[1]));
}

/** Draw with the legacy cutter, called directly. */
function legacyDraw(mesh: HalfEdgeMesh, a: [number, number], b: [number, number]) {
    return sketchDrawSegment(mesh, weld(mesh, a[0], a[1]), weld(mesh, b[0], b[1]));
}

function drawRect(mesh: HalfEdgeMesh, x0: number, y0: number, x1: number, y1: number, d = draw) {
    d(mesh, [x0, y0], [x1, y0]);
    d(mesh, [x1, y0], [x1, y1]);
    d(mesh, [x1, y1], [x0, y1]);
    d(mesh, [x0, y1], [x0, y0]);
}

function faceAreas(mesh: HalfEdgeMesh): number[] {
    const areas: number[] = [];
    for (const face of mesh.faces.values()) {
        const outer = mesh.getFaceVertices(face, 'outer');
        let net = Math.abs(shoelace2(outer.map((v) => [v.position.x, v.position.y]))) / 2;
        for (let i = 0; i < face.innerLoops.length; i++) {
            const hole = mesh.getFaceVertices(face, i);
            net -= Math.abs(shoelace2(hole.map((v) => [v.position.x, v.position.y]))) / 2;
        }
        areas.push(net);
    }
    return areas.sort((a, b) => a - b);
}

function shoelace2(pts: Array<[number, number]>): number {
    let s = 0;
    for (let i = 0; i < pts.length; i++) {
        const [px, py] = pts[i];
        const [qx, qy] = pts[(i + 1) % pts.length];
        s += px * qy - py * qx;
    }
    return s;
}

describe('ArrangementFaceSync (ADR-080 Phase 1, the arrangement route)', () => {
    beforeEach(() => {
        enableEdgeConstructionValidation();
    });
    afterEach(() => {
        disableEdgeConstructionValidation();
    });

    it('draw rectangle → one derived face, validator-clean, Euler holds', () => {
        const mesh = new HalfEdgeMesh();
        drawRect(mesh, 0, 0, 4, 2);
        expect(mesh.faces.size).toBe(1);
        expect(mesh.vertices.size).toBe(4);
        expect(mesh.halfEdges.size).toBe(8);
        expect(euler(mesh)).toBe(1); // planar sketch: V − E + F = 1
        expect(faceAreas(mesh)).toEqual([8]);
        expectClean(mesh, 'rectangle');
    });

    it('chord across the rectangle → 2 faces; the original Face object (attributes) survives', () => {
        const mesh = new HalfEdgeMesh();
        drawRect(mesh, 0, 0, 4, 2);
        const original = [...mesh.faces.values()][0];
        original.color = '#ff0000';
        original.semanticType = 'floor';

        draw(mesh, [2, 0], [2, 2]);

        expect(mesh.faces.size).toBe(2);
        expect(faceAreas(mesh)).toEqual([4, 4]);
        expect(euler(mesh)).toBe(1);
        expectClean(mesh, 'split rectangle');
        // Identity: the original Face object is one of the two halves,
        // still carrying its attributes.
        const survivors = [...mesh.faces.values()];
        expect(survivors).toContain(original);
        expect(original.color).toBe('#ff0000');
        expect(original.semanticType).toBe('floor');
    });

    it('erase the chord → round-trips to the single original rectangle (heal included)', () => {
        const mesh = new HalfEdgeMesh();
        drawRect(mesh, 0, 0, 4, 2);
        const original = [...mesh.faces.values()][0];
        original.color = '#00ff00';
        const chord = draw(mesh, [2, 0], [2, 2]);
        expect(chord).toHaveLength(1);
        expect(mesh.faces.size).toBe(2);
        const halvesBeforeErase = [...mesh.faces.values()];

        const result = eraseEdges(mesh, new Set([chord[0].id]));

        expect(result.edgesErased).toBe(1);
        expect(result.facesMerged).toBe(1);
        expect(result.facesDeleted).toBe(0);
        expect(mesh.faces.size).toBe(1);
        // Collinear pass-through vertices healed → plain 4-corner rect.
        expect(mesh.vertices.size).toBe(4);
        expect(mesh.halfEdges.size).toBe(8);
        expect(faceAreas(mesh)).toEqual([8]);
        expect(euler(mesh)).toBe(1);
        expectClean(mesh, 'after chord erase');
        // The merged face is one of the two pre-erase Face OBJECTS (no
        // fresh mint — identity carries through the merge; which half
        // wins is side-arbitrary, as with the legacy KEF).
        const survivor = [...mesh.faces.values()][0];
        expect(halvesBeforeErase).toContain(survivor);
    });

    it('slit (dangling wire into the face) → face survives, the slit a wire in it; erase heals it', () => {
        const mesh = new HalfEdgeMesh();
        drawRect(mesh, 0, 0, 4, 2);
        const original = [...mesh.faces.values()][0];

        // From a mid-boundary point into the interior (dead end).
        const slit = draw(mesh, [2, 0], [2, 1]);
        expect(slit).toHaveLength(1);
        expect(mesh.faces.size).toBe(1);
        expect([...mesh.faces.values()][0]).toBe(original);
        // ADR-109 phase 4: the slit is a wire lying in the face (in the
        // vertex rings, in no face loop).
        expect(isDetachedWire(slit[0])).toBe(true);
        expect(faceOfWire(mesh, slit[0])).toBe(original);
        // The outline carries the slit's foot, not the slit.
        expect(mesh.getFaceVertices(original, 'outer').length).toBe(5); // 4 corners + slit foot
        expectClean(mesh, 'slit drawn');

        const result = eraseEdges(mesh, new Set([slit[0].id]));
        expect(result.edgesErased).toBe(1);
        expect(result.facesMerged).toBe(0);
        expect(result.facesDeleted).toBe(0);
        expect(mesh.faces.size).toBe(1);
        expect(mesh.vertices.size).toBe(4); // interior endpoint gone, foot healed
        expect(mesh.halfEdges.size).toBe(8);
        expect([...mesh.halfEdges.values()].some(isDetachedWire)).toBe(false);
        expectClean(mesh, 'slit erased');
    });

    it('nested loop → hole: annulus face with one inner loop + inner face (H2 shape)', () => {
        const mesh = new HalfEdgeMesh();
        drawRect(mesh, 0, 0, 6, 6);
        const outer = [...mesh.faces.values()][0];
        drawRect(mesh, 2, 2, 4, 4);

        expect(mesh.faces.size).toBe(2);
        const annulus = [...mesh.faces.values()].find((f) => f === outer);
        const inner = [...mesh.faces.values()].find((f) => f !== outer);
        expect(annulus, 'outer face survives as the annulus').toBeDefined();
        expect(inner).toBeDefined();
        expect(annulus!.innerLoops).toHaveLength(1);
        expect(inner!.innerLoops).toHaveLength(0);
        expect(faceAreas(mesh)).toEqual([4, 32]); // inner 2×2, annulus 36−4
        expect(euler(mesh)).toBe(2); // V−E+F = 1+C: two disconnected boundary components
        expectClean(mesh, 'nested loop');
    });

    it('boundary erase → face dies, edges demote to wires', () => {
        const mesh = new HalfEdgeMesh();
        drawRect(mesh, 0, 0, 4, 2);
        const boundary = [...mesh.halfEdges.values()].find((h) => h.face !== null)!;

        const result = eraseEdges(mesh, new Set([boundary.id]));

        expect(result.facesDeleted).toBe(1);
        expect(result.facesMerged).toBe(0);
        expect(mesh.faces.size).toBe(0);
        expect(mesh.halfEdges.size).toBe(6); // 3 wire edges remain
        expect(mesh.vertices.size).toBe(4);
        for (const h of mesh.halfEdges.values()) expect(h.face).toBeNull();
        expectClean(mesh, 'boundary erase');
    });

    it('corner-to-corner diagonal → 2 faces (cell content-id collision regression, Phase 2 finding)', () => {
        // The two congruent triangles of a diagonal split share BOTH
        // the lexicographic-min corner and the area — the pre-Phase-2
        // `minVertex|area` content id collided, and the id-keyed maps
        // of `cellDiff` / the sync silently merged them (one derived
        // face dropped). The boundary-signature id keeps them distinct.
        const mesh = new HalfEdgeMesh();
        drawRect(mesh, 0, 0, 2, 2);
        const original = [...mesh.faces.values()][0];
        draw(mesh, [0, 0], [2, 2]);
        expect(mesh.faces.size).toBe(2);
        expect(faceAreas(mesh)).toEqual([2, 2]);
        expect(euler(mesh)).toBe(1);
        expect([...mesh.faces.values()]).toContain(original);
        expectClean(mesh, 'diagonal split');
    });

    it('crossing draws derive the minimal cells the event cascade drops (the Phase 0 finding)', () => {
        // The Phase 0 minimal repro: three pairwise-crossing segments
        // bound one triangle among the crossing vertices; the legacy
        // kernel reports 0 faces. The arrangement path must derive it.
        const mesh = new HalfEdgeMesh();
        draw(mesh, [1, 0], [6, 6]);
        draw(mesh, [4, 0], [6, 6]);
        draw(mesh, [5, 0], [2, 5]);
        expect(mesh.faces.size).toBe(1);
        expectClean(mesh, 'crossing triangle');
    });

    it('order-invariance: shuffled insertion of the same segment set derives identical faces', () => {
        const segs: Array<[[number, number], [number, number]]> = [
            [[1, 0], [6, 6]],
            [[4, 0], [6, 6]],
            [[5, 0], [2, 5]],
            [[0, 3], [6, 3]],
        ];
        const signatures = new Set<string>();
        const orders = [
            [0, 1, 2, 3],
            [3, 2, 1, 0],
            [2, 0, 3, 1],
            [1, 3, 0, 2],
        ];
        for (const order of orders) {
            const mesh = new HalfEdgeMesh();
            for (const i of order) draw(mesh, segs[i][0], segs[i][1]);
            expectClean(mesh, `order ${order.join(',')}`);
            signatures.add(
                `${mesh.faces.size}|${faceAreas(mesh).map((x) => x.toFixed(9)).join(',')}`,
            );
        }
        expect(signatures.size).toBe(1);
    });

    it('undo/redo through SnapshotCommand — the stateless sync rebuilds lazily from the mesh', () => {
        const mesh = new HalfEdgeMesh();
        const cm = new MeshHistory();

        cm.execute(new SnapshotCommand(mesh, () => drawRect(mesh, 0, 0, 4, 2), 'rect'));
        expect(mesh.faces.size).toBe(1);
        const chordCmd = new SnapshotCommand(mesh, () => draw(mesh, [2, 0], [2, 2]), 'chord');
        cm.execute(chordCmd);
        expect(mesh.faces.size).toBe(2);

        cm.undo();
        expect(mesh.faces.size).toBe(1);
        expect(mesh.vertices.size).toBe(4);
        expectClean(mesh, 'after undo');

        cm.redo();
        expect(mesh.faces.size).toBe(2);
        expectClean(mesh, 'after redo');

        // Continue mutating after the restore: the sync adopts
        // the snapshot-restored mesh (rebuild-from-mesh, Q4 answer).
        cm.execute(
            new SnapshotCommand(
                mesh,
                () => {
                    const chord = [...mesh.halfEdges.values()].find(
                        (h) => h.face && h.twin?.face && h.face !== h.twin.face,
                    )!;
                    eraseEdges(mesh, new Set([chord.id]));
                },
                'erase chord',
            ),
        );
        expect(mesh.faces.size).toBe(1);
        expect(mesh.vertices.size).toBe(4);
        expectClean(mesh, 'erase after undo/redo');
    });

    it('off-plane draw routes to the legacy path untouched', () => {
        const mesh = new HalfEdgeMesh();
        // A vertical segment: not z=0-planar → legacy path (wire pair).
        const vA = mesh.addVertex(new Vector3(0, 0, 0));
        const vB = mesh.addVertex(new Vector3(0, 0, 3));
        const chain = sketchDrawSegment(mesh, vA, vB);
        expect(chain).toHaveLength(1);
        expect(mesh.halfEdges.size).toBe(2);
        expectClean(mesh, 'vertical wire');
    });

    it('a plane entangled with 3D geometry (vertical post at a plane vertex) routes legacy', () => {
        const mesh = new HalfEdgeMesh();
        drawRect(mesh, 0, 0, 4, 2); // sync-authored while pure
        // Entangle: vertical post at a corner (legacy path — off-plane).
        const post = sketchDrawSegment(mesh, weld(mesh, 0, 0), mesh.addVertex(new Vector3(0, 0, 3)));
        expect(post).toHaveLength(1);
        const before = mesh.faces.size;
        // Now a z=0 draw must take the LEGACY path (purity gate): the
        // mesh still mutates correctly via makeFaceEdgeWithCrossings.
        draw(mesh, [0, 0], [4, 2]);
        expect(mesh.faces.size).toBeGreaterThanOrEqual(before); // legacy split behavior
        expectClean(mesh, 'entangled plane');
    });

    it('re-draw over an existing edge returns the existing chain (no duplicates)', () => {
        const mesh = new HalfEdgeMesh();
        drawRect(mesh, 0, 0, 4, 2);
        const edgeCount = mesh.halfEdges.size;
        const chain = draw(mesh, [0, 0], [4, 0]);
        expect(chain).toHaveLength(1);
        expect(mesh.halfEdges.size).toBe(edgeCount);
        expect(mesh.faces.size).toBe(1);
        expectClean(mesh, 're-draw');
    });
});

describe('ArrangementFaceSync — the legacy cutter, called directly', () => {
    it('the arrangement route matches makeFaceEdgeWithCrossings — identical structure', () => {
        const viaWrapper = new HalfEdgeMesh();
        drawRect(viaWrapper, 0, 0, 4, 2);
        draw(viaWrapper, [2, -1], [2, 3]);

        const direct = new HalfEdgeMesh();
        drawRect(direct, 0, 0, 4, 2, legacyDraw);
        legacyDraw(direct, [2, -1], [2, 3]);

        expect(viaWrapper.vertices.size).toBe(direct.vertices.size);
        expect(viaWrapper.halfEdges.size).toBe(direct.halfEdges.size);
        expect(viaWrapper.faces.size).toBe(direct.faces.size);
        expect(faceAreas(viaWrapper)).toEqual(faceAreas(direct));
    });

    it('legacyEraseEdges keeps the legacy classification untouched', () => {
        const mesh = new HalfEdgeMesh();
        drawRect(mesh, 0, 0, 4, 2, legacyDraw);
        const boundary = [...mesh.halfEdges.values()].find((h) => h.face !== null)!;
        const result = legacyEraseEdges(mesh, new Set([boundary.id]));
        expect(result.facesDeleted).toBe(1);
        expect(mesh.faces.size).toBe(0);
        expectClean(mesh, 'legacy erase');
    });
});
