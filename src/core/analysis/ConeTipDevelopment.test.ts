/**
 * A cone tip — a `trimmed-rail` face whose one rail is a point — develops
 * about its apex (`ConeTipDevelopment`): the exact Revolve's tips, and the
 * cone pieces of a Developable Brush chain (ADR-031 §6). Before it they
 * had no flat pattern (`'failed'`): their rail view would be a band
 * between a curve and a point, which is not built.
 */
import { beforeAll, describe, expect, it } from 'vitest';
import { Vector3 } from '../math/linear';
import { HalfEdgeMesh } from '../half-edge/HalfEdgeMesh';
import { revolveOpenProfile } from '../half-edge/Revolve';
import { exactRevolutionWalls, revolveStations } from '../half-edge/RevolveExact';
import { loadDevelopedArcEvaluator } from '../half-edge/DevelopedArcCore';
import { railIsPoint } from '../math/RailPairSurface';
import { flatPieceOfFace } from './FlatPattern';

beforeAll(async () => { await loadDevelopedArcEvaluator(); });

describe('ConeTipDevelopment', () => {
    it('lays a right circular cone tip out as its sector, exactly', () => {
        // The profile (r, z): apex (0, 2) to rim (1, 0); a half turn.
        const mesh = new HalfEdgeMesh();
        const verts = [new Vector3(0, 0, 2), new Vector3(1, 0, 0)].map((p) => mesh.addVertex(p));
        const axis = { origin: new Vector3(0, 0, 0), direction: new Vector3(0, 0, 1) };
        const sweep = Math.PI;
        const stations = revolveStations(sweep);
        const { sideFaces } = revolveOpenProfile(mesh, verts, axis, stations, sweep);
        exactRevolutionWalls(mesh, sideFaces, axis, sweep / stations);
        const tips = [...mesh.faces.values()].filter((f) => f.surface.kind === 'trimmed-rail'
            && (railIsPoint(f.surface.rails.railA) || railIsPoint(f.surface.rails.railB)));
        expect(tips.length).toBe(stations);

        const slant = Math.sqrt(5);
        const rimArc = sweep / stations; // radius 1
        for (const tip of tips) {
            const piece = flatPieceOfFace(mesh, tip);
            if (typeof piece === 'string') throw new Error(`no flat pattern: ${piece}`);
            expect(piece.kind).toBe('unrolled');
            expect(piece.exact).toBe(true);
            expect(piece.railALength).toBeCloseTo(rimArc, 10);
            // The apex at the origin; both rim corners a slant height away,
            // the angle between them the rim's arc over the slant.
            const pts = [...piece.anchors.values()];
            expect(pts).toHaveLength(3);
            const apex = pts.find((p) => p.length() < 1e-12)!;
            expect(apex).toBeDefined();
            const rim = pts.filter((p) => p !== apex);
            for (const p of rim) expect(p.length()).toBeCloseTo(slant, 12);
            const angle = Math.acos(rim[0].dot(rim[1]) / (slant * slant));
            expect(angle).toBeCloseTo(rimArc / slant, 9);
        }
    });
});
