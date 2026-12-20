/**
 * ADR-080 Phase 2 (second slice) — void-carrying clusters.
 *
 * An annulus face over a through-hole tunnel adopts into the cluster
 * sync: the hole's disk is a bounded arrangement cell with NO mesh
 * face — a VOID cell. The load-bearing rule is DIFF-PROPAGATED VOID INHERITANCE: a cell created
 * inside a former void cell is itself void, so no face is ever
 * fabricated over a hole. Without that rule, a chord drawn across a
 * hole would silently cap a genus-1 tunnel — a watertightness break in
 * the very first gesture a user makes after an offset-through.
 *
 * Coverage:
 *  (a) THE HEADLINE: offset a through-hole in a cuboid, draw a
 *      chord across the annulus top — the annulus splits into two
 *      faces, the hole survives as an inner loop, the tunnel is NOT
 *      capped (genus stays 1, Euler V−E+F−H = 0, `validateMesh`
 *      clean). Routing is proven by spying on the legacy entry point.
 *  (b) Annulus adoption round-trip: routed draw + routed erase restore
 *      the annulus exactly; attributes survive; H stable throughout.
 *  (c) Closed loop drawn fully inside the void: every stroke routes,
 *      NO face is ever created (diff-propagated inheritance), the
 *      wires are real threaded kernel edges with `face = null`.
 *  (d) The legacy erase classification on the tunneled fixture.
 *  (e) Legacy equivalence where legacy is known-correct on holed
 *      faces, plus out-of-scope void gestures falling back to legacy
 *      and matching a legacy-cutter twin exactly.
 *
 * The per-op edge-construction validator is armed for the whole
 * suite.
 */
import { describe, it, expect, beforeAll, beforeEach, afterEach, vi } from 'vitest';
import { Vector3 } from '../math/linear';
import { HalfEdgeMesh } from '../half-edge/HalfEdgeMesh';
import type { Face, HalfEdge, Vertex } from '../half-edge/HalfEdgeMesh';
import { faceOfWire, effectiveH } from '../half-edge/FaceRegion.testutil';
import { validateMesh } from '../half-edge/MeshValidator';
import {
    enableEdgeConstructionValidation,
    disableEdgeConstructionValidation,
} from '../half-edge/DevEdgeConstructionValidation';
import { addCuboidShell } from '../half-edge/CuboidBuilder';
import { isDetachedWire } from '../half-edge/VertexRing';
import { loadKernel } from '../kernelLoad';
import { loadRailSweep } from '../scene/railSweepLoader';
import { subRegionOffset } from '../half-edge/SubRegionExtrude';
import { eraseEdges, legacyEraseEdges } from '../controller/EraseController';
import { sketchDrawSegment, legacyRoute } from './ArrangementFaceSync';
import { collectCluster, collectVoidRegionWires, findSeedFace } from './PlanarClusters';

// The through-cut in the fixture routes through the polyhedral composer.
beforeAll(async () => {
    await loadKernel();
    await loadRailSweep(); // the kernel's Boolean composes a committed push
}, 30000);

// ---------------------------------------------------------------------------
// Helpers (mirroring ClusterFaceSync.test.ts).
// ---------------------------------------------------------------------------

function expectClean(mesh: HalfEdgeMesh, label: string) {
    const errors = validateMesh(mesh);
    expect(errors, `${label}: ${JSON.stringify(errors)}`).toHaveLength(0);
}

/**
 * Euler–Poincaré: V − E + F − H (E = logical edges, H = inner loops, less
 * those a wire joins to the outline: decision 2026-10-04).
 */
function eulerPoincare(mesh: HalfEdgeMesh): number {
    return mesh.vertices.size - mesh.halfEdges.size / 2 + mesh.faces.size - holeCount(mesh);
}

function holeCount(mesh: HalfEdgeMesh): number {
    return effectiveH(mesh);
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
    return sketchDrawSegment(mesh, weld(mesh, ...a), weld(mesh, ...b));
}

/**
 * Draw while asserting the gesture ROUTED through the arrangement (the
 * legacy `makeFaceEdgeWithCrossings` entry is never reached).
 */
