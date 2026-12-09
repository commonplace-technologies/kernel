// Regression for docs/limitations/retired/a-window-edge-drawn-across-a-full-cylinder-s-seam-was-store.md
import { describe, it, expect } from 'vitest';
import { Vector3 } from '../../math/linear';
import { HalfEdgeMesh, type Face } from '../HalfEdgeMesh';
import { closeBottomFromNullFaceLoop } from '../CuboidBuilder';
import { tessellateSurfaceTrim } from '../EdgeTessellation';
import type { SurfaceTrim } from '../EdgeCurve';

// ─────────────────────────────────────────────────────────────────────
// Phase 4 authoring stores a chord that straddles a
// closed band's seam as a `uv-line` trim going the LONG way round. On a
// monogon (full-circle) cylinder wall, `u = 0` and `u = 1` are the same
// ruling. `surfaceTrimForChord` projects each endpoint independently into
// [0, 1), so a short horizontal edge from θ = −20° to θ = +20° becomes
// `u ≈ 0.944 → 0.056`: a trim whose tessellation runs 320° round the
// back of the wall. The validator passes it (both endpoints are on the
// host). Found by the ADR-026 4c-3a work, whose seam-straddle
// fixture re-encodes the trim as continuous `u` to get the short way.
//
// CLOSED 2026-09-24 (ADR-026 Q8 change): `surfaceTrimForChord` now chooses
// the endpoint encoding with |Δu| ≤ ½ on a wrapped host (continuous `u`
// across the seam); the `it.fails` is flipped and the "today: ~320°" half
// removed.
describe('regression: a chord across a closed band\'s seam is stored the long way round — CLOSED 2026-09-24', () => {
    const R = 5, H = 8;
    function monogonWall(): { mesh: HalfEdgeMesh; wall: Face } {
        const mesh = new HalfEdgeMesh();
        const { face: disk } = mesh.makeCircleEdge(new Vector3(0, 0, 0), R, new Vector3(0, 0, 1));
        const baseOuterTwin = disk.outerLoop!.twin!;
        mesh.extrudeFace(disk, H);
        closeBottomFromNullFaceLoop(mesh, baseOuterTwin);
        const wall = [...mesh.faces.values()].find((f) => f.surface.kind === 'ruled');
        if (!wall) throw new Error('no ruled wall');
        return { mesh, wall };
    }
    const onWall = (deg: number, z: number) => new Vector3(
        R * Math.cos((deg * Math.PI) / 180), R * Math.sin((deg * Math.PI) / 180), z,
    );
    /** θ of every on-surface sample of the trim, in degrees (−180, 180]. */
    function sweptDegrees(mesh: HalfEdgeMesh, wall: Face, trim: SurfaceTrim): number {
        const pts = tessellateSurfaceTrim(trim, wall, mesh)!;
        let total = 0;
        for (let i = 1; i < pts.length; i++) {
            let d = Math.atan2(pts[i].y, pts[i].x) - Math.atan2(pts[i - 1].y, pts[i - 1].x);
            if (d > Math.PI) d -= 2 * Math.PI;
            if (d < -Math.PI) d += 2 * Math.PI;
            total += d;
        }
        return Math.abs((total * 180) / Math.PI);
    }

    it('stores a −20° → +20° chord as the short 40° trim', () => {
        const { mesh, wall } = monogonWall();
        const trim = mesh.surfaceTrimForChord(onWall(-20, 3), onWall(20, 3), wall)!;
        expect(trim).not.toBeNull();
        expect(sweptDegrees(mesh, wall, trim)).toBeCloseTo(40, 0);
    });

    it('both directions across the seam are short (+20° → −20° too)', () => {
        const { mesh, wall } = monogonWall();
        const trim = mesh.surfaceTrimForChord(onWall(20, 3), onWall(-20, 3), wall)!;
        expect(sweptDegrees(mesh, wall, trim)).toBeCloseTo(40, 0);
    });

    it('control: a chord clear of the seam (30° → 70°) is stored the short way', () => {
        const { mesh, wall } = monogonWall();
        const trim = mesh.surfaceTrimForChord(onWall(30, 3), onWall(70, 3), wall)!;
        expect(sweptDegrees(mesh, wall, trim)).toBeCloseTo(40, 0);
    });
});