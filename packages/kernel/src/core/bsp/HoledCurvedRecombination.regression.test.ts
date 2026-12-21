/**
 * The holed-curved-band Boolean residual, RETIRED
 * 2026-09-24. Kept as the regression that proves it closed.
 *
 * `TessellationGateway` hands `MeshBoolean` a watertight soup for a
 * curved operand carrying a window (arc-bounded caps,
 * hole-rim column crossings), yet the Boolean returned `open-result` for
 * some cutter placements. It was characterized as a `u`-overlap fault: a
 * cutter failed iff its angular reach overlapped the window's θ range,
 * regardless of z, surfacing as null twins on the cutter's own z planes
 * at radius R. Five controls (below) ruled out holed faces in general,
 * the selection table, slivers, duplicated fragments and the operand.
 *
 * **The root cause was the PANE, not the band's columns.** The window's
 * rim edges are `LineCurve`s, but the shared per-edge densification
 * (tier 3) pulls them onto the curved wall, and the pane across the rim
 * reads those very points — so its dense boundary bows up to a sagitta
 * (≈ 0.67 here) off the pane plane. `pushPlanarFace` still stamped every
 * pane triangle with the pane's one analytic normal, and `buildBspTree`
 * takes a splitter's plane as `normal` anchored at `vertices[0]`: each
 * pane triangle split A's space along a plane `y = c` through one of its
 * rim points, which its own other vertices are not on. A point as plainly
 * interior as `(0, 4.4, 1)` classified OUT. Any cutter fragment with
 * `y > R·sin 60°` — i.e. whose θ range overlaps the window, at any z —
 * was routed to the exterior and dropped, while A's wall beside it was
 * correctly dropped as inside B: the gap between them is exactly the
 * null-twin ring on the cutter's z planes.
 *
 * The fix gives a planar face whose dense boundary has left its plane
 * per-triangle planes (orientation resolved once per face), keeping the
 * single analytic normal — byte-for-byte — for every genuinely planar
 * face. The cutter-angle × height × window sweep that guards it lives in
 * `HoledCurvedBooleanSweep.test.ts`.
 */
import { describe, it, expect } from 'vitest';
import { Vector3 } from '../math/linear';
import { HalfEdgeMesh, type HalfEdge } from '../half-edge/HalfEdgeMesh';
import type { ArcCurve } from '../half-edge/EdgeCurve';
import { addCuboidShell, closeBottomFromNullFaceLoop } from '../half-edge/CuboidBuilder';
import { validateMesh, computeEulerPoincareCounts } from '../half-edge/MeshValidator';
import { isEffectivelyPlanar } from '../half-edge/RuledSurface';
import { sampleHalfEdgeUniform } from '../half-edge/EdgeTessellation';
import { tessellateMeshForBsp } from './TessellationGateway';
import {
    buildBspTree,
    classifyPointAgainstBspTree,
    classifyVertexAgainstPlane,
} from './BspTree';
import { assembleBrep } from './AssembleBrep';
import { meshDifference } from './MeshBoolean';

const R = 5, H = 8;
const onCyl = (t: number, z: number) =>
    new Vector3(R * Math.cos(t), R * Math.sin(t), z);

/** Outward-oriented digon cylinder; `holed` punches a window into the
 *  +Y band at θ ∈ [60°, 120°], z ∈ [3, 5]. */
function digonCylinder(holed: boolean): HalfEdgeMesh {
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
    if (!holed) return mesh;

    const band = Array.from(mesh.faces.values()).find(
        (f) => f.surface.kind === 'ruled' && !isEffectivelyPlanar(mesh, f) &&
            sampleHalfEdgeUniform((f.surface as { railA: HalfEdge }).railA, 3)[1].y > 0,
    )!;
    const corners = [
        onCyl(Math.PI / 3, 3), onCyl((2 * Math.PI) / 3, 3),
        onCyl((2 * Math.PI) / 3, 5), onCyl(Math.PI / 3, 5),
    ];
    const before = new Set(mesh.faces.keys());
    const a0 = mesh.addVertex(corners[0]);
    const a1 = mesh.makeEdgeVertex(a0, corners[1]).vertex;
    const a2 = mesh.makeEdgeVertex(a1, corners[2]).vertex;
    const a3 = mesh.makeEdgeVertex(a2, corners[3]).vertex;
    mesh.makeFaceEdge(a3, a0);
    const pane = [...mesh.faces.values()].find((f) => !before.has(f.id))!;
    const fresh = mesh.faces.get(band.id)!;
    if (fresh.innerLoops.length === 0) mesh.punchHole(fresh, pane.outerLoop!.twin!);
    return mesh;
}

/** Cuboid with a window punched in its +X wall — a PLANAR holed face. */
function holedBox(): HalfEdgeMesh {
    const mesh = new HalfEdgeMesh();
    addCuboidShell(mesh, { min: new Vector3(0, 0, 0), max: new Vector3(10, 10, 8) });
    const wall = [...mesh.faces.values()].find((f) => {
        const vs = mesh.getFaceVertices(f, 'outer');
        return vs.length === 4 && vs.every((v) => Math.abs(v.position.x - 10) < 1e-9);
    })!;
    const c = [
        new Vector3(10, 3, 3), new Vector3(10, 7, 3),
        new Vector3(10, 7, 5), new Vector3(10, 3, 5),
    ];
    const before = new Set(mesh.faces.keys());
    const v0 = mesh.addVertex(c[0]);
    const v1 = mesh.makeEdgeVertex(v0, c[1]).vertex;
    const v2 = mesh.makeEdgeVertex(v1, c[2]).vertex;
    const v3 = mesh.makeEdgeVertex(v2, c[3]).vertex;
    mesh.makeFaceEdge(v3, v0);
    const pane = [...mesh.faces.values()].find((f) => !before.has(f.id))!;
    const fresh = mesh.faces.get(wall.id)!;
    if (fresh.innerLoops.length === 0) mesh.punchHole(fresh, pane.outerLoop!.twin!);
    return mesh;
}

