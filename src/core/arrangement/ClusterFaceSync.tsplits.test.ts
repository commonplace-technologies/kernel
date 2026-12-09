/**
 * ADR-080 Phase 2 (third slice) — boundary T-splits + heal-erases as ONE
 * contract.
 *
 * A draw whose endpoint lands on a cluster-boundary (constraint) edge
 * mid-span T-SPLITS that boundary. Instead of aborting to legacy, the
 * mutation routes through the arrangement: the split constraint's lineage
 * (parent → two collinear children) is reconstructed in the SyncPlan and
 * validated PRE-MUTATION, and the paired 3D `mesh.splitEdge` runs in the
 * reconcile's constraint-surgery section — splitting BOTH the cluster-side
 * half and its foreign side-wall twin in lockstep, so the solid's side
 * faces stay consistent.
 *
 * Erasing an interior chord footed on a boundary T-split point is the same
 * contract mirrored in time: the
 * removal strands the split point as a degree-2 collinear boundary
 * pass-through, healed on the 3D mesh by the legacy, twin-verified
 * `mergeCollinearEdges` KVE — merging the two boundary children (cluster
 * side AND foreign side-wall side) back into one edge (guardrail (d)).
 *
 * Coverage:
 *  (1) T-split on an OUTER boundary — cell count, faces, validateMesh,
 *      Euler; routing proven by spying the legacy entry.
 *  (2) T-split on a holed (annulus) face beside a through-hole
 *      (guardrail (b)): the void survives via containment matching, NOT
 *      id matching — the tunnel is not capped, H is stable.
 *  (3) Heal-erase: erasing a boundary-footed chord merges two cells and
 *      KVE-heals the boundary point away.
 *  (4) T-split-then-heal ROUND-TRIP: returns to the original topology
 *      exactly (structure signature restored).
 *  (5) The legacy erase classification of a boundary-footed chord.
 *  (6) Adversarial: a T-split at a tolerance-ambiguous point near a
 *      vertex (at MODEL scale) hits the short-edge ambiguity bail and
 *      defers to legacy — it never guesses a sub-tolerance split.
 *
 * The per-op edge-construction validator is armed throughout.
 */
import { describe, it, expect, beforeAll, beforeEach, afterEach, vi } from 'vitest';
import { Vector3 } from '../math/linear';
import { HalfEdgeMesh } from '../half-edge/HalfEdgeMesh';
import type { Face, HalfEdge, Vertex } from '../half-edge/HalfEdgeMesh';
import { validateMesh } from '../half-edge/MeshValidator';
import {
    enableEdgeConstructionValidation,
    disableEdgeConstructionValidation,
} from '../half-edge/DevEdgeConstructionValidation';
import { addCuboidShell } from '../half-edge/CuboidBuilder';
import { loadKernel } from '../kernelLoad';
import { subRegionOffset } from '../half-edge/SubRegionExtrude';
import { eraseEdges, legacyEraseEdges } from '../controller/EraseController';
import { sketchDrawSegment, legacyRoute } from './ArrangementFaceSync';
import { loadRailSweep } from '../scene/railSweepLoader';

// The tunneled fixture (guardrail (b)) routes a through-cut via the composer.
beforeAll(async () => {
    await loadKernel(); await loadRailSweep();
}, 30000);

// ---------------------------------------------------------------------------
// Helpers.
// ---------------------------------------------------------------------------

function expectClean(mesh: HalfEdgeMesh, label: string) {
    const errors = validateMesh(mesh);
    expect(errors, `${label}: ${JSON.stringify(errors)}`).toHaveLength(0);
}

/** V − E + F (closed genus-0 shell ⇒ 2). */
function euler(mesh: HalfEdgeMesh): number {
    return mesh.vertices.size - mesh.halfEdges.size / 2 + mesh.faces.size;
}

/** Euler–Poincaré V − E + F − H. */
function eulerPoincare(mesh: HalfEdgeMesh): number {
    return euler(mesh) - holeCount(mesh);
}

function holeCount(mesh: HalfEdgeMesh): number {
    let H = 0;
    for (const f of mesh.faces.values()) H += f.innerLoops.length;
    return H;
}

/**
 * A FREE vertex minted at an arbitrary position (a non-pre-splitting
 * caller: the rectangle tool / imported geometry / a programmatic draw). When
 * this lands on a boundary edge interior it is the RAW T-split gesture the
 *  line tool's on-edge snap would otherwise pre-split.
 */
