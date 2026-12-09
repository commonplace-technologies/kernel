/**
 * Exact pieces carry their edges' runs, and their outlines are the face's
 * to the chord budget (found 2026-11-28):
 *
 * - a tangent developable is traced through its development edge by
 *   edge (`FlatTangentDevelopable`), not drawn from 16 rail samples;
 * - a cone tip whose rim is split into several edges (a Developable Brush
 *   chain's end piece, a neighbor's corner on its rim) develops about
 *   its apex like a whole one;
 * - a thin cone tip whose rim is one chord at the pattern's budget is not
 *   taken for a flat sheet (`curvedBoundaryLiesFlat`).
 */
import { beforeAll, describe, expect, it } from 'vitest';
import { Vector2, Vector3 } from '../math/linear';
import { HalfEdgeMesh, type Face, type HalfEdge } from '../half-edge/HalfEdgeMesh';
import type { BezierCurve } from '../half-edge/EdgeCurve';
import { makeTangentDevelopableFace } from '../half-edge/CurvedSurfaceBuilders';
import { sampleHalfEdgeUniform } from '../half-edge/EdgeTessellation';
import { splitEdge } from '../half-edge/MeshSplitEdge';
import { revolveOpenProfile } from '../half-edge/Revolve';
import { exactRevolutionWalls, revolveStations } from '../half-edge/RevolveExact';
import { loadDevelopedArcEvaluator } from '../half-edge/DevelopedArcCore';
import { railIsPoint } from '../math/RailPairSurface';
import { flatPieceOfFace, patternDeviation } from './FlatPattern';
import { faceSurfaceToMathSurface, type TangentDevelopableFaceSurface } from '../half-edge/FaceSurface';
import { tangentDevelopmentMap } from '../math/TangentDevelopableUnfold';
import { developTangentDevelopableFace } from './FlatTangentDevelopable';

beforeAll(async () => { await loadDevelopedArcEvaluator(); });

const RAIL: BezierCurve = {
    type: 'bezier-cubic',
    controls: [new Vector3(0, 0, 0), new Vector3(1, 1, 0), new Vector3(2, 1, 0.5), new Vector3(3, 0, 1)],
};

const chordSum = (pts: readonly (Vector3 | Vector2)[], step = 1) => { let n = 0; for (let i = step; i < pts.length; i += step) n += (pts[i] as Vector3).distanceTo(pts[i - step] as Vector3); return n; };
/** A curve's length from its uniform samples: chord sums at two spacings, extrapolated. */
const curveLength = (pts: readonly (Vector3 | Vector2)[]) => (4 * chordSum(pts) - chordSum(pts, 2)) / 3;
const pageLength = (pts: readonly Vector2[]) => pts.reduce((n, p, i) => (i === 0 ? 0 : n + p.distanceTo(pts[i - 1])), 0);
const signedArea = (loop: readonly Vector2[]) => loop.reduce((a, p, i) => { const q = loop[(i + 1) % loop.length]; return a + p.x * q.y - q.x * p.y; }, 0) / 2;

function coneTips(sweep: number): { mesh: HalfEdgeMesh; tips: Face[] } {
    // The profile (r, z): apex (0, 2) to rim (1, 0).
    const mesh = new HalfEdgeMesh();
    const verts = [new Vector3(0, 0, 2), new Vector3(1, 0, 0)].map((p) => mesh.addVertex(p));
    const axis = { origin: new Vector3(0, 0, 0), direction: new Vector3(0, 0, 1) };
    const stations = revolveStations(sweep);
    const { sideFaces } = revolveOpenProfile(mesh, verts, axis, stations, sweep);
    exactRevolutionWalls(mesh, sideFaces, axis, sweep / stations);
    const tips = [...mesh.faces.values()].filter((f) => f.surface.kind === 'trimmed-rail'
        && (railIsPoint(f.surface.rails.railA) || railIsPoint(f.surface.rails.railB)));
    return { mesh, tips };
}