function cuboid(min: Vector3, max: Vector3): HalfEdgeMesh {
    const mesh = new HalfEdgeMesh();
    addCuboidShell(mesh, { min, max });
    return mesh;
}

// The formerly-failing cutter: an x ≤ −2 slab at z ∈ [0.5, 1.5]. Its reach
// on the wall is θ ∈ [114°, 246°], which overlaps the window's 60–120° —
// i.e. it reaches `y > R·sin 60°`, where the pane's unsound planes lay.
const OVERLAPPING = (): HalfEdgeMesh =>
    cuboid(new Vector3(-9, -9, 0.5), new Vector3(-2, 9, 1.5));

describe('holed curved band — the retired recombination residual', () => {
    it('a cutter whose θ range overlaps the window differences cleanly', () => {
        const operand = digonCylinder(true);
        const result = meshDifference(operand, OVERLAPPING());
        expect(result.ok).toBe(true);
        if (!result.ok) throw new Error(result.detail);
        expect(validateMesh(result.mesh, '+1', { expectClosed: true })).toEqual([]);
        const { V, E, F, H, C, G } = computeEulerPoincareCounts(result.mesh);
        expect(C).toBe(1);
        expect(G).toBe(0);
        expect(V - E + F - H).toBe(2);
        // The operand is untouched.
        expect(validateMesh(operand)).toEqual([]);
        let holes = 0;
        for (const f of operand.faces.values()) holes += f.innerLoops.length;
        expect(holes).toBe(1);
    });

    it('ROOT CAUSE: every polygon the gateway emits lies on its own splitting plane', () => {
        // `buildBspTree` splits by `normal` anchored at `vertices[0]`, so a
        // polygon whose other vertices are off that plane is an unsound
        // splitter. The pane across the window's bowed rim used to emit
        // 44 such triangles (off by up to a sagitta); none may remain.
        const polys = tessellateMeshForBsp(digonCylinder(true), 'A');
        const unsound = polys.filter((p) => p.vertices.some(
            (v) => classifyVertexAgainstPlane(v, p.vertices[0], p.normal) !== 'on',
        ));
        expect(unsound.length).toBe(0);
    });

    it('ROOT CAUSE: an interior point on the window side classifies IN', () => {
        // The misclassified probe: plainly inside the cylinder, below the
        // window, at the window's θ. It used to classify OUT.
        const tree = buildBspTree(tessellateMeshForBsp(digonCylinder(true), 'A'))!;
        expect(classifyPointAgainstBspTree(new Vector3(0, 4.4, 1), tree)).toBe('in');
        expect(classifyPointAgainstBspTree(new Vector3(-2.2, 4.4, 1), tree)).toBe('in');
    });

    it('CONTROL: the same operand hands over a WATERTIGHT soup', () => {
        // Watertight was never the problem — the soup's PLANES were.
        const polys = tessellateMeshForBsp(digonCylinder(true), 'A');
        const plain = assembleBrep(polys);
        expect(validateMesh(plain, '+1', { expectClosed: true })).toEqual([]);
        const { V, E, F, H, C, G } = computeEulerPoincareCounts(plain);
        expect(V - E + F - H).toBe(2);
        expect(C).toBe(1);
        expect(G).toBe(0);
    });

    it('CONTROL: a cutter clear of the window\'s θ range (passed before the fix too)', () => {
        // Same z-band, moved round the cylinder below the pane planes'
        // `y` band — this always passed, which is what made the fault
        // look like a `u`-column effect.
        const clear = meshDifference(
            digonCylinder(true), cuboid(new Vector3(-9, -9, 0.5), new Vector3(9, -4, 1.5)),
        );
        expect(clear.ok).toBe(true);
        if (!clear.ok) throw new Error(clear.detail);
        expect(validateMesh(clear.mesh, '+1', { expectClosed: true })).toEqual([]);
    });

    it('CONTROL: the UNHOLED operand takes the overlapping cutter fine', () => {
        const plain = meshDifference(digonCylinder(false), OVERLAPPING());
        expect(plain.ok).toBe(true);
        if (!plain.ok) throw new Error(plain.detail);
        expect(validateMesh(plain.mesh, '+1', { expectClosed: true })).toEqual([]);
    });

    it('CONTROL: a PLANAR holed face is unaffected by the same overlap', () => {
        // A flat wall's window has a flat pane: its rim is not pulled
        // anywhere, so the pane's dense boundary stays on its plane.
        const result = meshDifference(
            holedBox(), cuboid(new Vector3(8, 3, 0.5), new Vector3(12, 7, 1.5)),
        );
        expect(result.ok).toBe(true);
        if (!result.ok) throw new Error(result.detail);
        expect(validateMesh(result.mesh, '+1', { expectClosed: true })).toEqual([]);
    });
});