function raw(mesh: HalfEdgeMesh, x: number, y: number, z: number): Vertex {
    return mesh.addVertex(new Vector3(x, y, z));
}

/** Weld to an existing vertex (fixture authoring — reuses shared corners). */
function weld(mesh: HalfEdgeMesh, x: number, y: number, z: number): Vertex {
    const p = new Vector3(x, y, z);
    return mesh.findVertexAt(p, 1e-6) ?? mesh.addVertex(p);
}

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

/** Draw asserting the gesture ROUTED (never reached legacy). */
function drawRouted(mesh: HalfEdgeMesh, v1: Vertex, v2: Vertex): HalfEdge[] {
    const spy = vi.spyOn(legacyRoute, 'draw');
    try {
        const chain = sketchDrawSegment(mesh, v1, v2);
        expect(spy, 'gesture fell back to legacy').not.toHaveBeenCalled();
        return chain;
    } finally {
        spy.mockRestore();
    }
}

const HOLE = { x0: 1.2, x1: 1.7, y0: 0.3, y1: 0.8 } as const;
const HOLE_AREA = (HOLE.x1 - HOLE.x0) * (HOLE.y1 - HOLE.y0); // 0.25

/** Cuboid with a rectangular through-hole punched through the top. */
function buildTunneledCuboid(): { mesh: HalfEdgeMesh; annulus: Face } {
    const mesh = new HalfEdgeMesh();
    makeCuboid(mesh);
    sketchDrawSegment(mesh, weld(mesh, HOLE.x0, HOLE.y0, 1), weld(mesh, HOLE.x1, HOLE.y0, 1));
    sketchDrawSegment(mesh, weld(mesh, HOLE.x1, HOLE.y0, 1), weld(mesh, HOLE.x1, HOLE.y1, 1));
    sketchDrawSegment(mesh, weld(mesh, HOLE.x1, HOLE.y1, 1), weld(mesh, HOLE.x0, HOLE.y1, 1));
    sketchDrawSegment(mesh, weld(mesh, HOLE.x0, HOLE.y1, 1), weld(mesh, HOLE.x0, HOLE.y0, 1));
    const holed = facesAtZ(mesh, 1).find((f) => f.innerLoops.length === 1);
    if (!holed) throw new Error('fixture: no holed top face');
    let innerHE: HalfEdge = holed.innerLoops[0];
    for (let i = 0; i < 8 && innerHE.face !== holed; i++) innerHE = innerHE.next!;
    const result = subRegionOffset(mesh, holed, innerHE, -1.5);
    if (result.path !== 'through-cut') throw new Error(`fixture: expected through-cut, got ${result.path}`);
    const annulus = facesAtZ(mesh, 1).find((f) => f.innerLoops.length === 1);
    if (!annulus) throw new Error('fixture: no annulus top');
    return { mesh, annulus };
}

// ---------------------------------------------------------------------------
// Tests.
// ---------------------------------------------------------------------------

