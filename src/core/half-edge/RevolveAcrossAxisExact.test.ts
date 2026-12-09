/**
 * ADR-028 R4 slice 7 — a Revolve whose profile its axis crosses (ADR-108
 * Layer 4) is exact: each side is an open chain ending on the axis, built
 * as a pole chain is (a quarter-turn per station, the walls surfaces of
 * revolution, arcs and Béziers swept as patches). A curve the axis passes
 * through is cut there, so a disc centered on its axis is a sphere; on a
 * full turn a side that is the other turned a half-turn is built once.
 */
import { describe, it, expect, beforeAll } from 'vitest';
import { Vector3 } from '../math/linear';
import Module from 'manifold-3d';
import { HalfEdgeMesh, type Face } from './HalfEdgeMesh';
import { validateMesh } from './MeshValidator';
import { planRevolve, revolve, revolveSweepOfDegrees } from './RevolveCompose';
import { normalizeArcBasis } from './EdgeCurve';
import { halfEdgeToMeshGL } from './MeshGLConverter';
import { meshFromJSON, meshToJSON } from './HalfEdgeMeshIO';
import { loadDevelopedArcEvaluator } from './DevelopedArcCore';
import { handFace } from '../math/CurveSurfaceIntersection.testutil';

// eslint-disable-next-line @typescript-eslint/no-explicit-any
let wasm: any;
beforeAll(async () => {
    const mod = await Module();
    mod.setup();
    wasm = mod;
    await loadDevelopedArcEvaluator();
});

const Z_AXIS = { origin: new Vector3(0, 0, 0), direction: new Vector3(0, 0, 1) };
const FULL = revolveSweepOfDegrees(360);

/** Volume of each closed shell of the mesh, largest first (manifold-3d, on the converter's soup). */
function shellVolumes(mesh: HalfEdgeMesh, deviation?: number): number[] {
    const { Manifold, Mesh } = wasm;
    const m = new Manifold(new Mesh(halfEdgeToMeshGL(mesh, 1, undefined, undefined, undefined, deviation)));
    return m.decompose().map((s: { volume(): number }) => Math.abs(s.volume())).sort((a: number, b: number) => b - a);
}

/** Simpson's rule on [a, b]. */
function simpson(f: (x: number) => number, a: number, b: number, n = 2000): number {
    const h = (b - a) / n;
    let s = f(a) + f(b);
    for (let i = 1; i < n; i++) s += f(a + i * h) * (i % 2 ? 4 : 2);
    return (s * h) / 3;
}

const kinds = (mesh: HalfEdgeMesh) => [...mesh.faces.values()].map((f: Face) => f.surface.kind);
const arcs = (mesh: HalfEdgeMesh) => [...mesh.halfEdges.values()].filter((h) => h.curve.type === 'arc').length;
const relErr = (got: number, want: number) => Math.abs(got - want) / want;

/** A disc in the xz plane (one closed arc edge), centered at `(cx, 0, 0)`. */
function disc(mesh: HalfEdgeMesh, cx: number, r: number): Face {
    return mesh.makeCircleEdge(new Vector3(cx, 0, 0), r, new Vector3(0, 1, 0)).face;
}

