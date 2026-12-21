/**
 * Plan 026 4c-X — `PromoteRegion` of a piece of a circle drawn on a curved
 * wall (a lens, a crescent, a circle cut by the wall's rim): the region's
 * chord prism (`DevelopedDiscPromote.buildIntrinsicLoopChordPrism`), each
 * piece of a circle replaced by chords through its render samples, every
 * other curve by chords within the render deviation, the caps cut into
 * planar triangles.
 *
 * Independent measures: the closed prism (validator, `V − E + F = 2`, no
 * `surface-trim` left); its base, the facets through the samples, has the
 * unrolled area of the lens `lens(r, r, D)` or the crescent `πr² − lens`
 * to 2 % (`D` the distance between the centers in the wall's development).
 */
import { beforeAll, describe, expect, it } from 'vitest';
import { Vector3 } from '../math/linear';
import { HalfEdgeMesh, type Face } from './HalfEdgeMesh';
import { computeEulerPoincareCounts, validateMesh } from './MeshValidator';
import { developedArcImplOrNull, loadDevelopedArcEvaluator } from './DevelopedArcCore';
import { imprintCircleOnWall } from './DevelopedCircleCrossing';
import { imprintDevelopedCircle } from './DevelopedCircleImprint';
import { developSurfaceTrimHost } from './DevelopedArcTrim';
import { developPoint } from '../math/RuledDevelopment';
import { CROSS_FRAMES, CROSS_KINDS, crossWall, lensArea } from './DevelopedCircleCrossing.testutil';
import { railHostOf } from './RailHostView';
import { FRAMES as GEODESIC_FRAMES, tiltedBand } from './GeodesicCircle.testutil';

beforeAll(async () => { await loadDevelopedArcEvaluator(); });

function loopOf(mesh: HalfEdgeMesh, face: Face) {
    return mesh.getFaceHalfEdges(face, 'outer').map((h) => ({ curve: h.curve, start: h.twin!.vertex.position.clone() }));
}

/** Promote `face` of `source`; check the prism; its base's area (the facets on the source's points). */
function promote(source: HalfEdgeMesh, face: Face, d: number): number {
    const region = new HalfEdgeMesh();
    developedArcImplOrNull()!.promoteLoop(region, loopOf(source, face), source, d);
    expect(validateMesh(region, '+1', { expectClosed: true })).toEqual([]);
    const c = computeEulerPoincareCounts(region);
    expect(c.V - c.E + c.F).toBe(2);
    for (const h of region.halfEdges.values()) expect(h.curve.type).toBe('line');
    // The caps are the triangles (the sides are quads), the top the base moved by d.
    let area = 0;
    for (const f of region.faces.values()) {
        const vs = region.getFaceVertices(f, 'outer');
        if (vs.length !== 3) continue;
        const [a, b, e] = vs.map((v) => v.position);
        area += new Vector3().subVectors(b, a).cross(new Vector3().subVectors(e, a)).length() / 2;
    }
    return area / 2;
}

describe('Plan 026 4c-X — PromoteRegion of a piece of a circle on a curved wall', () => {
    for (const kind of CROSS_KINDS) {
        for (const f of CROSS_FRAMES) {
            it(`a lens and a crescent promote to closed chord prisms of their area (${kind}, ${f.name})`, () => {
                const w = crossWall(kind, f);
                const r = 1 * f.k;
                const c1: [number, number] = [0.3, 0.5], c2: [number, number] = [0.34, 0.55];
                imprintDevelopedCircle(w.mesh, w.wall, c1, r);
                const res = imprintCircleOnWall(w.mesh, w.wall, c2, r);
                expect(res.inside).toHaveLength(2);
                const host = railHostOf(w.mesh.faces.get(w.wall.id))!;
                const hd = developSurfaceTrimHost(host);
                if (!hd.ok) throw new Error('no development');
                const a = developPoint(hd.development, ...c1), b = developPoint(hd.development, ...c2);
                const lens = lensArea(r, r, Math.hypot(b.x - a.x, b.y - a.y));
                const d = 0.3 * f.k;
                const areas = res.inside.map((x) => promote(w.mesh, x, d)).sort((p, q) => p - q);
                const expected = [lens, Math.PI * r * r - lens].sort((p, q) => p - q);
                for (let i = 0; i < 2; i++) expect(Math.abs(areas[i] / expected[i] - 1)).toBeLessThan(0.02);
            });

            it(`a whole circle still promotes to its folded chord prism (${kind}, ${f.name})`, () => {
                const w = crossWall(kind, f);
                const r = 1 * f.k;
                const { disc } = imprintDevelopedCircle(w.mesh, w.wall, [0.3, 0.5], r);
                const trim = w.mesh.getFaceHalfEdges(disc, 'outer')[0].curve;
                const region = new HalfEdgeMesh();
                if (trim.type !== 'surface-trim') throw new Error('not a trim');
                developedArcImplOrNull()!.promoteDisc(region, trim as never, railHostOf(w.mesh.faces.get(w.wall.id))!, 0.3 * f.k);
                expect(validateMesh(region, '+1', { expectClosed: true })).toEqual([]);
                const c = computeEulerPoincareCounts(region);
                expect(c.V - c.E + c.F).toBe(2);
            });

            it(`a circle cut by the wall's rim promotes to a closed chord prism (${kind}, ${f.name})`, () => {
                const w = crossWall(kind, f);
                const res = imprintCircleOnWall(w.mesh, w.wall, [0.3, 0.9], 1.5 * f.k);
                expect(res.inside).toHaveLength(1);
                promote(w.mesh, res.inside[0], 0.3 * f.k);
            });
        }
    }
    for (const f of GEODESIC_FRAMES) {
        it(`a lens of two geodesic circles promotes to a closed chord prism (tilted band, ${f.name})`, () => {
            const g = tiltedBand(f);
            const c = g.center as [number, number];
            imprintDevelopedCircle(g.mesh, g.host, c, 1.5 * f.k);
            const res = imprintCircleOnWall(g.mesh, g.host, [c[0] + 0.04, c[1] + 0.05], 1.5 * f.k);
            expect(res.inside).toHaveLength(2);
            for (const x of res.inside) promote(g.mesh, x, 0.3 * f.k);
        });
    }
});

