/**
 * The sweep that retired the holed-curved-band Boolean
 * residual (`HoledCurvedRecombination.regression.test.ts`).
 *
 * The residual looked like a `u`-column fault: a cutter failed iff its
 * angular reach overlapped the window's θ range, whatever its height.
 * The real cause was one stage earlier and one face over — the PANE
 * across the window's rim. The shared per-edge densification pulls the
 * window's straight rim onto the curved wall, so the pane's dense
 * boundary bows off the pane plane, and `pushPlanarFace` stamped every
 * pane triangle with the one analytic normal anyway. `buildBspTree`
 * anchors a splitter's plane at its first vertex, so each pane triangle
 * split space along a plane `y = c` its own other vertices are not on,
 * and every cutter fragment beyond it was classified as exterior. θ-
 * overlap was simply "reaches the `y` band those planes cover".
 *
 * This sweep crosses cutter angle × cutter height × window placement
 * (including a window straddling the monogon seam) on both the digon
 * and the monogon wall, and asserts every combination differences to
 * ONE validator-clean closed solid. It is count-based: one tally per
 * wall, reported as the failing combinations so a regression names its
 * own cases. Before the fix, 24 of these 32 combinations failed with
 * `open-result` (every one but the diametrically clear cutter).
 */
import { describe, it, expect } from 'vitest';
import { Vector3 } from '../math/linear';
import { HalfEdgeMesh, type HalfEdge } from '../half-edge/HalfEdgeMesh';
import type { ArcCurve } from '../half-edge/EdgeCurve';
import { addCuboidShell, closeBottomFromNullFaceLoop } from '../half-edge/CuboidBuilder';
import { validateMesh, computeEulerPoincareCounts } from '../half-edge/MeshValidator';
import { isEffectivelyPlanar } from '../half-edge/RuledSurface';
import { sampleHalfEdgeUniform } from '../half-edge/EdgeTessellation';
import { meshDifference } from './MeshBoolean';

const R = 5, H = 8, Z0 = 3, Z1 = 5;
const DEG = Math.PI / 180;
const onCyl = (t: number, z: number) => new Vector3(R * Math.cos(t), R * Math.sin(t), z);

/** Punch a θ ∈ [t0, t1], z ∈ [Z0, Z1] window into `wallId`. */
function addWindow(mesh: HalfEdgeMesh, wallId: string, t0: number, t1: number): void {
    const corners = [onCyl(t0, Z0), onCyl(t1, Z0), onCyl(t1, Z1), onCyl(t0, Z1)];
    const before = new Set(mesh.faces.keys());
    const loops = mesh.faces.get(wallId)!.innerLoops.length;
    const first = mesh.addVertex(corners[0]);
    let prev = first;
    for (let i = 1; i < 4; i++) prev = mesh.makeEdgeVertex(prev, corners[i]).vertex;
    mesh.makeFaceEdge(prev, first);
    const wall = mesh.faces.get(wallId)!;
    if (wall.innerLoops.length === loops) {
        const pane = [...mesh.faces.values()].find((f) => !before.has(f.id))!;
        mesh.punchHole(wall, pane.outerLoop!.twin!);
    }
    if (wall.innerLoops.length !== loops + 1) throw new Error('addWindow: no inner loop');
}