describe('ADR-080 Phase 2 slice 3 — boundary T-splits (arrangement route)', () => {
    beforeEach(() => {
        enableEdgeConstructionValidation();
    });
    afterEach(() => {
        disableEdgeConstructionValidation();
    });

    it('T-split both outer boundaries splits the top face — validator-clean, Euler holds', () => {
        const mesh = new HalfEdgeMesh();
        makeCuboid(mesh);
        const top = topFace(mesh);
        top.color = '#ff0000';
        top.semanticType = 'roof';
        const sideIds = new Set([...mesh.faces.keys()].filter((id) => id !== top.id));

        // Raw endpoints ON the south and north boundary edges (no pre-split):
        // (1,0,1) T-splits the south edge, (1,2,1) T-splits the north edge.
        const chain = drawRouted(mesh, raw(mesh, 1, 0, 1), raw(mesh, 1, 2, 1));

        expect(chain).toHaveLength(1);
        // 8 corners + 2 boundary split points (the redundant free draw
        // endpoints were superseded and cleaned up); +2 boundary edges,
        // +1 chord; +1 face.
        expect(mesh.vertices.size).toBe(10);
        expect(mesh.halfEdges.size / 2).toBe(15);
        expect(mesh.faces.size).toBe(7);
        expect(euler(mesh)).toBe(2);
        expectClean(mesh, 'raw T-split');

        const tops = facesAtZ(mesh, 1);
        expect(tops).toHaveLength(2);
        expect(tops).toContain(top); // identity + attributes survive
        expect(top.color).toBe('#ff0000');
        expect(top.semanticType).toBe('roof');
        for (const f of tops) {
            expect(faceArea3D(mesh, f)).toBeCloseTo(2, 9);
            const n = mesh.computePathNormal(mesh.getFaceVertices(f, 'outer'));
            expect(n.z).toBeGreaterThan(0.999);
        }
        for (const id of sideIds) expect(mesh.faces.has(id)).toBe(true);

        // The 3D side faces gained the boundary vertices too (paired
        // splitEdge): the south / north walls are now 5-gons, still valid.
        const southWall = [...mesh.faces.values()].find((f) => {
            const vs = mesh.getFaceVertices(f, 'outer');
            return vs.length >= 3 && vs.every((v) => Math.abs(v.position.y) < 1e-9);
        })!;
        expect(mesh.getFaceVertices(southWall, 'outer').length).toBe(5);
    });

    it('one-sided T-split (endpoint on a boundary, other end interior) routes', () => {
        // The gesture that USED to fall to legacy (leaving a disconnected
        // free vertex on the boundary). Routed, it properly T-splits the
        // south edge and drops a slit to the interior point.
        const mesh = new HalfEdgeMesh();
        makeCuboid(mesh);
        const chain = drawRouted(mesh, raw(mesh, 1, 0, 1), raw(mesh, 1, 1, 1));
        expect(chain).toHaveLength(1);
        expect(mesh.faces.size).toBe(6); // a dangling slit — no new face
        expect(euler(mesh)).toBe(2);
        expectClean(mesh, 'one-sided T-split slit');
        // The south boundary really split (the interior end is dangling).
        expect(mesh.findVertexAt(new Vector3(1, 0, 1), 1e-9)).not.toBeNull();
        const southWall = [...mesh.faces.values()].find((f) => {
            const vs = mesh.getFaceVertices(f, 'outer');
            return vs.length >= 3 && vs.every((v) => Math.abs(v.position.y) < 1e-9);
        })!;
        expect(mesh.getFaceVertices(southWall, 'outer').length).toBe(5);
    });

    it('guardrail (b): T-split a holed (annulus) face beside the hole — the void survives', () => {
        const { mesh, annulus } = buildTunneledCuboid();
        expectClean(mesh, 'tunneled fixture');
        expect(eulerPoincare(mesh)).toBe(0);
        expect(holeCount(mesh)).toBe(2); // top + bottom annuli
        const facesBefore = mesh.faces.size;
        annulus.color = '#00aa00';

        // T-split the OUTER south/north boundary at x = 0.5 (left of the
        // hole, which sits at x ∈ [1.2, 1.7]). This changes the boundary-
        // edge multiset of the face cells AROUND the void; the void cell's
        // own rim is untouched, but void survival must resolve by
        // CONTAINMENT (diff-propagated inheritance), not by assuming the
        // annulus cell's id survived — it did not (its outer boundary grew
        // two vertices). The tunnel must NOT be capped.
        const chain = drawRouted(mesh, raw(mesh, 0.5, 0, 1), raw(mesh, 0.5, 2, 1));

        expect(chain).toHaveLength(1);
        expectClean(mesh, 'annulus outer T-split');
        expect(mesh.faces.size).toBe(facesBefore + 1);

        const tops = facesAtZ(mesh, 1);
        expect(tops).toHaveLength(2);
        const holed = tops.filter((f) => f.innerLoops.length === 1);
        expect(holed).toHaveLength(1); // the hole stayed on exactly one half
        expect(tops.find((f) => f !== holed[0])!.innerLoops).toHaveLength(0);

        // THE GUARDRAIL: the void was not fabricated over.
        expect(holeCount(mesh)).toBe(2); // top hole survives, bottom untouched
        expect(eulerPoincare(mesh)).toBe(0); // genus stays 1
        const topArea = tops.reduce((s, f) => s + faceArea3D(mesh, f), 0);
        expect(topArea).toBeCloseTo(4 - HOLE_AREA, 9);
        const left = tops.find((f) => f.innerLoops.length === 0)!;
        expect(faceArea3D(mesh, left)).toBeCloseTo(1, 9); // 0.5 × 2, hole-free
        expect(tops).toContain(annulus);
        expect(annulus.color).toBe('#00aa00');
    });

    it('order-invariance: two crossing T-splits derive identical faces in either order', () => {
        const runOrder = (
            order: Array<[[number, number, number], [number, number, number]]>,
        ): string => {
            const mesh = new HalfEdgeMesh();
            makeCuboid(mesh);
            for (const [a, b] of order) {
                sketchDrawSegment(mesh, raw(mesh, ...a), raw(mesh, ...b));
            }
            expect(euler(mesh)).toBe(2);
            expectClean(mesh, `order ${JSON.stringify(order)}`);
            return areaMultiset(mesh);
        };
        const a = runOrder([
            [[1, 0, 1], [1, 2, 1]],
            [[0, 1, 1], [2, 1, 1]],
        ]);
        const b = runOrder([
            [[0, 1, 1], [2, 1, 1]],
            [[1, 0, 1], [1, 2, 1]],
        ]);
        expect(a).toBe(b);
    });

    it('same-edge multi-T-split in ONE gesture aborts to legacy (deferred scope boundary)', () => {
        // A single insert that plants TWO feet on ONE boundary constraint
        // — a segment collinear-overlapping the south edge with both feet
        // interior to it (the rectangle tool "straddle one long edge twice"
        // shape) — would split that constraint into THREE collinear
        // children. `deriveConstraintSplit` requires exactly two, so the
        // whole sync aborts to legacy (the gesture is also caught earlier
        // by the seed-containment gate, since a boundary-collinear draw has
        // no strictly-interior sample; `cands.length !== 2` is the
        // constraint-split-specific backstop). This is a DEFERRED scope
        // boundary: safe-by-abort, and
        // on a NON-holed face the legacy result is validateMesh-clean.
        const mesh = new HalfEdgeMesh();
        makeCuboid(mesh);
        const spy = vi.spyOn(legacyRoute, 'draw');
        try {
            // Both feet on the south boundary edge (y=0), interior to it.
            sketchDrawSegment(mesh, raw(mesh, 0.5, 0, 1), raw(mesh, 1.5, 0, 1));
            expect(spy, 'same-edge double-T-split did NOT fall back to legacy').toHaveBeenCalled();
        } finally {
            spy.mockRestore();
        }
        // The arrangement did not corrupt the mesh — legacy's (degenerate
        // but valid) result stands, validator-clean on this non-holed face.
        expectClean(mesh, 'same-edge double-T-split → legacy, non-holed');
        // (On a HOLED face the same legacy path is the corruption —
        // covered by its limitation regression; the
        // structural close is ADR-080 flag removal / Phase 3.)
    });
});

