/**
 * ADR-007 Phase 2b — converter tests.
 *
 * Verifies:
 *   - `halfEdgeToMeshGL` produces triangle soup that round-trips via
 *     `new Manifold(new Mesh(soup))` without the library rejecting it
 *     as non-manifold.
 *   - `meshGLToHalfEdge` on a manifold-valid input builds a half-edge
 *     mesh that passes `validateMesh`.
 *   - Round-trip: half-edge → soup → half-edge (no composition) preserves
 *     topology (face count, vertex count after coplanar-merge).
 *   - Per-run tagging: `runTags` correctly applies `kind`/`color`/
 *     `semanticType` to output faces.
 */
import { describe, it, expect, beforeAll } from 'vitest';
import { Vector3 } from '../math/linear';
import Module from 'manifold-3d';
import { HalfEdgeMesh } from './HalfEdgeMesh';
import type { Vertex } from './HalfEdgeMesh';
import { validateMesh, computeEulerPoincareCounts } from './MeshValidator';
import { addCuboidShell } from './CuboidBuilder';
import { hasRails, makeQuadRuledSurface } from './FaceSurface';
import { halfEdgeToMeshGL, meshGLToHalfEdge, type RunTags } from './MeshGLConverter';

// eslint-disable-next-line @typescript-eslint/no-explicit-any
let wasm: any;

beforeAll(async () => {
    const mod = await Module();
    mod.setup();
    wasm = mod;
});

function unitCubeMesh(): HalfEdgeMesh {
    const m = new HalfEdgeMesh();
    addCuboidShell(m, {
        min: new Vector3(0, 0, 0),
        max: new Vector3(1, 1, 1),
    });
    return m;
}

/**
 * Build a unit cube and translate one of its corners by `delta`. Per
 * ADR-002/003 every quad face is already a ruled surface; this fixture
 * retags any quad touching the moved corner so the rail-pair heuristic
 * re-runs with the new corner position.
 *
 * **Z-only lift** (`delta = (0, 0, h)`) makes ONE face non-coplanar
 * (the top); the +X and +Y sides stay coplanar in their constant-x or
 * constant-y planes. Phase 1 handled this case via per-face strip +
 * rail-only boundary propagation.
 *
 * **Diagonal lift** (`delta = (a, b, c)` with `a, b, c ≠ 0`) makes
 * THREE faces non-coplanar: top (+Z), +X side, +Y side. Those three
 * faces share edges with each other; their independent rail-pair
 * heuristics can pick rails such that one face's "rail" is the
 * neighbor's "ruling". Phase 2 handles this by sampling all four
 * boundary edges (rails AND rulings) at the same N and emitting a
 * bilinear N×N grid per non-degenerate face.
 */
function twistedCubeMesh(
    delta: Vector3 = new Vector3(0, 0, 0.5),
    cornerAt: Vector3 = new Vector3(1, 1, 1),
): HalfEdgeMesh {
    const m = unitCubeMesh();

    let corner: Vertex | null = null;
    for (const v of m.vertices.values()) {
        if (
            Math.abs(v.position.x - cornerAt.x) < 1e-9
            && Math.abs(v.position.y - cornerAt.y) < 1e-9
            && Math.abs(v.position.z - cornerAt.z) < 1e-9
        ) {
            corner = v;
            break;
        }
    }
    if (!corner) throw new Error('twistedCubeMesh: corner vertex not found');
    corner.position.add(delta);

    // Re-run the rail-pair heuristic on any quad face touching the
    // moved corner. (`makeQuadRuledSurface` always produces a `ruled`
    // descriptor for 4-edge faces — every quad is ruled.)
    for (const face of m.faces.values()) {
        const verts = m.getFaceVertices(face);
        if (verts.length !== 4) continue;
        if (!verts.includes(corner)) continue;
        const edges = m.getFaceHalfEdges(face);
        if (edges.length !== 4) continue;
        face.surface = makeQuadRuledSurface(edges);
    }

    return m;
}

// ── halfEdgeToMeshGL ───────────────────────────────────────────────────

