/**
 * The compose/render converter must not silently FILL a hole in a
 * curved ruled face.
 *
 * `emitBilinearGrid` sampled the face's full parameter domain and never
 * read `face.innerLoops` — the same defect an earlier change closed for the
 * BSP tessellation gateway, but in the converter the app actually uses
 * for rendering and for every composer Boolean. A window in a cylinder
 * wall came out solid, and because the coincident face across the hole
 * WAS emitted, the soup carried unmatched directed edges: manifold
 * rejected the operand, so an ADR-026 carve on it silently fell back to
 * the uncut host.
 *
 * Measured before the fix, on a digon cylinder with a drawn window:
 * +2 triangles over the unholed cylinder (the pane, with the hole still
 * filled) and 4 open directed edges.
 *
 * The rim is shared through `edgeSampleIndices` — the converter's own
 * per-edge index cache — so the face across the hole reads exactly the
 * points the trimmed grid produced, including the `u`-column crossings
 * the density clipping introduces.
 */
import { describe, it, expect, beforeAll } from 'vitest';
import { Vector3 } from '../math/linear';
import { HalfEdgeMesh, type Face, type HalfEdge } from './HalfEdgeMesh';
import type { ArcCurve } from './EdgeCurve';
import { closeBottomFromNullFaceLoop } from './CuboidBuilder';
import { computeEulerPoincareCounts, validateMesh } from './MeshValidator';
import { halfEdgeToMeshGL } from './MeshGLConverter';
import { isEffectivelyPlanar } from './RuledSurface';
import { sampleHalfEdgeUniform } from './EdgeTessellation';
import { expectReadsAsSolid, loadManifoldOracle } from './ManifoldOracle.testutil';
import { loadRailSweep } from '../scene/railSweepLoader';
import { subRegionOffset } from './SubRegionExtrude';
import { registerColumnTriangulator } from '../math/RuledStripTrim';
import { triangulateTrimmedByColumn } from '../math/RuledStripColumnTrim';
import type { MeshGLSoup } from './MeshGLConverter';

/** A 5 mm chord: the bound this test was written against (the old absolute
 * render deviation); every curve here is drawn finer, at 1e-3 of its size. */
const CHORD_5MM = 5e-3;

beforeAll(async () => { await loadManifoldOracle(); await loadRailSweep(); }, 30_000);

const R = 5, H = 8;
const onCyl = (t: number, z: number) =>
    new Vector3(R * Math.cos(t), R * Math.sin(t), z);

/** Every directed edge of a watertight soup must have its reverse. */
function openDirectedEdges(tri: Uint32Array): number {
    const seen = new Map<string, number>();
    for (let i = 0; i < tri.length; i += 3) {
        for (const [a, b] of [
            [tri[i], tri[i + 1]], [tri[i + 1], tri[i + 2]], [tri[i + 2], tri[i]],
        ]) {
            const k = `${a}|${b}`, rk = `${b}|${a}`;
            if (seen.get(rk)) seen.set(rk, seen.get(rk)! - 1);
            else seen.set(k, (seen.get(k) ?? 0) + 1);
        }
    }
    let open = 0;
    for (const n of seen.values()) open += Math.abs(n);
    return open;
}

/** Does any soup triangle pass within `tol` of `p` (projecting inside it)? */
function soupTouches(soup: MeshGLSoup, p: Vector3, tol: number): boolean {
    const P = soup.vertProperties;
    const at = (i: number) => new Vector3(P[3 * i], P[3 * i + 1], P[3 * i + 2]);
    const t = soup.triVerts;
    for (let k = 0; k < t.length; k += 3) {
        const a = at(t[k]), b = at(t[k + 1]), c = at(t[k + 2]);
        const n = new Vector3().subVectors(b, a).cross(new Vector3().subVectors(c, a));
        if (n.lengthSq() < 1e-24) continue;
        n.normalize();
        const d = n.dot(new Vector3().subVectors(p, a));
        if (Math.abs(d) > tol) continue;
        const q = p.clone().addScaledVector(n, -d);
        const side = (u: Vector3, v: Vector3) =>
            n.dot(new Vector3().subVectors(v, u).cross(new Vector3().subVectors(q, u)));
        const s0 = side(a, b), s1 = side(b, c), s2 = side(c, a);
        if (s0 >= -1e-9 && s1 >= -1e-9 && s2 >= -1e-9) return true;
    }
    return false;
}