describe('ADR-028 R4 slice 7 — a revolve across its axis is exact', () => {
    it('a rectangle straddling its axis unevenly: two cylinders with flat ends, exact, closed, right in volume', () => {
        const mesh = new HalfEdgeMesh();
        const face = handFace(mesh, [new Vector3(-1, 0, 0), new Vector3(2, 0, 0), new Vector3(2, 0, 1), new Vector3(-1, 0, 1)], () => ({ kind: 'planar' }));
        const applied = revolve(mesh, { kind: 'face', face }, Z_AXIS, FULL);
        // Each side: 4 cylinder walls and 2 × 4 disc sectors.
        expect(mesh.faces.size).toBe(24);
        expect(kinds(mesh).filter((k) => k === 'ruled')).toHaveLength(8);
        expect(kinds(mesh).filter((k) => k === 'planar')).toHaveLength(16);
        expect(arcs(mesh)).toBeGreaterThan(0);
        expect(validateMesh(mesh, '+1', { expectClosed: true })).toEqual([]);
        // Each side is a simple meridian: no self-crossing trace needed.
        expect(applied.simple).toBe(true);
        const [big, small] = shellVolumes(mesh);
        expect(relErr(big, Math.PI * 4)).toBeLessThan(5e-3);
        expect(relErr(small, Math.PI)).toBeLessThan(5e-3);
    });

    it('a rectangle straddling its axis evenly is one cylinder (the mirrored side is not built twice)', () => {
        const mesh = new HalfEdgeMesh();
        const face = handFace(mesh, [new Vector3(-1, 0, 0), new Vector3(1, 0, 0), new Vector3(1, 0, 2), new Vector3(-1, 0, 2)], () => ({ kind: 'planar' }));
        revolve(mesh, { kind: 'face', face }, Z_AXIS, FULL);
        expect(mesh.faces.size).toBe(12);
        expect(validateMesh(mesh, '+1', { expectClosed: true })).toEqual([]);
        const vols = shellVolumes(mesh);
        expect(vols).toHaveLength(1);
        expect(relErr(vols[0], Math.PI * 2)).toBeLessThan(5e-3);
    });

    it('a half turn of the uneven rectangle builds both sides: two closed wedges', () => {
        const mesh = new HalfEdgeMesh();
        const face = handFace(mesh, [new Vector3(-1, 0, 0), new Vector3(2, 0, 0), new Vector3(2, 0, 1), new Vector3(-1, 0, 1)], () => ({ kind: 'planar' }));
        revolve(mesh, { kind: 'face', face }, Z_AXIS, revolveSweepOfDegrees(180));
        expect(validateMesh(mesh, '+1', { expectClosed: true })).toEqual([]);
        const [big, small] = shellVolumes(mesh);
        expect(relErr(big, Math.PI * 2)).toBeLessThan(5e-3);
        expect(relErr(small, Math.PI / 2)).toBeLessThan(5e-3);
    });

    it('a drawn disc centered on its axis is an exact sphere of eight patches, and saves and loads byte for byte', () => {
        const mesh = new HalfEdgeMesh();
        const face = disc(mesh, 0, 1.5);
        // It used to be refused: the axis meets the circle between its ends.
        expect(planRevolve(mesh, { kind: 'face', face }, Z_AXIS).ok).toBe(true);
        const applied = revolve(mesh, { kind: 'face', face }, Z_AXIS, FULL);
        expect(applied.simple).toBe(true);
        expect(mesh.faces.size).toBe(8);
        expect(kinds(mesh).every((k) => k === 'rational-bezier-bicubic-patch')).toBe(true);
        expect(validateMesh(mesh, '+1', { expectClosed: true })).toEqual([]);
        for (const v of mesh.vertices.values()) expect(v.position.length()).toBeCloseTo(1.5, 12);
        const vols = shellVolumes(mesh);
        expect(vols).toHaveLength(1);
        expect(relErr(vols[0], (4 / 3) * Math.PI * 1.5 ** 3)).toBeLessThan(5e-3);
        const json = JSON.stringify(meshToJSON(mesh));
        const back = new HalfEdgeMesh();
        meshFromJSON(back, JSON.parse(json));
        expect(JSON.stringify(meshToJSON(back))).toBe(json);
    });

    it('a disc off its axis but crossed by it: each side sweeps its own solid, exact and right in volume', () => {
        const mesh = new HalfEdgeMesh();
        const face = disc(mesh, 0.5, 1);
        revolve(mesh, { kind: 'face', face }, Z_AXIS, FULL);
        expect(kinds(mesh).filter((k) => k === 'rational-bezier-bicubic-patch').length).toBeGreaterThanOrEqual(16);
        expect(kinds(mesh).every((k) => k === 'rational-bezier-bicubic-patch')).toBe(true);
        expect(validateMesh(mesh, '+1', { expectClosed: true })).toEqual([]);
        // Each side's solid is the disc of radius `xmax(z)` at every height.
        const right = simpson((z) => Math.PI * (0.5 + Math.sqrt(Math.max(0, 1 - z * z))) ** 2, -1, 1);
        const h = Math.sqrt(0.75);
        const left = simpson((z) => Math.PI * (Math.sqrt(Math.max(0, 1 - z * z)) - 0.5) ** 2, -h, h);
        const [big, small] = shellVolumes(mesh, 1e-4);
        expect(relErr(big, right)).toBeLessThan(5e-3);
        expect(relErr(small, left)).toBeLessThan(1e-2);
    });

    it('a half circle wire across its axis is one exact dome (both halves sweep the same surface)', () => {
        const mesh = new HalfEdgeMesh();
        const a = mesh.addVertex(new Vector3(-1, 0, 0));
        const b = mesh.addVertex(new Vector3(1, 0, 0));
        const arc = normalizeArcBasis({
            type: 'arc', center: new Vector3(0, 0, 0), normal: new Vector3(0, 1, 0), radius: 1,
            startAngle: 0, sweepAngle: Math.PI, refAxis: new Vector3(-1, 0, 0),
        });
        const e = mesh.makeArcEdge(a, b, arc, true);
        // The arc runs from (−1, 0, 0) over the top (0, 0, 1) to (1, 0, 0).
        expect(e.curve.type).toBe('arc');
        const chain = { vertices: [a, b], edgeIds: [e.id, e.twin!.id] };
        revolve(mesh, { kind: 'wire', chain: chain as never }, Z_AXIS, FULL);
        expect(mesh.faces.size).toBe(4);
        expect(kinds(mesh).every((k) => k === 'rational-bezier-bicubic-patch')).toBe(true);
        expect(validateMesh(mesh)).toEqual([]);
        for (const v of mesh.vertices.values()) expect(v.position.length()).toBeCloseTo(1, 12);
    });
});