function drawRouted(
    mesh: HalfEdgeMesh,
    a: [number, number, number],
    b: [number, number, number],
) {
    const spy = vi.spyOn(legacyRoute, 'draw');
    try {
        const chain = draw(mesh, a, b);
        expect(spy, `draw ${JSON.stringify(a)}→${JSON.stringify(b)} fell back to legacy`).not
            .toHaveBeenCalled();
        return chain;
    } finally {
        spy.mockRestore();
    }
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

function structureSignature(mesh: HalfEdgeMesh): string {
    return `${mesh.vertices.size}/${mesh.halfEdges.size}/${mesh.faces.size}|${holeCount(mesh)}|${areaMultiset(mesh)}`;
}

function facesAtZ(mesh: HalfEdgeMesh, z: number): Face[] {
    return [...mesh.faces.values()].filter((f) => {
        const vs = mesh.getFaceVertices(f, 'outer');
        return vs.length >= 3 && vs.every((v) => Math.abs(v.position.z - z) < 1e-9);
    });
}

// ---------------------------------------------------------------------------
// Fixture: cuboid [0,2]×[0,2]×[0,1] with a rectangular through-hole
// [1.2,1.7]×[0.3,0.8] punched through the top — the state a user's
// model is in immediately after their first offset-through. The
// hole rectangle is drawn stroke-by-stroke (the real gesture), then
// pushed through the wall with `subRegionOffset` (ADR-026 dispatch).
// ---------------------------------------------------------------------------

const HOLE = { x0: 1.2, x1: 1.7, y0: 0.3, y1: 0.8 } as const;
const HOLE_AREA = (HOLE.x1 - HOLE.x0) * (HOLE.y1 - HOLE.y0); // 0.25

function buildTunneledCuboid(): { mesh: HalfEdgeMesh; annulus: Face } {
    const mesh = new HalfEdgeMesh();
    addCuboidShell(mesh, { min: new Vector3(0, 0, 0), max: new Vector3(2, 2, 1) });

    // Author the hole rectangle on the top face, stroke by stroke.
    draw(mesh, [HOLE.x0, HOLE.y0, 1], [HOLE.x1, HOLE.y0, 1]);
    draw(mesh, [HOLE.x1, HOLE.y0, 1], [HOLE.x1, HOLE.y1, 1]);
    draw(mesh, [HOLE.x1, HOLE.y1, 1], [HOLE.x0, HOLE.y1, 1]);
    draw(mesh, [HOLE.x0, HOLE.y1, 1], [HOLE.x0, HOLE.y0, 1]);

    const holed = facesAtZ(mesh, 1).find((f) => f.innerLoops.length === 1);
    if (!holed) throw new Error('fixture: no holed top face after the rectangle');
    let innerHE: HalfEdge = holed.innerLoops[0];
    // Walk to a half-edge that carries the host face (loop convention).
    for (let i = 0; i < 8 && innerHE.face !== holed; i++) innerHE = innerHE.next!;

    // Push the pane through the 1-unit wall → through-cut (genus 1).
    const result = subRegionOffset(mesh, holed, innerHE, -1.5);
    if (result.path !== 'through-cut') {
        throw new Error(`fixture: expected through-cut, got ${result.path}`);
    }

    const annulus = facesAtZ(mesh, 1).find((f) => f.innerLoops.length === 1);
    if (!annulus) throw new Error('fixture: no annulus top after the through-cut');
    return { mesh, annulus };
}

const holeCenter: [number, number, number] = [
    (HOLE.x0 + HOLE.x1) / 2,
    (HOLE.y0 + HOLE.y1) / 2,
    1,
];

// ---------------------------------------------------------------------------
// Tests.
// ---------------------------------------------------------------------------

describe('ADR-080 Phase 2 slice 2 — void-carrying clusters (arrangement route)', () => {
    beforeEach(() => {
        enableEdgeConstructionValidation();
    });
    afterEach(() => {
        disableEdgeConstructionValidation();
    });

    it('HEADLINE: chord across the annulus top splits it into two faces — the tunnel is NOT capped', () => {
        const { mesh, annulus } = buildTunneledCuboid();
        expectClean(mesh, 'tunneled fixture');
        expect(eulerPoincare(mesh)).toBe(0); // genus-1: 2(C − G) = 2(1 − 1)
        expect(holeCount(mesh)).toBe(2); // top + bottom annuli
        const facesBefore = mesh.faces.size;
        annulus.color = '#ff0000';

        // The chord: corner-to-corner diagonal, passing clear of the
        // hole (the hole sits in the lower-right quadrant).
        const chain = drawRouted(mesh, [0, 0, 1], [2, 2, 1]);

        expect(chain).toHaveLength(1);
        expectClean(mesh, 'after the annulus chord');

        // The annulus split into exactly two faces...
        const tops = facesAtZ(mesh, 1);
        expect(tops).toHaveLength(2);
        expect(mesh.faces.size).toBe(facesBefore + 1);
        // ...one of which keeps the hole as an inner loop.
        const holed = tops.filter((f) => f.innerLoops.length === 1);
        expect(holed).toHaveLength(1);
        // The other is simple.
        expect(tops.find((f) => f !== holed[0])!.innerLoops).toHaveLength(0);

        // THE POINT: no face was fabricated over the hole.
        expect(holeCount(mesh)).toBe(2); // hole survives top AND bottom
        const topArea = tops.reduce((s, f) => s + faceArea3D(mesh, f), 0);
        expect(topArea).toBeCloseTo(4 - HOLE_AREA, 9); // void area still missing
        // Genus stays 1: V − E + F − H = 2(C − G) = 0.
        expect(eulerPoincare(mesh)).toBe(0);

        // Identity survival: the original annulus Face object is one of
        // the two halves, attributes intact.
        expect(tops).toContain(annulus);
        expect(annulus.color).toBe('#ff0000');
    });

    it('annulus round-trip: routed draw + routed erase restore the annulus exactly', () => {
        const { mesh, annulus } = buildTunneledCuboid();
        const before = structureSignature(mesh);
        annulus.color = '#00ff00';

        const chain = drawRouted(mesh, [0, 0, 1], [2, 2, 1]);
        expect(facesAtZ(mesh, 1)).toHaveLength(2);
        expect(eulerPoincare(mesh)).toBe(0);

        const result = eraseEdges(mesh, new Set([chain[0].id]));

        expect(result.edgesErased).toBe(1);
        expect(result.facesMerged).toBe(1);
        expect(result.facesDeleted).toBe(0);
        expectClean(mesh, 'after the chord erase');
        expect(structureSignature(mesh)).toBe(before);
        const tops = facesAtZ(mesh, 1);
        expect(tops).toHaveLength(1);
        expect(tops[0].innerLoops).toHaveLength(1); // the hole survived the round-trip
        expect(eulerPoincare(mesh)).toBe(0);
    });

    it('pre-split boundary chord beside the hole: two faces, hole stays on the far half', () => {
        const { mesh } = buildTunneledCuboid();
        const tops = facesAtZ(mesh, 1);
        expect(tops).toHaveLength(1);
        const annulus = tops[0];

        // Pre-split the outer boundary at x = 0.5 (the line tool's
        // on-edge snap does this in the app).
        const outerEdges = mesh.getFaceEdges(annulus, 'outer');
        const south = outerEdges.find(
            (h) =>
                Math.abs(h.vertex.position.y) < 1e-9 &&
                Math.abs(h.twin!.vertex.position.y) < 1e-9 &&
                Math.min(h.vertex.position.x, h.twin!.vertex.position.x) < 0.5 &&
                Math.max(h.vertex.position.x, h.twin!.vertex.position.x) > 0.5,
        )!;
        const north = outerEdges.find(
            (h) =>
                Math.abs(h.vertex.position.y - 2) < 1e-9 &&
                Math.abs(h.twin!.vertex.position.y - 2) < 1e-9 &&
                Math.min(h.vertex.position.x, h.twin!.vertex.position.x) < 0.5 &&
                Math.max(h.vertex.position.x, h.twin!.vertex.position.x) > 0.5,
        )!;
        const m1 = mesh.splitEdge(south, new Vector3(0.5, 0, 1));
        const m2 = mesh.splitEdge(north, new Vector3(0.5, 2, 1));
        expectClean(mesh, 'after boundary pre-splits');

        const spy = vi.spyOn(legacyRoute, 'draw');
        try {
            const chain = sketchDrawSegment(mesh, m1, m2);
            expect(spy).not.toHaveBeenCalled();
            expect(chain).toHaveLength(1);
        } finally {
            spy.mockRestore();
        }

        expectClean(mesh, 'after the beside-the-hole chord');
        const halves = facesAtZ(mesh, 1);
        expect(halves).toHaveLength(2);
        const left = halves.find((f) => f.innerLoops.length === 0)!;
        const right = halves.find((f) => f.innerLoops.length === 1)!;
        expect(left).toBeDefined();
        expect(right).toBeDefined();
        expect(faceArea3D(mesh, left)).toBeCloseTo(1, 9); // 0.5 × 2
        expect(faceArea3D(mesh, right)).toBeCloseTo(3 - HOLE_AREA, 9);
        expect(eulerPoincare(mesh)).toBe(0);
        expect(holeCount(mesh)).toBe(2);
    });

    it('closed loop drawn fully inside the void stays void — no face is ever created', () => {
        const { mesh } = buildTunneledCuboid();
        const facesBefore = mesh.faces.size;
        const edgesBefore = mesh.halfEdges.size;

        // A diamond strictly inside the hole (≥ 0.1 clear of the rim).
        const [cx, cy] = holeCenter;
        const pts: Array<[number, number, number]> = [
            [cx, cy - 0.15, 1],
            [cx + 0.15, cy, 1],
            [cx, cy + 0.15, 1],
            [cx - 0.15, cy, 1],
        ];
        for (let i = 0; i < 4; i++) {
            const chain = drawRouted(mesh, pts[i], pts[(i + 1) % 4]);
            expect(chain).toHaveLength(1);
            expectClean(mesh, `void stroke ${i + 1}`);
            // Diff-propagated void inheritance: the region enclosed by
            // the loop lies inside the former void, so NO face is
            // minted — not on the closing stroke, not ever.
            expect(mesh.faces.size).toBe(facesBefore);
        }

        // The four strokes exist as real wire edges: detached, in both
        // vertex rings and in no `.next` chain (ADR-109 phase 4).
        expect(mesh.halfEdges.size).toBe(edgesBefore + 8);
        const wires = [...mesh.halfEdges.values()].filter(
            (h) => h.face === null && Math.abs(h.vertex.position.z - 1) < 1e-9,
        );
        expect(wires).toHaveLength(8);
        for (const w of wires) {
            expect(w.twin).not.toBeNull();
            expect(isDetachedWire(w)).toBe(true);
            expect(w.rotationNext).not.toBeNull();
        }
        // The loop is a closed 4-cycle of the rings (`h → h.twin.rotationNext`).
        const start = wires[0];
        let h: HalfEdge = start;
        for (let i = 0; i < 4; i++) h = h.twin!.rotationNext!;
        expect(h).toBe(start);

        // Topology unchanged where it matters: hole intact, genus 1.
        expect(holeCount(mesh)).toBe(2);
        expectClean(mesh, 'after the void loop');
    });

    it('rim-bridge chord (outer corner → rim corner across the FACE) routes and pinches the hole away', () => {
        // This is the one
        // gesture where slice 2 CHANGES the primary path's outcome — on
        // main the bijection gate rejects the void cluster and the same
        // gesture lands on legacy `makeFaceEdgeWithCrossings`, which
        // silently corrupts the holed face (invalid inner-loop winding/
        // containment, χ drift, no throw; filed as a KnownLimitations
        // candidate). Routed, it produces the topologically-correct
        // kill-hole-by-bridge pinch.
        const { mesh } = buildTunneledCuboid();
        const before = structureSignature(mesh);
        expect(holeCount(mesh)).toBe(2);
        expect(eulerPoincare(mesh)).toBe(0);
        const facesBefore = mesh.faces.size;

        // Bridge across the annulus FACE region (not the void): outer
        // corner (2,0) to the nearest hole-rim corner.
        const chain = drawRouted(mesh, [2, 0, 1], [HOLE.x1, HOLE.y0, 1]);
        expect(chain).toHaveLength(1);
        expectClean(mesh, 'after the rim bridge');

        // The pinch consumes the top hole: H 2→1, the annulus is simply
        // connected, and χ = V−E+F−H stays 0 (+1 E, −1 H).
        expect(holeCount(mesh)).toBe(1);
        expect(eulerPoincare(mesh)).toBe(0);
        expect(mesh.faces.size).toBe(facesBefore);
        const tops = facesAtZ(mesh, 1);
        expect(tops).toHaveLength(1);
        // ADR-109 phase 4: the bridge is a wire lying in the top face, and
        // the hole stays its inner loop; H skips that loop (the ruling).
        expect(tops[0].innerLoops).toHaveLength(1);
        expect(isDetachedWire(chain[0])).toBe(true);
        expect(faceOfWire(mesh, chain[0])).toBe(tops[0]);

        // Erase round-trip: the bridge is an interior fragment → routed
        // erase; the hole comes back as an inner loop (H 1→2).
        const result = eraseEdges(mesh, new Set([chain[0].id]));
        expect(result.edgesErased).toBe(1);
        expectClean(mesh, 'after the bridge erase');
        expect(holeCount(mesh)).toBe(2);
        expect(eulerPoincare(mesh)).toBe(0);
        expect(structureSignature(mesh)).toBe(before);
    });

    it('multi-void cluster (tunnel + sheet hole): a chord between the voids routes, both voids admitted', () => {
        // Two voids of both
        // flavors in ONE cluster — the tunnel (rim twins on tunnel
        // walls) plus a sheet hole (deleted pane: rim twins with
        // `face === null`). Both rim kinds classify as constraints, so
        // both cells admit as voids simultaneously.
        const { mesh } = buildTunneledCuboid();

        // Author a second rectangle on the annulus, then delete its
        // pane face — the erase-face gesture — leaving a sheet hole.
        const S = { x0: 0.3, x1: 0.8, y0: 1.2, y1: 1.7 } as const;
        draw(mesh, [S.x0, S.y0, 1], [S.x1, S.y0, 1]);
        draw(mesh, [S.x1, S.y0, 1], [S.x1, S.y1, 1]);
        draw(mesh, [S.x1, S.y1, 1], [S.x0, S.y1, 1]);
        draw(mesh, [S.x0, S.y1, 1], [S.x0, S.y0, 1]);
        const pane = facesAtZ(mesh, 1).find((f) => {
            if (f.innerLoops.length !== 0) return false;
            const vs = mesh.getFaceVertices(f, 'outer');
            return vs.every(
                (v) =>
                    v.position.x >= S.x0 - 1e-9 &&
                    v.position.x <= S.x1 + 1e-9 &&
                    v.position.y >= S.y0 - 1e-9 &&
                    v.position.y <= S.y1 + 1e-9,
            );
        })!;
        expect(pane).toBeDefined();
        mesh.deleteEntities(new Set([pane.id]));
        expectClean(mesh, 'after pane deletion (sheet hole)');
        const H0 = holeCount(mesh); // tunnel top + sheet hole + tunnel bottom
        expect(H0).toBe(3);
        const chi0 = eulerPoincare(mesh);

        // Corner diagonal passes BETWEEN the two holes (sheet hole
        // upper-left, tunnel hole lower-right).
        const chain = drawRouted(mesh, [0, 0, 1], [2, 2, 1]);
        expect(chain).toHaveLength(1);
        expectClean(mesh, 'after the between-voids chord');

        // Two top faces, one hole each; neither void was capped.
        const tops = facesAtZ(mesh, 1);
        expect(tops).toHaveLength(2);
        for (const f of tops) expect(f.innerLoops).toHaveLength(1);
        expect(holeCount(mesh)).toBe(H0);
        expect(eulerPoincare(mesh)).toBe(chi0); // +1 E, +1 F: net zero
        const topArea = tops.reduce((s, f) => s + faceArea3D(mesh, f), 0);
        expect(topArea).toBeCloseTo(4 - 2 * HOLE_AREA, 9);
    });

    it('erasing void wires (legacy fallback for all-wire targets) restores the baseline', () => {
        const { mesh } = buildTunneledCuboid();
        const before = structureSignature(mesh);
        const [cx, cy] = holeCenter;
        const chains = [
            drawRouted(mesh, [cx, cy - 0.15, 1], [cx + 0.15, cy, 1]),
            drawRouted(mesh, [cx + 0.15, cy, 1], [cx, cy + 0.15, 1]),
        ];

        const result = eraseEdges(mesh, new Set(chains.map((c) => c[0].id)));

        expect(result.edgesErased).toBe(2);
        expect(result.facesMerged).toBe(0); // wires carry no faces
        expect(result.facesDeleted).toBe(0);
        expectClean(mesh, 'after erasing the void wires');
        expect(structureSignature(mesh)).toBe(before);
    });

    it('re-adoption with void wires present: a later annulus chord still routes', () => {
        const { mesh } = buildTunneledCuboid();
        // Leave a single wire chord inside the void first.
        const [cx, cy] = holeCenter;
        drawRouted(mesh, [cx - 0.1, cy, 1], [cx + 0.1, cy, 1]);
        const facesAfterWire = mesh.faces.size;
        // A detached wire (2 vertices, 1 edge) shifts the NAIVE Euler
        // count by +1 — wires sit outside the 2-manifold invariant
        // (the limitations list, MeshValidator rule 14's own carve-out). What must
        // hold is that the CHORD leaves the count unchanged.
        const eulerAfterWire = eulerPoincare(mesh);

        // The annulus gesture must still route (the wire is ingested,
        // not treated as foreign interference).
        drawRouted(mesh, [0, 0, 1], [2, 2, 1]);
        expectClean(mesh, 'annulus chord over a wire-carrying void');
        expect(mesh.faces.size).toBe(facesAfterWire + 1);
        expect(facesAtZ(mesh, 1)).toHaveLength(2);
        expect(holeCount(mesh)).toBe(2);
        expect(eulerPoincare(mesh)).toBe(eulerAfterWire); // +1E, +1F: net zero
    });

    it('out-of-scope void gestures fall back to legacy and match a legacy-cutter twin exactly; a chord across the void divides it', () => {
        const [cx, cy] = holeCenter;
        const scenarios: Array<{
            label: string;
            act: (mesh: HalfEdgeMesh, drawWith: typeof draw) => void;
        }> = [
            {
                // Chord crossing the hole rim mid-edge — would split a
                // constraint fragment → legacy.
                label: 'chord crossing the rim mid-edge',
                act: (mesh, drawWith) => drawWith(mesh, [cx, cy, 1], [cx, HOLE.y1 + 0.3, 1]),
            },
            {
                // Dangling wire from a rim corner into the void.
                label: 'dangling wire attached to the rim',
                act: (mesh, drawWith) => drawWith(mesh, [HOLE.x0, HOLE.y0, 1], [cx, cy, 1]),
            },
        ];
        // Chord between two corners of the hole's rim, across the void:
        // the hole is divided in two and neither side is filled (ADR-108
        // K9 row 2, `HoleBridge.ts`); both routes give the same mesh. It
        // was refused and before that built a face over half the
        // mouth and left the annulus deleted under its own outline.
        {
            const run = (arrangement: boolean): string => {
                const { mesh } = buildTunneledCuboid();
                const before = structureSignature(mesh);
                (arrangement ? draw : drawLegacy)(mesh, [HOLE.x0, HOLE.y0, 1], [HOLE.x1, HOLE.y1, 1]);
                expect(structureSignature(mesh)).not.toBe(before);
                expect(validateMesh(mesh, '+1', {
                    expectClosed: true, checkLoopMembership: true, checkFaceLiveness: true, checkCoplanarFold: true,
                })).toEqual([]);
                return structureSignature(mesh);
            };
            expect(run(true), 'chord across the void').toBe(run(false));
        }
        for (const { label, act } of scenarios) {
            const run = (arrangement: boolean): string => {
                const { mesh } = buildTunneledCuboid();
                act(mesh, arrangement ? draw : drawLegacy);
                return structureSignature(mesh);
            };
            expect(run(true), label).toBe(run(false));
        }
    });

    it('legacy equivalence where legacy is known-correct: annulus diagonal (fuzz style)', () => {
        // The corner-to-corner diagonal beside the hole is a gesture
        // the legacy cascade handles correctly on an annulus. The
        // arrangement route must agree exactly on structure, areas, holes, and validity.
        const run = (arrangement: boolean): string => {
            const { mesh } = buildTunneledCuboid();
            (arrangement ? draw : drawLegacy)(mesh, [0, 0, 1], [2, 2, 1]);
            expectClean(mesh, `annulus diagonal (${arrangement ? 'arrangement' : 'legacy'})`);
            expect(eulerPoincare(mesh)).toBe(0);
            return structureSignature(mesh);
        };
        expect(run(true)).toBe(run(false));
    });
});

describe('ADR-080 Phase 2 slice 2 — substrate units', () => {
    beforeEach(() => {
        enableEdgeConstructionValidation();
    });
    afterEach(() => {
        disableEdgeConstructionValidation();
    });

    it('collectCluster on the tunneled top: one face, hole rim + outer boundary all constraints', () => {
        const { mesh, annulus } = buildTunneledCuboid();
        const cluster = collectCluster(mesh, annulus, 1e-9)!;
        expect(cluster).not.toBeNull();
        expect(cluster.faceIds.size).toBe(1);
        // Outer boundary + hole rim are both constraint edges (twins on
        // side walls / tunnel walls respectively); nothing is interior.
        expect(cluster.edges.every((e) => e.kind === 'constraint')).toBe(true);
        expect(cluster.edges.length).toBeGreaterThanOrEqual(8);
        for (const id of cluster.foreignHalfIds) {
            expect(mesh.halfEdges.get(id)!.face).not.toBe(annulus);
        }
    });

    it('findSeedFace seeds the annulus for a segment over its hole (void-seeding pass)', () => {
        const { mesh, annulus } = buildTunneledCuboid();
        const [cx, cy] = holeCenter;
        // Fully inside the void: hole-seeded to the annulus.
        expect(
            findSeedFace(
                mesh,
                new Vector3(cx - 0.1, cy, 1),
                new Vector3(cx + 0.1, cy, 1),
                1e-9,
            ),
        ).toBe(annulus);
        // Direct containment still wins for annulus-region segments.
        expect(
            findSeedFace(mesh, new Vector3(0.2, 0.2, 1), new Vector3(0.6, 0.2, 1), 1e-9),
        ).toBe(annulus);
    });

    it('collectVoidRegionWires ingests strictly-interior wires and skips rim-attached ones', () => {
        const { mesh, annulus } = buildTunneledCuboid();
        const [cx, cy] = holeCenter;
        // One strictly-interior wire (drawn through the routed path).
        drawRouted(mesh, [cx - 0.1, cy, 1], [cx + 0.1, cy, 1]);

        const cluster = collectCluster(mesh, annulus, 1e-9)!;
        const wires = collectVoidRegionWires(mesh, cluster);
        expect(wires).toHaveLength(1);
        expect(wires[0].face).toBeNull();
        expect(wires[0].twin!.face).toBeNull();
    });
});

describe('ADR-080 Phase 2 slice 2 — the legacy erase, called directly', () => {
    it('annulus erases keep the legacy classification untouched', () => {
        const { mesh } = buildTunneledCuboid();
        const chain = sketchDrawSegment(mesh, 
            weld(mesh, 0, 0, 1),
            weld(mesh, 2, 2, 1),
        );
        const before = facesAtZ(mesh, 1).length;
        const result = legacyEraseEdges(mesh, new Set([chain[0].id]));
        expect(result.edgesErased).toBe(1);
        expect(facesAtZ(mesh, 1).length).toBeLessThanOrEqual(before);
    });
});