describe('halfEdgeToMeshGL', () => {
    it('emits 8 vertices + 12 triangles for a unit cube', () => {
        const soup = halfEdgeToMeshGL(unitCubeMesh(), 1);
        expect(soup.vertProperties.length).toBe(8 * 3);
        expect(soup.triVerts.length).toBe(12 * 3);
        expect(soup.numProp).toBe(3);
        expect(Array.from(soup.runOriginalID!)).toEqual([1]);
    });

    it('produces triangle soup that manifold accepts as manifold', () => {
        const { Manifold, Mesh } = wasm;
        const soup = halfEdgeToMeshGL(unitCubeMesh(), 42);
        // If winding / indexing / dedup is wrong, manifold throws "Not manifold".
        expect(() => new Manifold(new Mesh(soup))).not.toThrow();
    });

    it('preserves vertex count for a 2× scaled cube (same topology)', () => {
        const m = new HalfEdgeMesh();
        addCuboidShell(m, {
            min: new Vector3(-1, -1, -1),
            max: new Vector3(1, 1, 1),
        });
        const soup = halfEdgeToMeshGL(m, 7);
        expect(soup.vertProperties.length).toBe(8 * 3);
    });

    it('carries `originalID` into the output run', () => {
        const soup = halfEdgeToMeshGL(unitCubeMesh(), 999);
        expect(soup.runOriginalID![0]).toBe(999);
    });

    /**
     * Regression: drawing a Line over a cube made the
     * cube non-manifold for the polyhedral composer. The line tool calls
     * `mesh.addVertex` + edge-creation on the host's primary mesh, leaving
     * vertices that aren't referenced by any face. `halfEdgeToMeshGL`
     * used to dump every vertex into the position table — manifold-3d
     * then rejected the input because those vertices have no triangles
     * referencing them. The composer caught the throw and fell back to
     * "render uncomposed positive", which in practice meant the void's
     * cavity disappeared on the next render.
     *
     * Fix: filter the vertex set to only face-referenced ones. Free
     * vertices/edges still live on the half-edge mesh (and are still
     * rendered as edges) but they no longer pollute the manifold input.
     */
    it('skips face-orphan vertices so a cube + free Line is still manifold', () => {
        const { Manifold, Mesh } = wasm;
        const m = unitCubeMesh();
        // Simulate the line tool's effect: add two free-floating vertices
        // at world positions outside the cube. No face references them.
        m.addVertex(new Vector3(2, 0, 0));
        m.addVertex(new Vector3(3, 0, 0));

        const soup = halfEdgeToMeshGL(m, 1);
        // Only the cube's 8 vertices end up in the soup; the two
        // free vertices are excluded.
        expect(soup.vertProperties.length).toBe(8 * 3);

        // Manifold-3d accepts it as a closed cube.
        expect(() => new Manifold(new Mesh(soup))).not.toThrow();
    });
});

// ── halfEdgeToMeshGL — ruled faces ─────────────────────────────────────

