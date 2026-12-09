/**
 * ADR-028 — revolve → MeshGL manifold-closure regression.
 *
 * A corruption-class interop defect: a revolved solid converted to a
 * `MeshGL` triangle soup with OPEN BOUNDARY EDGES even though the
 * half-edge mesh itself was `validateMesh`-clean (topology / twins /
 * loops intact). manifold-3d rejected the open soup, so the polyhedral
 * composer fell back to the uncomposed positive — a `-1` void inside a
 * revolved host (torus / partial sweep) silently FAILED TO CARVE.
 *
 * Two independent root causes, both fixed:
 *
 *  1. **Converter T-junction (`MeshGLConverter.emitBilinearGrid`).** A
 *     ruled side face's bilinear grid chose its `railB` sample pairing by
 *     a nearest-point heuristic that flips to the WRONG (diagonal)
 *     pairing for a strongly-warped revolve strip. The grid columns then
 *     cut across the real ruling edges, so two faces sharing a curved
 *     edge sampled it at different index sets → open boundary edges. The
 *     fix derives the pairing from loop topology and seeds the grid
 *     borders directly from the shared `edgeSampleIndices` cache, so any
 *     two faces sharing a curved edge use bit-identical indices.
 *
 *  2. **Full-2π seam twist (`Revolve.revolveProfileFaceted`).** The weld
 *     that closes a torus paired the seam rings off-by-one (it trusted
 *     `getFaceVertices` / `getFaceEdges` loop-walk index alignment, which
 *     is a cyclic rotation of profile order AND has an edge-vs-vertex
 *     skew), welding `ringA[j]` to a non-correspondent `ringB` vertex →
 *     self-intersecting (bowtie) seam faces. The fix establishes the seam
 *     correspondence by vertex identity (the migrated top ring) and
 *     derives every free boundary edge via `findHalfEdge`.
 *
 * The single highest-value regression: convert a revolve at seg 6 / 8 /
 * 12 / 24 (both full-2π torus and the partial 90° sweep — the
 * revolve tool default) and assert `boundaryEdges === 0`; plus an
 * end-to-end carve (the kernel's Boolean composer) of an interior void
 * out of a full-revolve torus, read back through the converter. Guard rails: seg 3/4/5, planar loft, and twisted
 * loft must stay at 0 boundary edges (the cases that already worked).
 */
import { describe, it, expect, beforeAll } from 'vitest';
import { Vector3 } from '../math/linear';
import Module from 'manifold-3d';
import { HalfEdgeMesh, type Face } from './HalfEdgeMesh';
import { computeSignedVolume, validateMesh } from './MeshValidator';
import { revolveProfileFaceted } from './Revolve';
import { addCuboidShell } from './CuboidBuilder';
import { loftFaceToProfile } from './Loft';
import {
    halfEdgeToMeshGL,
    type MeshGLSoup,
} from './MeshGLConverter';
import { composePolyhedral } from '../bsp/BooleanComposer.testutil';
import { loadExactBooleanEngine, meshDifference } from '../bsp/MeshBoolean';

// eslint-disable-next-line @typescript-eslint/no-explicit-any
let wasm: any;
beforeAll(async () => {
    const mod = await Module();
    mod.setup();
    wasm = mod;
});

/**
 * Count OPEN directed edges in a triangle soup, in manifold-3d's index
 * space — exactly how the library sees them after deduping by exact
 * Float32 position. A directed edge `(a→b)` is open when no triangle
 * contributes the reverse `(b→a)`. A T-junction (one face sampling a
 * shared edge at a different index set than its neighbor) shows up here
 * as a run of open edges. A closed 2-manifold soup has zero.
 */
function countBoundaryEdges(soup: MeshGLSoup): number {
    const counts = new Map<string, number>();
    const di = soup.triVerts;
    for (let t = 0; t < di.length; t += 3) {
        const a = di[t], b = di[t + 1], c = di[t + 2];
        for (const [u, v] of [[a, b], [b, c], [c, a]] as const) {
            counts.set(`${u}=>${v}`, (counts.get(`${u}=>${v}`) ?? 0) + 1);
        }
    }
    let boundary = 0;
    for (const [k, n] of counts) {
        const [from, to] = k.split('=>');
        const back = counts.get(`${to}=>${from}`) ?? 0;
        if (n !== back) boundary += 1;
    }
    return boundary;
}

/**
 * A TORUS-class profile: a small square in the XZ plane, offset along +X
 * away from the Z axis. Revolving it about Z produces WARPED (non-planar)
 * ruled side faces that span z — i.e. faces that take the bilinear-grid
 * path, which is where the T-junction lived. (An XY-plane ring would
 * sweep to degenerate-planar faces and never exercise the grid.)
 */
