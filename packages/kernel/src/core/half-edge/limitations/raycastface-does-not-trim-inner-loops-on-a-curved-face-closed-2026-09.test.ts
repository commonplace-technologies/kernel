// Regression for docs/limitations/retired/raycastface-did-not-trim-inner-loops.md
import { describe, it, expect, beforeAll } from 'vitest';
import { Vector3, Ray } from '../../math/linear';
import { HalfEdgeMesh, type Face } from '../HalfEdgeMesh';
import { addCuboidShell, closeBottomFromNullFaceLoop } from '../CuboidBuilder';
import { hasRails } from '../FaceSurface';
import { sampleHalfEdgeUniform } from '../EdgeTessellation';
import type { ArcCurve } from '../EdgeCurve';
import { loadHostPatchImpl } from '../HostPatchCore';
import { isEffectivelyPlanar, raycastFace } from '../RuledSurface';

// ---------------------------------------------------------------------------
// Limitation: `raycastFace` does not trim inner loops on a CURVED face
// ---------------------------------------------------------------------------
//
// The limitations list: "`raycastFace` — inner loops on curved
// faces are not trimmed" — CLOSED 2026-09-24 by ADR-026 slice 4c-5.
//
// `raycastFace`'s PLANAR branch has picked the trimmed region since 2026-09-20.
// Its rail-pair CURVED branch used to intersect the full strip and never
// read `face.innerLoops`, so a ray through a window drawn on a cylinder
// wall reported the WALL. Slice 4c-5 (`CurvedFacePick.ts`) made the strip
// raycast an ordered all-hits query with each hit's `(u, v)` read off its
// triangle's grid parameters, and rejects hits inside a hole: analytically
// for a developed-circle ring, even-odd in `(u, v)` for any other loop
// (its boundary polyline inverted with `projectPointToRuledUV`, unwrapped
// across a closed band's seam). The first surviving hit may be the SAME
// face's far side, seen through the hole.
//
// The assertion below sat as `it.fails` until then; it is now `it`. The
// pick module is lazy (it rides in the developed-arc chunk), so the suite
// awaits it — until it loads, a holed curved face picks untrimmed, as
// before.
describe('regression: raycastFace does not trim inner loops on a curved face — CLOSED 2026-09-24 (4c-5)', () => {
    beforeAll(async () => { await loadHostPatchImpl(); });
    const R = 5, H = 8;
    const onCyl = (t: number, z: number) => new Vector3(R * Math.cos(t), R * Math.sin(t), z);

    /** Outward digon cylinder with a window in the +Y band at
     *  θ ∈ [60°, 120°], z ∈ [3, 5] (the fixture). */
    function holedDigonCylinder(): { mesh: HalfEdgeMesh; band: Face } {
        const mesh = new HalfEdgeMesh();
        const v1 = mesh.addVertex(new Vector3(R, 0, H));
        const v2 = mesh.addVertex(new Vector3(-R, 0, H));
        const arc = (start: number): ArcCurve => ({
            type: 'arc', center: new Vector3(0, 0, H), normal: new Vector3(0, 0, 1),
            radius: R, startAngle: start, sweepAngle: Math.PI, refAxis: new Vector3(1, 0, 0),
        });
        mesh.makeArcEdge(v1, v2, arc(0));
        mesh.makeArcEdge(v1, v2, arc(Math.PI), false, true);
        const disk = Array.from(mesh.faces.values())[0];
        const bot = disk.outerLoop!.twin!;
        mesh.extrudeFace(disk, -H);
        closeBottomFromNullFaceLoop(mesh, bot);
        const band = Array.from(mesh.faces.values()).find(
            (f) => hasRails(f.surface) && !isEffectivelyPlanar(mesh, f) &&
                sampleHalfEdgeUniform(f.surface.railA, 3)[1].y > 0,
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
        expect(fresh.innerLoops.length).toBe(1);
        return { mesh, band: fresh };
    }

    /** A ray traveling −Y at height z through x — it meets the +Y band at
     *  y = √(R² − x²). */
    const inwardRay = (x: number, z: number) => new Ray(new Vector3(x, 20, z), new Vector3(0, -1, 0));

    it('SHOULD miss the wall when the ray goes through its window', () => {
        const { mesh, band } = holedDigonCylinder();
        const out = new Vector3();
        // Window center: θ = 90°, z = 4 ⇒ (0, 5, 4).
        expect(raycastFace(band, mesh.getFaceVertices(band), inwardRay(0, 4), out)).toBe(false);
    });

    it('the curved wall beside the window still picks, on the wall', () => {
        const { mesh, band } = holedDigonCylinder();
        const out = new Vector3();
        // θ = 90°, z = 1 — below the window.
        expect(raycastFace(band, mesh.getFaceVertices(band), inwardRay(0, 1), out)).toBe(true);
        expect(out.y).toBeGreaterThan(R - 0.01);
        expect(out.z).toBeCloseTo(1, 6);
        // θ ≈ 37°, z = 4 — beside it.
        expect(raycastFace(band, mesh.getFaceVertices(band), inwardRay(4, 4), out)).toBe(true);
        expect(Math.hypot(out.x, out.y)).toBeGreaterThan(R - 0.01);
    });

    it('the same window in a FLAT wall is trimmed (the planar branch is honest)', () => {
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
        const w1 = mesh.makeEdgeVertex(v0, c[1]).vertex;
        const w2 = mesh.makeEdgeVertex(w1, c[2]).vertex;
        const w3 = mesh.makeEdgeVertex(w2, c[3]).vertex;
        mesh.makeFaceEdge(w3, v0);
        const pane = [...mesh.faces.values()].find((f) => !before.has(f.id))!;
        const holed = mesh.faces.get(wall.id)!;
        if (holed.innerLoops.length === 0) mesh.punchHole(holed, pane.outerLoop!.twin!);
        expect(holed.innerLoops.length).toBe(1);
        expect(hasRails(holed.surface)).toBe(true); // a `ruled` quad, geometrically flat

        const out = new Vector3();
        const along = (y: number, z: number) => new Ray(new Vector3(30, y, z), new Vector3(-1, 0.02, 0.01).normalize());
        // Through the window: misses the wall, hits the pane.
        expect(raycastFace(holed, mesh.getFaceVertices(holed), along(4.6, 3.8), out)).toBe(false);
        expect(raycastFace(pane, mesh.getFaceVertices(pane), along(4.6, 3.8), out)).toBe(true);
        // Beside the window: hits the wall.
        expect(raycastFace(holed, mesh.getFaceVertices(holed), along(1, 1), out)).toBe(true);
        expect(out.x).toBeCloseTo(10, 9);
    });
});