describe('halfEdgeToMeshGL — ruled-face dispatch', () => {
    it('axis-aligned cuboid stays at 12 triangles (degenerate-planar fast path)', () => {
        // ADR-002/003: every quad face is a ruled surface, but a
        // perfectly flat axis-aligned cuboid's faces are degenerate
        // (coplanar corners + line rails). The converter takes the
        // 2-triangle fan shortcut for these, so the manifold input
        // doesn't bloat by 7× for unmodified primitives.
        const m = unitCubeMesh();
        let ruledCount = 0;
        for (const f of m.faces.values()) {
            if (hasRails(f.surface)) ruledCount++;
        }
        // The kernel auto-tags side faces during `extrudeFace`, so we
        // expect at least some ruled-tagged faces even before any user
        // mutation. The exact count is implementation-dependent (the
        // top/bottom caps may stay tagged `planar` since they're
        // detected via 2D loop-closure rather than extrusion). The
        // assertion only protects the "all faces are ruled, planar is
        // degenerate" architectural invariant by requiring a
        // non-trivial fraction of faces to be tagged ruled.
        expect(ruledCount).toBeGreaterThanOrEqual(1);

        // ...and yet the soup is still 12 triangles, because every
        // face is degenerate-planar.
        const soup = halfEdgeToMeshGL(m, 1);
        expect(soup.triVerts.length / 3).toBe(12);
    });

    it('emits more triangles than a planar cube when a corner is lifted', () => {
        const planar = halfEdgeToMeshGL(unitCubeMesh(), 1);
        // Z-only lift breaks coplanarity on the top face only. The two
        // adjacent side faces stay coplanar (their constant-x or
        // constant-y planes are unaffected) but their boundary edges
        // shared with the top's rails get expanded through the rail
        // samples — so they fan-triangulate into more than 2 triangles.
        const twisted = halfEdgeToMeshGL(twistedCubeMesh(), 1);
        expect(planar.triVerts.length / 3).toBe(12);
        // Top strip: ≥ 14 triangles. Two side faces sharing the top's
        // rails each fan-expand to ~8 triangles. Other faces stay at 2.
        // Total ≥ ~30; assert ≥ 24 for headroom.
        expect(twisted.triVerts.length / 3).toBeGreaterThanOrEqual(24);
    });

    it('produces manifold-clean triangle soup for the twisted cube', () => {
        const { Manifold, Mesh } = wasm;
        const soup = halfEdgeToMeshGL(twistedCubeMesh(), 1);
        // If corner sharing between ruled and planar faces is broken,
        // manifold-3d throws "Not manifold". Position-keyed dedup keeps
        // every shared corner at one index across both code paths.
        expect(() => new Manifold(new Mesh(soup))).not.toThrow();
    });

    it('shares corner vertex indices between ruled and planar neighbors', () => {
        const m = twistedCubeMesh();
        const soup = halfEdgeToMeshGL(m, 1);
        // The 8 cube corners must each appear exactly once in
        // vertProperties, even though they're referenced by ruled-face
        // tessellations as well as planar-face fans.
        const cornerKeys = new Set<string>();
        const QUANT = 1e6;
        const key = (x: number, y: number, z: number): string =>
            `${Math.round(x * QUANT)}|${Math.round(y * QUANT)}|${Math.round(z * QUANT)}`;
        for (const v of m.vertices.values()) {
            cornerKeys.add(key(v.position.x, v.position.y, v.position.z));
        }

        const indicesPerCorner = new Map<string, Set<number>>();
        for (let i = 0; i < soup.vertProperties.length; i += 3) {
            const k = key(
                soup.vertProperties[i],
                soup.vertProperties[i + 1],
                soup.vertProperties[i + 2],
            );
            if (!cornerKeys.has(k)) continue;
            if (!indicesPerCorner.has(k)) indicesPerCorner.set(k, new Set());
            indicesPerCorner.get(k)!.add(i / 3);
        }

        // Every corner present in the soup is at exactly one index.
        for (const [, indices] of indicesPerCorner) {
            expect(indices.size).toBe(1);
        }
        // All 8 corners are present.
        expect(indicesPerCorner.size).toBe(8);
    });

    it('diagonal corner lift with three non-coplanar faces is manifold-clean (Phase 2)', () => {
        // Phase 2 case: a single diagonal lift on the +X+Y+Z corner
        // makes the top, +X, and +Y quads ALL non-coplanar. The three
        // faces share edges with each other; their independent
        // rail-pair heuristics often pick rails such that one face's
        // rail is the neighbor's ruling. Phase 1's strip emit (rails
        // densified, rulings not) failed manifoldness here. Phase 2's
        // bilinear grid samples ALL FOUR boundary edges at the same N,
        // so the shared edges have matching sample counts on both
        // sides regardless of how each face classifies them.
        const { Manifold, Mesh } = wasm;
        const m = twistedCubeMesh(new Vector3(0.3, 0.2, 0.5));
        const soup = halfEdgeToMeshGL(m, 1);
        expect(() => new Manifold(new Mesh(soup))).not.toThrow();

        // Three non-degenerate ruled faces × 8×8 grid (= 98 triangles
        // each) plus three degenerate-planar faces with boundary
        // expansion (~14 triangles each). Total well above the planar
        // baseline of 12.
        expect(soup.triVerts.length / 3).toBeGreaterThanOrEqual(200);
    });

    it('falls back to planar fan when a ruled face has malformed rails', () => {
        // A face whose `surface` claims `kind: 'ruled'` but whose rails
        // don't belong to its outer loop. `tessellateRuledFace` returns
        // null in this case; the converter must still emit triangles
        // for the face via the planar fan fallback.
        const m = unitCubeMesh();
        const cube2 = unitCubeMesh();
        const otherEdge = cube2.halfEdges.values().next().value!;
        // Pick any quad face on the first cube and attach foreign rails.
        let target = null;
        for (const f of m.faces.values()) {
            if (m.getFaceVertices(f).length === 4) { target = f; break; }
        }
        if (!target) throw new Error('no quad face found');
        target.surface = { kind: 'ruled', railA: otherEdge, railB: otherEdge };

        const soup = halfEdgeToMeshGL(m, 1);
        // Triangle count must still be 12 (no extra triangles from a
        // failed strip; the foreign-rail face fan-triangulates as 2 tris).
        expect(soup.triVerts.length / 3).toBe(12);
    });
});