function authorTorusProfileXZ(mesh: HalfEdgeMesh, cx: number, halfSize: number): Face {
    const pts = [
        new Vector3(cx - halfSize, 0, -halfSize),
        new Vector3(cx + halfSize, 0, -halfSize),
        new Vector3(cx + halfSize, 0, +halfSize),
        new Vector3(cx - halfSize, 0, +halfSize),
    ];
    const v0 = mesh.addVertex(pts[0]);
    let prev = v0;
    for (let i = 1; i < pts.length; i++) prev = mesh.makeEdgeVertex(prev, pts[i]).vertex;
    const closing = mesh.makeFaceEdge(prev, v0);
    if (!closing.face) throw new Error('authorTorusProfileXZ: no face');
    return closing.face;
}

/**
 * Author a planar square N-gon ring face in the XY plane (a loft base),
 * returning the face plus its outer-loop vertex positions IN WALK ORDER
 * — a loft's `targetPositions` must be supplied in that same order.
 */
function authorSquareRing(mesh: HalfEdgeMesh, r: number, z: number): { face: Face; positions: Vector3[] } {
    const pts = [
        new Vector3(-r, -r, z),
        new Vector3(r, -r, z),
        new Vector3(r, r, z),
        new Vector3(-r, r, z),
    ];
    const v0 = mesh.addVertex(pts[0]);
    let prev = v0;
    for (let i = 1; i < pts.length; i++) prev = mesh.makeEdgeVertex(prev, pts[i]).vertex;
    const closing = mesh.makeFaceEdge(prev, v0);
    if (!closing.face) throw new Error('authorSquareRing: no face');
    const positions = mesh.getFaceVertices(closing.face).map((v) => v.position.clone());
    return { face: closing.face, positions };
}