describe('ADR-080 Phase 2 slice 3 — heal-erases (arrangement route)', () => {
    beforeEach(() => {
        enableEdgeConstructionValidation();
    });
    afterEach(() => {
        disableEdgeConstructionValidation();
    });

    it('heal-erase merges two cells and KVEs the boundary split point away', () => {
        // Pre-split the boundary (the on-edge-snap workflow), draw the
        // dividing chord, then erase it: the removal strands the boundary
        // feet as degree-2 collinear pass-throughs, healed on the mesh.
        const mesh = new HalfEdgeMesh();
        makeCuboid(mesh);
        const top = topFace(mesh);
        const topEdges = mesh.getFaceEdges(top, 'outer');
        const south = topEdges.find(
            (h) => Math.abs(h.vertex.position.y) < 1e-9 && Math.abs(h.twin!.vertex.position.y) < 1e-9,
        )!;
        const north = topEdges.find(
            (h) => Math.abs(h.vertex.position.y - 2) < 1e-9 && Math.abs(h.twin!.vertex.position.y - 2) < 1e-9,
        )!;
        const m1 = mesh.splitEdge(south, new Vector3(1, 0, 1));
        const m2 = mesh.splitEdge(north, new Vector3(1, 2, 1));
        const chain = drawRouted(mesh, m1, m2);
        expect(mesh.faces.size).toBe(7);

        // The erase ROUTES: the arrangement KEF-merge derives from the
        // cell-diff, so `mesh.killEdge` (the LEGACY eraser's coplanar-merge
        // primitive) is never called.
        const killSpy = vi.spyOn(HalfEdgeMesh.prototype, 'killEdge');
        let result;
        try {
            result = eraseEdges(mesh, new Set([chain[0].id]));
            expect(killSpy, 'heal-erase fell back to the legacy killEdge path').not.toHaveBeenCalled();
        } finally {
            killSpy.mockRestore();
        }

        expect(result.edgesErased).toBe(1);
        expect(result.facesMerged).toBe(1);
        expect(result.facesDeleted).toBe(0);
        expect(mesh.faces.size).toBe(6);
        expect(mesh.vertices.size).toBe(8); // m1 / m2 KVE-healed away
        expect(mesh.halfEdges.size / 2).toBe(12);
        expect(euler(mesh)).toBe(2);
        expectClean(mesh, 'after heal-erase');
        expect(facesAtZ(mesh, 1)).toHaveLength(1);
    });

    it('T-split-then-heal round-trip returns to the original cuboid topology', () => {
        const fresh = new HalfEdgeMesh();
        makeCuboid(fresh);
        const baseline = structureSignature(fresh);

        const mesh = new HalfEdgeMesh();
        makeCuboid(mesh);
        // Raw T-split both boundaries (no pre-split).
        const chain = drawRouted(mesh, raw(mesh, 1, 0, 1), raw(mesh, 1, 2, 1));
        expect(facesAtZ(mesh, 1)).toHaveLength(2);
        expect(euler(mesh)).toBe(2);
        expectClean(mesh, 'after T-split');

        // Erase the chord — heal both boundary split points back.
        const result = eraseEdges(mesh, new Set([chain[0].id]));
        expect(result.facesMerged).toBe(1);
        expectClean(mesh, 'after heal-erase round-trip');
        expect(euler(mesh)).toBe(2);
        expect(structureSignature(mesh)).toBe(baseline); // exact topology restored
    });

    it('annulus T-split + routed heal-erase restore the annulus (void preserved)', () => {
        const { mesh } = buildTunneledCuboid();
        const before = structureSignature(mesh);
        const chain = drawRouted(mesh, raw(mesh, 0.5, 0, 1), raw(mesh, 0.5, 2, 1));
        expect(facesAtZ(mesh, 1)).toHaveLength(2);
        expect(holeCount(mesh)).toBe(2);

        const result = eraseEdges(mesh, new Set([chain[0].id]));
        expect(result.facesMerged).toBe(1);
        expectClean(mesh, 'after annulus heal-erase');
        expect(eulerPoincare(mesh)).toBe(0);
        expect(holeCount(mesh)).toBe(2); // void never capped, never lost
        expect(structureSignature(mesh)).toBe(before);
    });
});