// ── meshGLToHalfEdge ───────────────────────────────────────────────────

describe('meshGLToHalfEdge', () => {
    it('builds a valid half-edge mesh from a unit cube triangle soup', () => {
        const srcSoup = halfEdgeToMeshGL(unitCubeMesh(), 1);
        const rebuilt = meshGLToHalfEdge(srcSoup);
        expect(validateMesh(rebuilt)).toEqual([]);
    });

    it('without merge: emits one face per input triangle', () => {
        const srcSoup = halfEdgeToMeshGL(unitCubeMesh(), 1);
        const rebuilt = meshGLToHalfEdge(srcSoup);
        // A cube is 12 triangles → 12 triangular faces when unmerged.
        expect(rebuilt.faces.size).toBe(12);
    });

    it('with merge: coalesces coplanar triangles into quad faces', () => {
        const srcSoup = halfEdgeToMeshGL(unitCubeMesh(), 1);
        const rebuilt = meshGLToHalfEdge(srcSoup, { mergeCoplanar: true });
        expect(validateMesh(rebuilt)).toEqual([]);
        // After merge: 6 quad faces for a cube.
        expect(rebuilt.faces.size).toBe(6);
        for (const face of rebuilt.faces.values()) {
            const verts = rebuilt.getFaceVertices(face);
            expect(verts.length).toBe(4);
        }
    });

    it('twin-links every half-edge (closed manifold input)', () => {
        const srcSoup = halfEdgeToMeshGL(unitCubeMesh(), 1);
        const rebuilt = meshGLToHalfEdge(srcSoup);
        for (const he of rebuilt.halfEdges.values()) {
            expect(he.twin).not.toBeNull();
            expect(he.twin!.twin).toBe(he);
        }
    });

    it('dedups vertices (cube has 8 unique vertices even from 12 triangles)', () => {
        const srcSoup = halfEdgeToMeshGL(unitCubeMesh(), 1);
        const rebuilt = meshGLToHalfEdge(srcSoup, { mergeCoplanar: true });
        expect(rebuilt.vertices.size).toBe(8);
    });

    it("applies runTags to output faces (kind='interior', color)", () => {
        const srcSoup = halfEdgeToMeshGL(unitCubeMesh(), 42);
        const runTags = new Map<number, RunTags>([
            [42, { kind: 'interior', color: '#ff00aa' }],
        ]);
        const rebuilt = meshGLToHalfEdge(srcSoup, {
            runTags,
            mergeCoplanar: true,
        });
        for (const face of rebuilt.faces.values()) {
            expect(face.kind).toBe('interior');
            expect(face.color).toBe('#ff00aa');
        }
    });

    it('does not tag faces when runTags lacks the originalID', () => {
        const srcSoup = halfEdgeToMeshGL(unitCubeMesh(), 42);
        const runTags = new Map<number, RunTags>([
            [999, { kind: 'interior' }],  // different OID — won't match
        ]);
        const rebuilt = meshGLToHalfEdge(srcSoup, {
            runTags,
            mergeCoplanar: true,
        });
        for (const face of rebuilt.faces.values()) {
            expect(face.kind).toBeUndefined();
        }
    });
});