function digonCylinder(): { mesh: HalfEdgeMesh; band: Face } {
    const mesh = new HalfEdgeMesh();
    const v1 = mesh.addVertex(new Vector3(R, 0, H));
    const v2 = mesh.addVertex(new Vector3(-R, 0, H));
    const arc = (s: number): ArcCurve => ({
        type: 'arc', center: new Vector3(0, 0, H), normal: new Vector3(0, 0, 1),
        radius: R, startAngle: s, sweepAngle: Math.PI, refAxis: new Vector3(1, 0, 0),
    });
    mesh.makeArcEdge(v1, v2, arc(0));
    mesh.makeArcEdge(v1, v2, arc(Math.PI), false, true);
    const disk = Array.from(mesh.faces.values())[0];
    const bot = disk.outerLoop!.twin!;
    mesh.extrudeFace(disk, -H);
    closeBottomFromNullFaceLoop(mesh, bot);
    const band = Array.from(mesh.faces.values()).find(
        (f) => f.surface.kind === 'ruled' && !isEffectivelyPlanar(mesh, f) &&
            sampleHalfEdgeUniform((f.surface as { railA: HalfEdge }).railA, 3)[1].y > 0,
    )!;
    return { mesh, band };
}

/** Draw the window; post-fix `detectFace` routes it as an inner loop. */
function drawWindow(mesh: HalfEdgeMesh, band: Face): HalfEdge {
    const c = [
        onCyl(Math.PI / 3, 3), onCyl((2 * Math.PI) / 3, 3),
        onCyl((2 * Math.PI) / 3, 5), onCyl(Math.PI / 3, 5),
    ];
    const v0 = mesh.addVertex(c[0]);
    const v1 = mesh.makeEdgeVertex(v0, c[1]).vertex;
    const v2 = mesh.makeEdgeVertex(v1, c[2]).vertex;
    const v3 = mesh.makeEdgeVertex(v2, c[3]).vertex;
    mesh.makeFaceEdge(v3, v0);
    const fresh = mesh.faces.get(band.id)!;
    if (fresh.innerLoops.length !== 1) {
        throw new Error(`expected 1 inner loop, got ${fresh.innerLoops.length}`);
    }
    let h: HalfEdge = fresh.innerLoops[0];
    for (let i = 0; i < 16; i++) { if (h.face === fresh) return h; h = h.next!; }
    return fresh.innerLoops[0];
}

/** A window between angles `t0` and `t1`, sill 3, head 5. */
function drawWindowAt(mesh: HalfEdgeMesh, t0: number, t1: number): void {
    const c = [onCyl(t0, 3), onCyl(t1, 3), onCyl(t1, 5), onCyl(t0, 5)];
    const v0 = mesh.addVertex(c[0]);
    const v1 = mesh.makeEdgeVertex(v0, c[1]).vertex;
    const v2 = mesh.makeEdgeVertex(v1, c[2]).vertex;
    const v3 = mesh.makeEdgeVertex(v2, c[3]).vertex;
    mesh.makeFaceEdge(v3, v0);
}

