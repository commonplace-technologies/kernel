// Regression for docs/limitations/retired/what-lies-on-a-curved-wall-is-not-copied-without-the-wall-found-2026-1.md
import { describe, it, expect, beforeAll } from 'vitest';
import { Matrix4 } from '../../math/linear';
import { validateMesh } from '../MeshValidator';
import type { SurfaceTrim } from '../EdgeCurve';
import { loadDevelopedArcEvaluator } from '../DevelopedArcCore';
import { surfaceAt } from '../../bsp/TessellationGateway.hostPatch.testutil';
import { imprintDevelopedCircle } from '../DevelopedCircleImprint';
import { RAISED_CIRCLE_NOT_COPIED, planHostedCopy, planHostedMove, placeHostedOnWall } from '../HostedWallCopy';
import { buildMonogonSolid } from '../DevelopedArcTrim.testutil';
import { retagEdgeAsSurfaceTrim } from '../MeshSurfaceTrimEdges';
import { computeFaceSurfaceArea } from '../FaceArea';
import { sampleHalfEdgeUniform } from '../EdgeTessellation';
import type { Face } from '../HalfEdgeMesh';
import { FRAMES as GFRAMES, tiltedBand } from '../GeodesicCircle.testutil';

// ---------------------------------------------------------------------------
// A decal copied without its wall is not copied (found 2026-10-02)
// ---------------------------------------------------------------------------
// Narrowed 2026-11-29: an Offset bump's cap (and the bump) copied
// alone is exact too; only a lifted circle on a wall that does not unroll
// (no rail-pair offset surface, decision) is still left out.
// Narrowed 2026-11-28: copied alone, a decal's disc or a window's
// pane is the piece of the wall it covers (a `trimmed-rail` face, the wall's
// surface by value, its trims hosted on it) and a lone open trim a
// `trim-rim`; only a trim lifted off its wall (an Offset bump's cap) is
// still left out. The older history:
// "What lies on a curved wall is not copied without the wall". A
// `surface-trim` edge is a `(u, v)` curve on a host face. Copied with its
// host it names the copied host; copied alone, a developed circle has no
// chord to fall back to and is left out (its vertex alone is copied), and
// an open trim becomes its chord. All passing: this pins the bounded
// behavior, and no result is corrupt.
// Narrowed 2026-10-15 (ruling): `duplicateEntities` itself is unchanged
// (the halves below still pass), but a gizmo copy or Move whose destination
// stays on the wall places a new decal or window there (`HostedWallCopy.ts`);
// only a copy that leaves the wall keeps the duplicate's result.
describe('regression: a decal copied without its wall is not copied; a window pane becomes its flat quad (found 2026-10-02; narrowed 2026-10-15)', () => {
    beforeAll(async () => { await loadDevelopedArcEvaluator(); });

    it('NARROWED 2026-10-15: a copy whose center stays on the wall is a decal on the wall; one that leaves it is the vertex alone', () => {
        const { mesh, wall } = buildMonogonSolid({ radius: 5, height: 8 });
        const { disc } = imprintDevelopedCircle(mesh, wall, [0.4, 0.3], 1);
        const rim = disc.outerLoop!;
        const sources = new Set([rim.vertex.id]);
        const up = new Matrix4().makeTranslation(0, 0, 3);
        const map = mesh.duplicateEntitiesMapped(sources);
        const plan = planHostedCopy(mesh, sources, map)!;
        expect(plan.items.map((i) => i.kind)).toEqual(['decal']);
        mesh.vertices.get(map.vertices.get(rim.vertex.id)!)!.position.applyMatrix4(up);
        const out = placeHostedOnWall(mesh, plan, up);
        expect([out.placed, out.notes]).toEqual([1, []]);
        const discs = [...mesh.faces.values()].filter((f) => f.surface.kind === 'host-patch');
        expect(discs).toHaveLength(2);
        const copy = mesh.faces.get(out.ids.get(disc.id)!)!;
        const trim = copy.outerLoop!.curve as SurfaceTrim;
        expect(trim.uvCurve.type === 'developed-arc' && trim.uvCurve.radius).toBe(1);
        expect(copy.outerLoop!.vertex.position.z - rim.vertex.position.z).toBeCloseTo(3, 9);
        expect(validateMesh(mesh, '+1', { expectClosed: true, checkLoopMembership: true, checkFaceLiveness: true })).toEqual([]);

        // A copy pulled off the wall is not placed: the duplicate stays,
        // the piece of the wall the decal covers (narrowed 2026-11-28).
        const off = new Matrix4().makeTranslation(-20, 0, 0);
        const map2 = mesh.duplicateEntitiesMapped(sources);
        const plan2 = planHostedCopy(mesh, sources, map2)!;
        const out2 = placeHostedOnWall(mesh, plan2, off);
        expect(out2.placed).toBe(0);
        expect(out2.notes.map((n) => n.reason)).toEqual(['That place is off the wall the circle is drawn on.']);
        expect(mesh.vertices.has(map2.vertices.get(rim.vertex.id)!)).toBe(true);
        expect(mesh.faces.get(map2.faces.get(disc.id)!)!.surface.kind).toBe('trimmed-rail');
    });

    it('NARROWED 2026-10-15: a Move whose center stays on the wall slides the decal along it', () => {
        const { mesh, wall } = buildMonogonSolid({ radius: 5, height: 8 });
        const { disc } = imprintDevelopedCircle(mesh, wall, [0.4, 0.3], 1);
        const counts = [mesh.vertices.size, mesh.halfEdges.size, mesh.faces.size];
        const plan = planHostedMove(mesh, new Set([disc.outerLoop!.vertex.id]))!;
        const out = placeHostedOnWall(mesh, plan, new Matrix4().makeTranslation(0, 0, 3));
        expect([out.placed, out.notes]).toEqual([1, []]);
        expect(mesh.faces.has(disc.id)).toBe(false);
        expect([mesh.vertices.size, mesh.halfEdges.size, mesh.faces.size]).toEqual(counts);
        expect(validateMesh(mesh, '+1', { expectClosed: true })).toEqual([]);
    });

    it('CLOSED 2026-11-28: a decal copied alone is the piece of the wall it covers, its rim on it; with the wall: a decal on the copied wall', () => {
        const { mesh, wall } = buildMonogonSolid({ radius: 5, height: 8 });
        const { disc } = imprintDevelopedCircle(mesh, wall, [0.4, 0.5], 1.2);
        const rim = disc.outerLoop!;
        const [e, f] = [mesh.halfEdges.size, mesh.faces.size];
        const alone = mesh.duplicateEntitiesMapped(new Set([rim.vertex.id]));
        expect([alone.vertices.size, alone.halfEdges.size, alone.faces.size]).toEqual([1, 2, 1]);
        expect([mesh.halfEdges.size, mesh.faces.size]).toEqual([e + 2, f + 1]);
        const piece = mesh.faces.get(alone.faces.get(disc.id)!)!;
        expect(piece.surface.kind).toBe('trimmed-rail');
        expect((piece.outerLoop!.curve as SurfaceTrim).hostFaceId).toBe(piece.id);
        expect(computeFaceSurfaceArea(mesh, piece)).toBeCloseTo(Math.PI * 1.2 * 1.2, 9);
        expect(validateMesh(mesh, undefined, { checkLoopMembership: true })).toEqual([]);

        const whole = mesh.duplicateEntitiesMapped(new Set([...mesh.vertices.keys()].filter((id) => !new Set(alone.vertices.values()).has(id))));
        const copy = mesh.halfEdges.get(whole.halfEdges.get(rim.id)!)!;
        expect(copy.curve.type).toBe('surface-trim');
        expect((copy.curve as SurfaceTrim).hostFaceId).toBe(whole.faces.get(wall.id));
        expect(mesh.faces.get(whole.faces.get(disc.id)!)!.surface).toEqual({ ...disc.surface, hostFaceId: whole.faces.get(wall.id) });
    });

    it('CLOSED 2026-11-28: an open trim copied without its wall is a curve on the wall by value, not its chord', () => {
        const { mesh, wall } = buildMonogonSolid({ radius: 5, height: 8 });
        const a = mesh.addVertex(surfaceAt(wall, 0.3, 0.5));
        const b = mesh.addVertex(surfaceAt(wall, 0.45, 0.5));
        const he = mesh.makeFaceEdge(a, b, true);
        expect(retagEdgeAsSurfaceTrim(mesh, he, wall)).toBe(true);
        const map = mesh.duplicateEntitiesMapped(new Set([a.id, b.id]));
        const copy = mesh.halfEdges.get(map.halfEdges.get(he.id)!)!;
        expect(copy.curve.type).toBe('trim-rim');
        const [p, q] = [sampleHalfEdgeUniform(he, 5), sampleHalfEdgeUniform(copy, 5)];
        for (let i = 0; i < p.length; i++) expect(q[i].distanceTo(p[i])).toBeLessThan(1e-9);
        expect(he.curve.type).toBe('surface-trim');
    });

    it('CLOSED 2026-11-29: an Offset bump\'s cap copied alone is the piece of the offset surface it covers; the bump alone, cap and side wall', () => {
        const { mesh, wall } = buildMonogonSolid({ radius: 5, height: 8 });
        const { disc } = imprintDevelopedCircle(mesh, wall, [0.4, 0.5], 1.2);
        const out: { topFace?: Face } = {};
        mesh.extrudeFace(disc, 0.8, out);
        const cap = out.topFace!;
        const capMap = mesh.duplicateEntitiesMapped(new Set([cap.outerLoop!.vertex.id]));
        const capCopy = mesh.faces.get(capMap.faces.get(cap.id)!)!;
        expect(capCopy.surface.kind).toBe('trimmed-rail');
        // Two rim pieces by value (a closed rim by value is two edges, rule 38).
        expect(mesh.getFaceHalfEdges(capCopy).map((h) => h.curve.type)).toEqual(['trim-rim', 'trim-rim']);
        // πr²(1 + d/R): the cap unrolled on the coaxial cylinder R + d.
        expect(computeFaceSurfaceArea(mesh, capCopy)).toBeCloseTo(Math.PI * 1.2 * 1.2 * (1 + 0.8 / 5), 6);
        const bumpMap = mesh.duplicateEntitiesMapped(new Set([disc.outerLoop!.vertex.id, cap.outerLoop!.vertex.id]));
        expect(bumpMap.faces.size).toBe(2);
        expect(validateMesh(mesh, undefined, { checkLoopMembership: true })).toEqual([]);
    });

    it('RETIRED 2026-11-29 (decisions): a raised circle on a wall that does not unroll is a stated refusal: its point alone, and the footer says why', () => {
        const w = tiltedBand(GFRAMES[0]);
        const res = imprintDevelopedCircle(w.mesh, w.host, w.center, 1.5);
        expect(res.trim.uvCurve.type).toBe('geodesic-circle');
        const out: { topFace?: Face } = {};
        w.mesh.extrudeFace(res.disc, 1, out);
        const cap = out.topFace!;
        const map = w.mesh.duplicateEntitiesMapped(new Set([cap.outerLoop!.vertex.id]));
        // Bounded: the vertex alone, nothing corrupt, and the copy says why.
        expect([map.vertices.size, map.faces.size]).toEqual([1, 0]);
        const plan = planHostedCopy(w.mesh, new Set([cap.outerLoop!.vertex.id]), map)!;
        const said = placeHostedOnWall(w.mesh, plan, new Matrix4().makeTranslation(-20, 0, 0));
        expect(said.notes).toEqual([{ kind: 'decal', reason: RAISED_CIRCLE_NOT_COPIED }]);
        expect(validateMesh(w.mesh, '+1', { expectClosed: false, checkLoopMembership: true })).toEqual([]);
    });
});