// ── unreferenced-vertex prune ────────────────────────────

describe('meshGLToHalfEdge — unreferenced-vertex prune', () => {
    it('prunes orphan imprint vertices after the coplanar merge dissolves imprint facets (C=1, not C=5)', () => {
        // The corpus "holed-host abutting" pair: B abuts A at
        // x = 1 with a footprint strictly interior to A's +x face —
        // measure-zero contact, so A − B = A. manifold imprints B's
        // footprint polygon onto the coincident face; the coplanar
        // merge dissolves the imprint facets, which used to strand
        // B's 4 footprint corners as isolated free vertices (no
        // incident half-edge). validateMesh stayed clean and the
        // volume was exact, but Euler–Poincaré diagnostics read
        // C=5 / G=2 (V=12 E=12 F=6) instead of the clean cube's
        // C=1 / G=0.
        const { Manifold, Mesh } = wasm;
        const hostA = unitCubeMesh();
        const voidB = new HalfEdgeMesh();
        addCuboidShell(voidB, {
            min: new Vector3(1, 0.25, 0.25),
            max: new Vector3(2, 0.75, 0.75),
        });
        const diff = Manifold.difference(
            new Manifold(new Mesh(halfEdgeToMeshGL(hostA, 101))),
            new Manifold(new Mesh(halfEdgeToMeshGL(voidB, 102))),
        );
        const soup = diff.getMesh();
        const rebuilt = meshGLToHalfEdge(
            {
                numProp: soup.numProp,
                vertProperties: soup.vertProperties,
                triVerts: soup.triVerts,
                runIndex: soup.runIndex,
                runOriginalID: soup.runOriginalID,
            },
            { mergeCoplanar: true },
        );

        expect(validateMesh(rebuilt, undefined, { expectClosed: true })).toEqual([]);
        // No surviving vertex may be isolated (every vertex carries an
        // incident half-edge)…
        for (const v of rebuilt.vertices.values()) {
            expect(v.halfEdge).not.toBeNull();
        }
        // …and the result is the clean unit cube: 8 vertices, one
        // shell, genus 0 — not 12 vertices / 5 components.
        expect(rebuilt.vertices.size).toBe(8);
        const counts = computeEulerPoincareCounts(rebuilt);
        expect(counts.C).toBe(1);
        expect(counts.G).toBe(0);
        expect(counts.V - counts.E + counts.F - counts.H).toBe(2);
    });

    it('prunes unreferenced soup vertex rows even without the merge pass', () => {
        const srcSoup = halfEdgeToMeshGL(unitCubeMesh(), 1);
        // Append an extra vertex row no triangle references.
        const padded = new Float32Array(srcSoup.vertProperties.length + 3);
        padded.set(srcSoup.vertProperties);
        padded.set([5, 5, 5], srcSoup.vertProperties.length);
        const rebuilt = meshGLToHalfEdge({
            ...srcSoup,
            vertProperties: padded,
        });
        expect(rebuilt.vertices.size).toBe(8);
        expect(validateMesh(rebuilt)).toEqual([]);
    });
});

// ── Round-trip ─────────────────────────────────────────────────────────

describe('halfEdgeToMeshGL → meshGLToHalfEdge round-trip', () => {
    it('cube → soup → cube preserves face count (with merge)', () => {
        const src = unitCubeMesh();
        const soup = halfEdgeToMeshGL(src, 1);
        const roundtrip = meshGLToHalfEdge(soup, { mergeCoplanar: true });
        expect(roundtrip.faces.size).toBe(src.faces.size);
        expect(roundtrip.vertices.size).toBe(src.vertices.size);
    });

    it('cube → soup → cube emits a mesh manifold accepts back', () => {
        const src = unitCubeMesh();
        const soup1 = halfEdgeToMeshGL(src, 1);
        const roundtrip = meshGLToHalfEdge(soup1, { mergeCoplanar: true });
        const soup2 = halfEdgeToMeshGL(roundtrip, 2);
        const { Manifold, Mesh } = wasm;
        expect(() => new Manifold(new Mesh(soup2))).not.toThrow();
    });
});