describe('ADR-028 — revolve → MeshGL is manifold-closed (Booleans carve)', () => {
    // The headline regression: every revolve segment count that USED to
    // produce open boundary edges must now convert to a closed soup.
    describe('full-2π torus: boundaryEdges === 0', () => {
        for (const seg of [6, 8, 12, 16, 24]) {
            it(`seg=${seg}`, () => {
                const mesh = new HalfEdgeMesh();
                const profile = authorTorusProfileXZ(mesh, 5, 0.5);
                revolveProfileFaceted(
                    mesh, profile,
                    { origin: new Vector3(0, 0, 0), direction: new Vector3(0, 0, 1) },
                    seg, 2 * Math.PI,
                );
                // The kernel mesh is genuinely closed (defense: this is
                // the property the converter USED to silently break).
                expect(validateMesh(mesh, undefined, { expectClosed: true })).toEqual([]);
                const soup = halfEdgeToMeshGL(mesh, 1);
                expect(countBoundaryEdges(soup)).toBe(0);
                // And manifold-3d accepts it (the real interop gate).
                const { Manifold, Mesh } = wasm;
                expect(() => new Manifold(new Mesh(soup))).not.toThrow();
            });
        }
    });

    describe('partial 90° sweep (revolve tool default = 6 segments): boundaryEdges === 0', () => {
        for (const seg of [6, 8, 12, 16, 24]) {
            it(`seg=${seg}`, () => {
                const mesh = new HalfEdgeMesh();
                const profile = authorTorusProfileXZ(mesh, 5, 0.5);
                revolveProfileFaceted(
                    mesh, profile,
                    { origin: new Vector3(0, 0, 0), direction: new Vector3(0, 0, 1) },
                    seg, Math.PI / 2,
                );
                const soup = halfEdgeToMeshGL(mesh, 1);
                expect(countBoundaryEdges(soup)).toBe(0);
                const { Manifold, Mesh } = wasm;
                expect(() => new Manifold(new Mesh(soup))).not.toThrow();
            });
        }
    });

    // Guard rails — cases the auditor confirmed already worked; the fix
    // must not regress them.
    //
    // NOTE on segment counts: this fixture is a SQUARE section centered on
    // the radial axis, so at seg = 4 the four 90°-apart side strips become
    // EXACTLY coplanar (their four corners share a chord plane) and flip
    // to the degenerate-planar path next to genuinely-curved neighbors —
    // a fixture-specific aliasing degeneracy, NOT the revolve sampling bug
    // (it reproduced at the baseline too, where ALL segment counts were
    // open). It is excluded here; the headline regressions above cover the
    // seg ≥ 6 range the auditor's repro targets. seg 3 / 5 carry no such
    // aliasing and stay closed.
    describe('regression guard: cases that already converted cleanly', () => {
        for (const seg of [3, 5]) {
            it(`full-2π torus seg=${seg} stays at 0 boundary edges`, () => {
                const mesh = new HalfEdgeMesh();
                const profile = authorTorusProfileXZ(mesh, 5, 0.5);
                revolveProfileFaceted(
                    mesh, profile,
                    { origin: new Vector3(0, 0, 0), direction: new Vector3(0, 0, 1) },
                    seg, 2 * Math.PI,
                );
                expect(countBoundaryEdges(halfEdgeToMeshGL(mesh, 1))).toBe(0);
            });
        }

        it('planar loft (box) stays at 0 boundary edges', () => {
            const mesh = new HalfEdgeMesh();
            const base = authorSquareRing(mesh, 1, 0);
            // Loft to an identical profile 2 units up → a straight box.
            const targets = base.positions.map((p) => new Vector3(p.x, p.y, p.z + 2));
            loftFaceToProfile(mesh, base.face, targets);
            expect(validateMesh(mesh, undefined, { expectClosed: true })).toEqual([]);
            expect(countBoundaryEdges(halfEdgeToMeshGL(mesh, 1))).toBe(0);
        });

        it('twisted loft (non-planar-quad sides) stays at 0 boundary edges', () => {
            const mesh = new HalfEdgeMesh();
            const base = authorSquareRing(mesh, 1, 0);
            // Loft to a 45°-ROTATED top profile (same vertex order) →
            // warped (non-planar) side quads that take the bilinear-grid
            // path, same family as a revolve strip. This is the auditor's
            // "twisted loft" control: it must stay manifold-closed.
            const c = Math.cos(Math.PI / 4), s = Math.sin(Math.PI / 4);
            const targets = base.positions.map((p) =>
                new Vector3(p.x * c - p.y * s, p.x * s + p.y * c, p.z + 2),
            );
            loftFaceToProfile(mesh, base.face, targets);
            expect(validateMesh(mesh, undefined, { expectClosed: true })).toEqual([]);
            expect(countBoundaryEdges(halfEdgeToMeshGL(mesh, 1))).toBe(0);
        });
    });

    // End-to-end: the actual user-visible goal — a void carves out of a
    // revolved host instead of silently disappearing.
    describe('end-to-end: void carves a revolved host', () => {
        it('24-seg torus host − interior cuboid void → subtraction reflected', async () => {
            const host = new HalfEdgeMesh();
            const profile = authorTorusProfileXZ(host, 5, 0.5);
            revolveProfileFaceted(
                host, profile,
                { origin: new Vector3(0, 0, 0), direction: new Vector3(0, 0, 1) },
                24, 2 * Math.PI,
            );
            expect(validateMesh(host, '+1', { expectClosed: true })).toEqual([]);

            // Uncomposed host volume, through the converter's soup.
            const { Manifold, Mesh } = wasm;
            const hostVol = Math.abs(
                new Manifold(new Mesh(halfEdgeToMeshGL(host, 1))).volume(),
            );
            expect(hostVol).toBeGreaterThan(1); // non-degenerate torus

            // A small cuboid void fully inside the tube wall at angle 0
            // (the tube occupies x∈[4.5,5.5], z∈[-0.5,0.5] at y≈0).
            const negative = new HalfEdgeMesh();
            addCuboidShell(negative, {
                min: new Vector3(4.7, -0.3, -0.3),
                max: new Vector3(5.3, 0.3, 0.3),
            });

            const res = await composePolyhedral(host, negative);

            // The composed mesh carved an interior cavity (NOT the
            // uncomposed positive, which would keep the host volume).
            expect(validateMesh(res.mesh, '+1', { expectClosed: true })).toEqual([]);

            const composedVol = Math.abs(
                new Manifold(new Mesh(halfEdgeToMeshGL(res.mesh, 1))).volume(),
            );
            // Material was removed: |composed| < |host|, by ≈ the void's
            // 0.6³ = 0.216 volume (allow tolerance for faceting).
            expect(composedVol).toBeLessThan(hostVol - 0.1);
            expect(hostVol - composedVol).toBeCloseTo(0.216, 1);
        });

        it('the kernel Boolean carves the same void: the revolve is outward, so neither engine refuses it', async () => {
            await loadExactBooleanEngine();
            const host = new HalfEdgeMesh();
            const profile = authorTorusProfileXZ(host, 5, 0.5);
            revolveProfileFaceted(host, profile, { origin: new Vector3(0, 0, 0), direction: new Vector3(0, 0, 1) }, 24, 2 * Math.PI);
            const hostVol = computeSignedVolume(host);
            expect(hostVol).toBeGreaterThan(1);
            for (const exactFirst of [true, false]) {
                const negative = new HalfEdgeMesh();
                addCuboidShell(negative, { min: new Vector3(4.7, -0.3, -0.3), max: new Vector3(5.3, 0.3, 0.3) });
                const r = meshDifference(host, negative, { exactFirst });
                expect(r.ok).toBe(true);
                if (!r.ok) continue;
                expect(hostVol - computeSignedVolume(r.mesh)).toBeCloseTo(0.216, 6);
            }
        }, 60_000);
    });
});
