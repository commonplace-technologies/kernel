/**
 * A trimmed patch's triangles cover its area: the render/compose soup
 * (`halfEdgeToMeshGL`, the grid-patch session) and the viewport fill
 * (`faceFillTriangles`) against the face's measured area
 * (`computeFaceSurfaceArea`, which matches OpenCASCADE on the corpus)
 * and an independent quadrature of `|S_u × S_v|`.
 *
 * ABC 0007 00074548 and 00077468: helical screw-thread and flute flanks,
 * bicubic NURBS of 265 × 7 and 4 × 61 controls, filled 8% to 13% over
 * their area. Two causes, both in the cell count (`gridCellCounts`):
 *
 * 1. the surface's bend was read by second differences at a fixed 1/8 of
 *    the domain, which aliases on a surface that turns many times along
 *    it. Here eight turns: every sample of a row is at the same angle, the
 *    bend reads as none, and the face got the four-cell floor along a
 *    helix of eight turns. The read is now per knot piece, and the render
 *    cap rises per piece too (00074548 needs ~330 cells along its flank);
 *
 * 2. on a strip whose width is the order of the chord budget (the budget
 *    is a fraction of the face's length, the strip's width far smaller),
 *    a sliver from a rim sample to the cell corners leans off the surface
 *    by its sag over its width, and its area grows with the square of
 *    that. A cell's sag one way is now bounded by a fraction of its width
 *    the other way.
 *
 * Fixture: a strip between radii 1 and 1.05 round eight turns of a helix
 * of pitch 1, `u` along the helix (64 cubic Bézier pieces, an eighth of a
 * turn each), `v` straight across; its two helical rims are chains of the
 * pieces' boundary curves, its two ends straight.
 */
import { beforeAll, describe, expect, it } from 'vitest';
import { Vector3 } from '../math/linear';
import { HalfEdgeMesh, type Face } from './HalfEdgeMesh';
import { buildBrepShell, isBrepShellRefusal, type BrepEdgeUse, type BrepShellSpec } from './BrepShellBuilder';
import type { NurbsSurfaceBicubic } from '../math/NurbsSurfaceMath';
import { computeFaceSurfaceArea } from './FaceArea';
import { loadDevelopedArcEvaluator } from './DevelopedArcCore';
import { halfEdgeToMeshGL } from './MeshGLConverter';
import { faceFillTriangles } from './FaceFillTriangles';
import { gridCellCounts, gridSurfaceEval } from '../math/GridSurface';

beforeAll(async () => { await loadDevelopedArcEvaluator(); });

const TURNS = 8, PER_TURN = 8, PIECES = TURNS * PER_TURN;
const R0 = 1, R1 = 1.05, PITCH = 1;

const helix = (t: number, r: number) => new Vector3(r * Math.cos(t), r * Math.sin(t), (PITCH * t) / (2 * Math.PI));
/** d/dt of {@link helix}. */
const helixD = (t: number, r: number) => new Vector3(-r * Math.sin(t), r * Math.cos(t), PITCH / (2 * Math.PI));

/** The four Bézier controls of piece `k` at radius `r` (cubic Hermite of the helix). */
function piece(k: number, r: number): Vector3[] {
    const dt = (2 * Math.PI) / PER_TURN, t0 = k * dt, t1 = t0 + dt;
    return [helix(t0, r), helix(t0, r).addScaledVector(helixD(t0, r), dt / 3), helix(t1, r).addScaledVector(helixD(t1, r), -dt / 3), helix(t1, r)];
}

/** `u` along the helix (each piece a Bézier span: knots of multiplicity 3), `v` across from `R0` to `R1`. */
function strip(): NurbsSurfaceBicubic {
    const rows = [0, 1, 2, 3].map((j) => R0 + ((R1 - R0) * j) / 3);
    const countU = 3 * PIECES + 1;
    const controls: Vector3[] = [];
    for (let i = 0; i < countU; i++) {
        const k = Math.min(PIECES - 1, Math.floor(i / 3)), m = i - 3 * k;
        for (const r of rows) controls.push(piece(k, r)[m]);
    }
    const knotsU = [0, 0, 0, 0];
    for (let k = 1; k < PIECES; k++) knotsU.push(k, k, k);
    knotsU.push(PIECES, PIECES, PIECES, PIECES);
    return { degreeU: 3, degreeV: 3, uCount: countU, vCount: 4, controls, weights: controls.map(() => 1), knotsU, knotsV: [0, 0, 0, 0, 1, 1, 1, 1] };
}