describe('ADR-080 Phase 2 slice 3 — adversarial + the legacy erase', () => {
    afterEach(() => {
        disableEdgeConstructionValidation();
    });

    it('tolerance-ambiguous T-split near a corner (model scale) bails to legacy — no guess', () => {
        enableEdgeConstructionValidation();
        const mesh = new HalfEdgeMesh();
        makeCuboid(mesh);
        // Far geometry blows up the MODEL diagonal, so the scale-relative
        // `planeTol` (× model bbox) grows far above the cluster's own weld
        // tolerance. A split point 1e-4 from the corner is then a distinct
        // vertex yet lands within `planeTol` — the short-edge ambiguity.
        raw(mesh, 1e6, 1e6, 1e6);

        const spy = vi.spyOn(legacyRoute, 'draw');
        const chain = sketchDrawSegment(mesh, raw(mesh, 1e-4, 0, 1), raw(mesh, 1, 1, 1));
        // It DEFERRED to legacy (the ambiguity bail fired) rather than
        // guessing a sub-tolerance boundary split.
        expect(spy).toHaveBeenCalled();
        spy.mockRestore();
        expect(chain.length).toBeGreaterThanOrEqual(1);
        expectClean(mesh, 'ambiguity bail result');
    });

    it('the legacy erase of a boundary-footed chord keeps the legacy classification', () => {
        const mesh = new HalfEdgeMesh();
        makeCuboid(mesh);
        const top = topFace(mesh);
        const topEdges = mesh.getFaceEdges(top, 'outer');
        // Both ends on the side: the split points are on these edges.
        const along = (y: number) => topEdges.find((h) => [h.vertex, h.twin!.vertex].every((v) => Math.abs(v.position.y - y) < 1e-9))!;
        const south = along(0);
        const north = along(2);
        const m1 = mesh.splitEdge(south, new Vector3(1, 0, 1));
        const m2 = mesh.splitEdge(north, new Vector3(1, 2, 1));
        const chain = sketchDrawSegment(mesh, m1, m2);
        const result = legacyEraseEdges(mesh, new Set([chain[0].id]));
        expect(result.facesMerged).toBe(1);
        expect(mesh.faces.size).toBe(6);
        expectClean(mesh, 'legacy boundary chord erase');
    });
});
