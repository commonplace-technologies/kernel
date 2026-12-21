// Regression for docs/limitations/retired/adr-026-g-a-bsp-boolean-s-curved-walls-come-back-on-their-surface-only.md
import { describe, it, expect, beforeAll } from 'vitest';
import { Vector3 } from '../../math/linear';
import { HalfEdgeMesh } from '../HalfEdgeMesh';
import { validateMesh } from '../MeshValidator';
import { addCuboidShell } from '../CuboidBuilder';
import { meshDifference } from '../../bsp/MeshBoolean';
import { loadDevelopedArcEvaluator } from '../DevelopedArcCore';
import { projectToRailPair } from '../../math/RailPairSurface';
import type { TrimmedRailRefitReport } from '../../bsp/TrimmedRailRefit';
import { monogonHost, localBox, refit } from '../../bsp/TrimmedRailRefit.testutil';
import { imprintDevelopedCircle } from '../DevelopedCircleImprint';

// ════════════════════════════════════════════════════════════════════
// ADR-108 K4 — every rail kind by value through a Boolean. The ADR-026 §G
// entry's "(2) a source whose rails the by-value form does not carry
// (rational / general Bezier rails, the surface-trim rails of an Offset
// bump wall)" and "under the re-fit a bump's own wall and cap come back
// faceted" — CLOSED 2026-10-15.
// ════════════════════════════════════════════════════════════════════

describe('regression: a Bézier-railed wall and an Offset bump\'s side and cap came back faceted through a Boolean (source-rails-not-carried) — CLOSED 2026-10-15', () => {
    beforeAll(async () => { await loadDevelopedArcEvaluator(); });

    it('a wall between rational cubic rails comes back as one trimmed-rail face carrying them', async () => {
        const { bezierWallPrism, FRAMES: BW } = await import('../../bsp/BezierWallSolids.testutil');
        const s = bezierWallPrism(BW[1], 'rational-bezier-cubic');
        const box = new HalfEdgeMesh();
        addCuboidShell(box, { min: new Vector3(1.2, 2, 1), max: new Vector3(2.2, 7, 4) });
        for (const v of box.vertices.values()) v.position.copy(BW[1].map(v.position));
        const report: TrimmedRailRefitReport = { refitted: [], bailed: [], maxSnap: 0, curvedFacetCount: 0, stillFacetedCount: 0 };
        const r = meshDifference(s.mesh, box, { refitCurvedFaces: true, refitReport: report });
        expect(r.ok).toBe(true);
        expect(report.bailed).toEqual([]);
        expect(report.stillFacetedCount).toBe(0);
        const rails = [...(r.ok ? r.mesh.faces.values() : [])].flatMap((f) => (f.surface.kind === 'trimmed-rail' ? [f.surface.rails.railA.type] : []));
        expect(rails).toContain('rational-bezier-cubic');
    }, 120_000);

    it('a raised circle on a trimmed-rail wall: a later Boolean keeps the wall, the bump\'s side and its cap curved', () => {
        const R = 5, H = 8;
        const host = monogonHost('cylinder', { radius: R, height: H });
        const { mesh, report: first } = refit(host, localBox(host, new Vector3(-0.3 * R, 0.6 * R, 0.6 * H), new Vector3(0.3 * R, 1.4 * R, 1.3 * H)));
        const wall = mesh.faces.get(first.refitted[0].faceId)!;
        if (wall.surface.kind !== 'trimmed-rail') throw new Error('not a trimmed-rail wall');
        const uv = projectToRailPair(wall.surface.rails, new Vector3(R, 0, 0.4 * H));
        const { disc } = imprintDevelopedCircle(mesh, wall, [uv.u, uv.v], 1);
        mesh.extrudeFace(disc, 0.4);
        // A slab across the bump, below the notch.
        const slab = new HalfEdgeMesh();
        addCuboidShell(slab, { min: new Vector3(-20, -20, 0.4 * H + 0.3), max: new Vector3(20, 20, 0.55 * H) });
        const report: TrimmedRailRefitReport = { refitted: [], bailed: [], maxSnap: 0, curvedFacetCount: 0, stillFacetedCount: 0 };
        const r = meshDifference(mesh, slab, { refitCurvedFaces: true, refitReport: report });
        expect(r.ok).toBe(true);
        expect(report.bailed).toEqual([]);
        expect(report.stillFacetedCount).toBe(0);
        if (!r.ok) return;
        expect(validateMesh(r.mesh, '+1', { expectClosed: true })).toEqual([]);
        const rimRails = [...r.mesh.faces.values()].filter((f) => f.surface.kind === 'trimmed-rail'
            && f.surface.rails.railA.type === 'trim-rim');
        // The bump's side (developed-circle rims) and its cap (the wall's rows, lifted).
        expect(rimRails.length).toBe(2);
    }, 240_000);
});