function stripFace(): { mesh: HalfEdgeMesh; face: Face; surface: NurbsSurfaceBicubic } {
    const surface = strip();
    const vertices: Vector3[] = [];
    for (let k = 0; k <= PIECES; k++) vertices.push(helix((k * 2 * Math.PI) / PER_TURN, R0));
    for (let k = 0; k <= PIECES; k++) vertices.push(helix((k * 2 * Math.PI) / PER_TURN, R1));
    const inner = (k: number) => k, outer = (k: number) => PIECES + 1 + k;
    const edges: BrepShellSpec['edges'][number][] = [];
    for (let k = 0; k < PIECES; k++) edges.push({ from: inner(k), to: inner(k + 1), curve: { type: 'bezier-cubic', controls: piece(k, R0) as [Vector3, Vector3, Vector3, Vector3] } });
    for (let k = 0; k < PIECES; k++) edges.push({ from: outer(k), to: outer(k + 1), curve: { type: 'bezier-cubic', controls: piece(k, R1) as [Vector3, Vector3, Vector3, Vector3] } });
    edges.push({ from: inner(PIECES), to: outer(PIECES) }, { from: inner(0), to: outer(0) });
    const fwd = (edge: number): BrepEdgeUse => ({ edge, reversed: false });
    const rev = (edge: number): BrepEdgeUse => ({ edge, reversed: true });
    const loop: BrepEdgeUse[] = [];
    for (let k = 0; k < PIECES; k++) loop.push(fwd(k));
    loop.push(fwd(2 * PIECES));
    for (let k = PIECES - 1; k >= 0; k--) loop.push(rev(PIECES + k));
    loop.push(rev(2 * PIECES + 1));
    const mesh = new HalfEdgeMesh();
    const built = buildBrepShell(mesh, {
        vertices,
        edges,
        faces: [{ surface: { kind: 'trimmed-patch', patch: { kind: 'nurbs-surface-bicubic', surface }, reversed: false }, loops: [loop] }],
    });
    if (isBrepShellRefusal(built)) throw new Error(built.detail);
    return { mesh, face: [...mesh.faces.values()][0], surface };
}

/** `∫∫ |S_u × S_v|` by the midpoint rule on a fine grid of the domain (independent of any tessellation). */
function quadratureArea(surface: NurbsSurfaceBicubic): number {
    const s = gridSurfaceEval({ kind: 'nurbs-surface-bicubic', surface });
    const nu = 64 * PIECES, nv = 8;
    const du = (s.u1 - s.u0) / nu, dv = (s.v1 - s.v0) / nv;
    let a = 0;
    for (let i = 0; i < nu; i++) for (let j = 0; j < nv; j++) {
        const { su, sv } = s.partials(s.u0 + (i + 0.5) * du, s.v0 + (j + 0.5) * dv);
        a += su.cross(sv).length() * du * dv;
    }
    return a;
}

function triangleArea(t: ArrayLike<number>): number {
    let s = 0;
    const a = new Vector3(), b = new Vector3(), c = new Vector3();
    for (let i = 0; i + 8 < t.length; i += 9) {
        a.set(t[i], t[i + 1], t[i + 2]);
        b.set(t[i + 3], t[i + 4], t[i + 5]).sub(a);
        c.set(t[i + 6], t[i + 7], t[i + 8]).sub(a);
        s += b.cross(c).length() / 2;
    }
    return s;
}

function soupArea(mesh: HalfEdgeMesh): number {
    const soup = halfEdgeToMeshGL(mesh, 0);
    const flat: number[] = [];
    for (const i of soup.triVerts) flat.push(soup.vertProperties[3 * i], soup.vertProperties[3 * i + 1], soup.vertProperties[3 * i + 2]);
    return triangleArea(flat);
}

/** The render chord budget fills a surface a little short of its area; over it is never right. */
const FILL_REL = 5e-3;

describe('trimmed patch on a helical strip: triangles cover the face, not more', () => {
    it('the measured area is the quadrature of |S_u × S_v|', () => {
        const { mesh, face, surface } = stripFace();
        const exact = quadratureArea(surface);
        expect(Math.abs(computeFaceSurfaceArea(mesh, face) - exact)).toBeLessThan(1e-6 * exact);
    });

    it('the bend is read along all eight turns, not aliased to the floor', () => {
        const { surface } = stripFace();
        // Second differences at 1/8 of the domain land a whole turn apart: the bend read as none and the count was the floor (4).
        const [nu] = gridCellCounts({ kind: 'nurbs-surface-bicubic', surface }, 1e-2, 4, 128, { cells: true });
        // A cell's sag ≈ R·θ²/8 ≤ 1e-2 asks θ ≤ 0.28: about 22 cells a turn.
        expect(nu).toBeGreaterThanOrEqual(TURNS * 20);
    });

    it('the composer soup holds the face area', () => {
        const { mesh, face } = stripFace();
        const exact = computeFaceSurfaceArea(mesh, face);
        expect(Math.abs(soupArea(mesh) - exact) / exact).toBeLessThan(FILL_REL);
    });

    it('the viewport fill holds the face area', () => {
        const { mesh, face } = stripFace();
        const exact = computeFaceSurfaceArea(mesh, face);
        expect(Math.abs(triangleArea(faceFillTriangles(mesh, face) ?? []) - exact) / exact).toBeLessThan(FILL_REL);
    });
});
