// Regression for docs/limitations/retired/adr-026-phase-4c-the-developed-circle-trim-is-exact-on-developable-hos.md
import { describe, it, expect, beforeAll } from 'vitest';
import { HalfEdgeMesh, type Face } from '../HalfEdgeMesh';
import { validateMesh } from '../MeshValidator';
import { hasRails } from '../FaceSurface';
import { cylinderWall } from '../../bsp/TessellationGateway.hostPatch.testutil';
import { loadHostPatchImpl } from '../HostPatchCore';
import { imprintDevelopedCircle } from '../DevelopedCircleImprint';
import { type DevelopedArcTrim } from '../EdgeCurve';
import { projectPointToRuledUV } from '../PointLocation';
import { buildMonogonSolid } from '../DevelopedArcTrim.testutil';
import { developSurfaceTrimHost } from '../DevelopedArcTrim';
import { relocateClosedBandSeam } from '../ClosedBandSeamRelocation';
import { developPoint } from '../../math/RuledDevelopment';

describe('regression: ADR-026 4c-S — a straddling decal moves the seam pillar; a wall with no clear ruling keeps S-b', () => {
    beforeAll(async () => { await loadHostPatchImpl(); });

    /** Does the pillar pass through any decal? (developed distance < r) */
    function pillarInsideSomeDecal(mesh: HalfEdgeMesh, wall: Face): boolean {
        if (!hasRails(wall.surface)) throw new Error('rails');
        const hd = developSurfaceTrimHost(wall);
        if (!hd.ok) throw new Error(hd.detail);
        const p = wall.surface.railA.next!;
        const rings = [...mesh.halfEdges.values()].map((h) => h.curve)
            .filter((c): c is DevelopedArcTrim => c.type === 'surface-trim' && c.uvCurve.type === 'developed-arc');
        for (let i = 0; i <= 32; i++) {
            const q = p.twin!.vertex.position.clone().lerp(p.vertex.position, i / 32);
            const uv = projectPointToRuledUV(q, wall)!;
            for (const t of rings) {
                const [cu, cv] = t.uvCurve.center;
                const a = developPoint(hd.development, uv.u + Math.round(cu - uv.u), uv.v);
                const c = developPoint(hd.development, cu, cv);
                if (Math.hypot(a.x - c.x, a.y - c.y) < t.uvCurve.radius) return true;
            }
        }
        return false;
    }

    it('a decal on the seam: the imprint relocates the pillar off it (S-a)', () => {
        const w = cylinderWall('monogon cylinder', 5, 8);
        const res = imprintDevelopedCircle(w.mesh, w.host, [0, 0.45], 1.5);
        expect(res.seam?.status).toBe('relocated');
        expect(pillarInsideSomeDecal(w.mesh, w.host)).toBe(false);
        expect(validateMesh(w.mesh)).toEqual([]);
    });

    it('RESIDUAL: decals covering every ruling — refused no-clear-seam, the pillar still crosses a decal, still clean', () => {
        const { mesh, wall } = buildMonogonSolid({ radius: 1, height: 10 });
        const at = [[0.125, 0.15], [0.375, 0.38], [0.625, 0.62], [0.875, 0.85]];
        // The first three are placed in the fresh wall's (u, v) (no pillar
        // move between them); the fourth closes the cover and is refused.
        const outs = at.map(([u, v], i) => imprintDevelopedCircle(mesh, wall, [u, v], 0.9, { relocateSeam: i === 3 }));
        expect(outs[3].seam).toMatchObject({ status: 'refused', reason: 'no-clear-seam' });
        expect(relocateClosedBandSeam(mesh, wall)).toMatchObject({ status: 'refused', reason: 'no-clear-seam' });
        expect(pillarInsideSomeDecal(mesh, wall)).toBe(true);
        expect(validateMesh(mesh)).toEqual([]);
    });
});