describe('exact pieces: edge runs and outlines', { timeout: 30_000 }, () => {
    for (const sRange of [[0, 0.5], [0.1, 0.6], [-0.6, -0.1]] as const) {
        it(`traces a tangent developable through its development (s in [${sRange}])`, () => {
            const mesh = new HalfEdgeMesh();
            const face = makeTangentDevelopableFace(mesh, RAIL, sRange)!;
            expect(face).toBeTruthy();
            const piece = flatPieceOfFace(mesh, face);
            if (typeof piece === 'string') throw new Error(piece);
            expect(piece.exact).toBe(true);
            const hes = mesh.getFaceHalfEdges(face, 'outer');
            expect([...(piece.edgePaths?.keys() ?? [])].sort()).toEqual(hes.map((h) => h.id).sort());
            // Front up, as a planar piece.
            expect(signedArea(piece.loops[0])).toBeGreaterThan(0);
            // The development is an isometry: each edge, sampled densely and
            // put on the page through it, is as long there as in space (to
            // 1e-9, where the 16-sample outline was off by 2.3e-3).
            const map = tangentDevelopmentMap(faceSurfaceToMathSurface(face.surface as TangentDevelopableFaceSurface));
            for (const h of hes) {
                const pts = sampleHalfEdgeUniform(h, 2049, mesh);
                const page = pts.map((p) => { const r = map.paramOf(p)!; expect(r.dist).toBeLessThan(1e-12); return map.at(r.t, r.s); });
                const space = curveLength(pts);
                expect(Math.abs(curveLength(page) - space)).toBeLessThan(1e-9 * Math.max(1, space));
            }
            // The piece's runs are those page points, at the chord budget.
            const traced = developTangentDevelopableFace(mesh, face, patternDeviation(mesh))!;
            for (const h of hes) expect(traced.edgePaths.get(h.id)!.length).toBe(piece.edgePaths!.get(h.id)!.length);
            // Its corners: where the runs meet.
            for (const h of hes) {
                const run = piece.edgePaths!.get(h.id)!;
                expect(piece.anchors.get(h.vertex.id)!.distanceTo(run[run.length - 1])).toBeLessThan(1e-12);
            }
        });
    }

    it('develops a cone tip whose rim is split, with a run for each edge', () => {
        const { mesh, tips } = coneTips(Math.PI);
        const tip = tips[0];
        const rim = mesh.getFaceHalfEdges(tip, 'outer').find((h) => h.curve.type !== 'line')!;
        const before = flatPieceOfFace(mesh, tip);
        if (typeof before === 'string') throw new Error(before);
        // Split the rim at a point a third of the way along it.
        const at = sampleHalfEdgeUniform(rim, 4, mesh)[1];
        const mid = splitEdge(mesh, rim, at);
        const hes: HalfEdge[] = mesh.getFaceHalfEdges(tip, 'outer');
        expect(hes).toHaveLength(4);
        const piece = flatPieceOfFace(mesh, tip);
        if (typeof piece === 'string') throw new Error(`no flat pattern: ${piece}`);
        expect(piece.exact).toBe(true);
        expect(piece.edgePaths?.size).toBe(4);
        const slant = Math.sqrt(5);
        const apex = [...piece.anchors.values()].find((p) => p.length() < 1e-12)!;
        expect(apex).toBeDefined();
        // The split point lies on the developed rim, a slant height out.
        expect(piece.anchors.get(mid.id)!.length()).toBeCloseTo(slant, 10);
        // The rim's two runs together are the rim before the split.
        const rims = hes.filter((h) => h.curve.type !== 'line').map((h) => pageLength(piece.edgePaths!.get(h.id)!));
        const whole = before.loops[0].length;
        expect(whole).toBeGreaterThan(2);
        expect(rims.reduce((a, b) => a + b, 0)).toBeCloseTo(before.railALength ?? 0, 4);
        expect(signedArea(piece.loops[0])).toBeGreaterThan(0);
    });

    it('does not take a thin cone tip for a flat sheet', () => {
        // A sliver of a cone: its rim's sagitta is under the pattern's
        // chord budget, so the rim is one chord, yet the face is curved.
        const { mesh, tips } = coneTips(0.04);
        expect(tips.length).toBeGreaterThan(0);
        for (const tip of tips) {
            const piece = flatPieceOfFace(mesh, tip);
            if (typeof piece === 'string') throw new Error(piece);
            expect(piece.kind).toBe('unrolled');
            expect(piece.exact).toBe(true);
        }
    });
});