describe('MeshGLConverter — holed curved ruled faces', () => {
    it('the hole is CUT, not filled', () => {
        // The wall point at the window's center. The pane is a planar
        // chord quad ~0.67 inside it, so only a FILLED hole puts a
        // triangle on it. (Pre-fix the band emitted the same triangles
        // either way; a count delta is no longer a signal, since the
        // per-column trim emits far fewer triangles than the full grid.)
        const center = onCyl(Math.PI / 2, 4);
        const plain = halfEdgeToMeshGL(digonCylinder().mesh, 0);
        expect(soupTouches(plain, center, CHORD_5MM)).toBe(true);
        const { mesh, band } = digonCylinder();
        drawWindow(mesh, band);
        expect(soupTouches(halfEdgeToMeshGL(mesh, 0), center, 0.1)).toBe(false);
    });

    it('the compose soup trims the band column by column', () => {
        // The rail sweep registers the per-column triangulator AND the
        // host-patch framing; the band then costs its
        // columns plus the window's share, not the clip-based path's
        // full-domain fans (3,712 triangles).
        const { mesh, band } = digonCylinder();
        drawWindow(mesh, band);
        const only = new Set([band.id]);
        const perColumn = halfEdgeToMeshGL(mesh, 0, only).triVerts.length / 3;
        // 170 on the converter's own grid, before plan 2026-11-24 T3 put
        // the compose soup on the tessellation core.
        expect(perColumn).toBe(100);
        // The framed host emitter calls the per-column triangulator itself,
        // so a compose soup no longer depends on the registry at all.
        registerColumnTriangulator(null);
        try {
            expect(halfEdgeToMeshGL(mesh, 0, only).triVerts.length / 3).toBe(100);
            expect(openDirectedEdges(halfEdgeToMeshGL(mesh, 0).triVerts)).toBe(0);
        } finally {
            registerColumnTriangulator(triangulateTrimmedByColumn);
        }
        expect(openDirectedEdges(halfEdgeToMeshGL(mesh, 0).triVerts)).toBe(0);
    });

    it('two windows at the same sill: per-column band, watertight soup', () => {
        const { mesh, band } = digonCylinder();
        drawWindowAt(mesh, 0.3, 0.9);
        drawWindowAt(mesh, 1.6, 2.4);
        expect(mesh.faces.get(band.id)!.innerLoops.length).toBe(2);
        expect(validateMesh(mesh)).toEqual([]);
        expect(halfEdgeToMeshGL(mesh, 0, new Set([band.id])).triVerts.length / 3).toBe(116); // 186 before T3
        expect(openDirectedEdges(halfEdgeToMeshGL(mesh, 0).triVerts)).toBe(0);
    });

    it('the holed soup is watertight (it had 4 unmatched directed edges)', () => {
        const { mesh, band } = digonCylinder();
        drawWindow(mesh, band);
        expect(validateMesh(mesh)).toEqual([]);
        expect(openDirectedEdges(halfEdgeToMeshGL(mesh, 0).triVerts)).toBe(0);
    });

    it('an UNHOLED curved operand is untouched by the trim branch', () => {
        const { mesh } = digonCylinder();
        const gl = halfEdgeToMeshGL(mesh, 0);
        expect(openDirectedEdges(gl.triVerts)).toBe(0);
        // The trim branch only fires for faces carrying inner loops. The
        // band has no holes, so it is one row of cells along its rulings
        // (5,324 triangles as the N×N grid before 2026-10-24).
        expect(gl.triVerts.length / 3).toBe(284);
    });

    it('manifold-3d accepts the holed operand as a solid', () => {
        const { mesh, band } = digonCylinder();
        drawWindow(mesh, band);
        // Pre-fix: the composer threw "manifold rejected the positive mesh
        // as non-manifold", and the scene graph swallowed it into an uncut host.
        expect(expectReadsAsSolid(mesh).components).toBe(1);
    });

    it('subRegionOffset can now punch a window through a curved wall', () => {
        const { mesh, band } = digonCylinder();
        const innerHE = drawWindow(mesh, band);
        const fresh = mesh.faces.get(band.id)!;
        const before = mesh.faces.size;

        const res = subRegionOffset(mesh, fresh, innerHE, -2 * R);
        expect(res.path).toBe('through-cut');
        // Pre-fix this threw out of the composer; the carve is real now.
        if ('carved' in res) expect(res.carved).toBe(true);
        expect(mesh.faces.size).toBeGreaterThan(before);
        expect(validateMesh(mesh)).toEqual([]);
        // The prism starts above the wall's bulge over the window
        // (`SubRegionReach.wallAboveOutline`; from the window's chord
        // plane, the strip of wall bulging past it stayed across the
        // opening: two tunnels, G 2): one tunnel. The kernel's Boolean
        // keeps the wall exact, so the mouths are holes in the two curved
        // faces, not facets.
        expect(computeEulerPoincareCounts(mesh)).toMatchObject({ C: 1, G: 1 });
        const holed = [...mesh.faces.values()].filter((f) => f.innerLoops.length > 0);
        expect(holed.length).toBeGreaterThan(0);
        for (const f of holed) expect(f.surface.kind).toBe('ruled');
    }, 60_000);
});