/** Outward digon cylinder; the window goes in the +Y band (θ ∈ (0, π)). */
function digonCylinder(t0: number, t1: number): HalfEdgeMesh {
    const mesh = new HalfEdgeMesh();
    const v1 = mesh.addVertex(new Vector3(R, 0, H));
    const v2 = mesh.addVertex(new Vector3(-R, 0, H));
    const arc = (s: number): ArcCurve => ({
        type: 'arc', center: new Vector3(0, 0, H), normal: new Vector3(0, 0, 1),
        radius: R, startAngle: s, sweepAngle: Math.PI, refAxis: new Vector3(1, 0, 0),
    });
    mesh.makeArcEdge(v1, v2, arc(0));
    mesh.makeArcEdge(v1, v2, arc(Math.PI), false, true);
    const disk = [...mesh.faces.values()][0];
    const bot = disk.outerLoop!.twin!;
    mesh.extrudeFace(disk, -H);
    closeBottomFromNullFaceLoop(mesh, bot);
    const band = [...mesh.faces.values()].find(
        (f) => f.surface.kind === 'ruled' && !isEffectivelyPlanar(mesh, f) &&
            sampleHalfEdgeUniform((f.surface as { railA: HalfEdge }).railA, 3)[1].y > 0,
    )!;
    addWindow(mesh, band.id, t0, t1);
    return mesh;
}

/** Monogon (full-circle) cylinder — the shape Circle + Offset authors. */
function monogonCylinder(t0: number, t1: number): HalfEdgeMesh {
    const mesh = new HalfEdgeMesh();
    const { face: disk } = mesh.makeCircleEdge(new Vector3(0, 0, 0), R, new Vector3(0, 0, 1));
    const bot = disk.outerLoop!.twin!;
    mesh.extrudeFace(disk, H);
    closeBottomFromNullFaceLoop(mesh, bot);
    const wall = [...mesh.faces.values()].find((f) => f.surface.kind === 'ruled')!;
    addWindow(mesh, wall.id, t0, t1);
    return mesh;
}

/** An axis-aligned notch box centered on the wall at angle `phi`, spanning
 *  z ∈ [z, z + 1]. */
function notch(phi: number, z: number): HalfEdgeMesh {
    const c = onCyl(phi, 0);
    const mesh = new HalfEdgeMesh();
    addCuboidShell(mesh, {
        min: new Vector3(c.x - 1.2, c.y - 1.2, z),
        max: new Vector3(c.x + 1.2, c.y + 1.2, z + 1),
    });
    return mesh;
}

/** Cutter heights: well clear below the window, and crossing its sill. */
const HEIGHTS = [0.5, 2.5];

interface Case { window: [number, number]; build: (t0: number, t1: number) => HalfEdgeMesh }

/** Difference every (window, cutter angle, cutter height) and return the
 *  combinations that did NOT come back as one clean closed solid. */
function sweep(windows: Array<[number, number]>, build: Case['build']): string[] {
    const failures: string[] = [];
    for (const [a0, a1] of windows) {
        const t0 = a0 * DEG, t1 = a1 * DEG, mid = (t0 + t1) / 2;
        // Centered on the window, on a jamb, one cutter-width past the
        // jamb (the original residual's geometry), and diametrically
        // clear — the one placement that already passed before the fix.
        const angles = [mid, t1, t1 + 12 * DEG, mid + Math.PI];
        for (const phi of angles) {
            for (const z of HEIGHTS) {
                const label = `window [${a0}°, ${a1}°] cutter φ=${(phi / DEG).toFixed(1)}° z=${z}`;
                const result = meshDifference(build(t0, t1), notch(phi, z));
                if (!result.ok) { failures.push(`${label}: ${result.detail}`); continue; }
                const errors = validateMesh(result.mesh, '+1', { expectClosed: true });
                const { C } = computeEulerPoincareCounts(result.mesh);
                if (errors.length > 0 || C !== 1) {
                    failures.push(`${label}: C=${C}, ${errors.length} validator error(s)`);
                }
            }
        }
    }
    return failures;
}

describe('holed curved band — cutter angle × height × window sweep', () => {
    it('digon wall: every combination differences to one clean closed solid', () => {
        expect(sweep([[60, 120], [110, 170]], digonCylinder)).toEqual([]);
    }, 60_000);

    it('monogon wall, including a window straddling the seam', () => {
        expect(sweep([[45, 90], [-30, 30]], monogonCylinder)).toEqual([]);
    }, 60_000);
});
