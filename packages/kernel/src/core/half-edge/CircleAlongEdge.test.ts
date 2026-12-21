/**
 * ADR-026 4c — a circle drawn on a curved wall exactly along a circle
 * already there (the same circle, or the same circle after other circles
 * split it, or a circle over the wall's rim drawn again). Two different
 * circles meet in at most two points, so a run along an edge is always the
 * same circle: its drawn stretches are reused, and only the stretches not
 * yet on the wall are drawn, ending on the vertices already there. Drawing
 * the whole circle again changes nothing.
 *
 * Independent measures: the mesh counts and the validator (strict) before
 * and after; the faces reported inside the circle add up to the circle's
 * area, against the same circle drawn on a bare copy of the wall.
 */
import { beforeAll, describe, expect, it } from 'vitest';
import { computeEulerPoincareCounts, validateMesh } from './MeshValidator';
import { loadDevelopedArcEvaluator } from './DevelopedArcCore';
import { checkCircleOnWall, imprintCircleOnWall } from './DevelopedCircleCrossing';
import { imprintDevelopedCircle } from './DevelopedCircleImprint';
import { CROSS_FRAMES, CROSS_KINDS, crossWall } from './DevelopedCircleCrossing.testutil';
import type { HalfEdgeMesh } from './HalfEdgeMesh';
import { bindSurfaceTrimHost, type DevelopedArcTrim } from './EdgeCurve';
import { developedSubArc } from './DevelopedArcSplit';
import { developedArcTrimPointsAt } from './DevelopedArcHost';
import { imprint } from './Imprint';
import { tessellateMeshForBsp } from '../bsp/TessellationGateway';
import { Vector3 } from '../math/linear';
import { FRAMES as GEODESIC_FRAMES, tiltedBand } from './GeodesicCircle.testutil';

const STRICT = { checkLoopMembership: true, checkFaceLiveness: true } as const;

function bspAreaOf(polys: ReturnType<typeof tessellateMeshForBsp>, ids: ReadonlySet<string>): number {
    let sum = 0;
    for (const p of polys) {
        if (!ids.has(p.sourceFace?.faceId ?? '')) continue;
        const [a, b, c] = p.vertices;
        sum += new Vector3().subVectors(b, a).cross(new Vector3().subVectors(c, a)).length() / 2;
    }
    return sum;
}

function counts(mesh: HalfEdgeMesh): number[] {
    const c = computeEulerPoincareCounts(mesh);
    return [c.V, c.E, c.F, mesh.faces.size];
}

beforeAll(async () => { await loadDevelopedArcEvaluator(); });

describe('ADR-026 4c — a circle drawn along a circle already on the wall', () => {
    for (const kind of CROSS_KINDS) {
        for (const f of CROSS_FRAMES) {
            const name = `${kind}, ${f.name}`;
            it(`the same circle drawn again changes nothing (${name})`, () => {
                const w = crossWall(kind, f);
                const { disc } = imprintDevelopedCircle(w.mesh, w.wall, [0.3, 0.5], 1 * f.k);
                const before = counts(w.mesh);
                expect(checkCircleOnWall(w.mesh, w.wall, [0.3, 0.5], 1 * f.k)).toBeNull();
                const res = imprintCircleOnWall(w.mesh, w.wall, [0.3, 0.5], 1 * f.k);
                expect(counts(w.mesh)).toEqual(before);
                expect(res.inside).toEqual([disc]);
                expect(validateMesh(w.mesh, undefined, STRICT)).toEqual([]);
            });

            it(`the same circle after another split it draws nothing new (${name})`, () => {
                const w = crossWall(kind, f);
                imprintDevelopedCircle(w.mesh, w.wall, [0.3, 0.5], 1 * f.k);
                imprintCircleOnWall(w.mesh, w.wall, [0.34, 0.5], 1 * f.k);
                const before = counts(w.mesh);
                expect(checkCircleOnWall(w.mesh, w.wall, [0.3, 0.5], 1 * f.k)).toBeNull();
                const res = imprintCircleOnWall(w.mesh, w.wall, [0.3, 0.5], 1 * f.k);
                expect(counts(w.mesh)).toEqual(before);
                // The lens and the crescent; every edge reported is on the first circle.
                expect(res.inside.length).toBe(2);
                for (const e of res.edges) expect((e.curve as DevelopedArcTrim).uvCurve.center[1]).toBeCloseTo(0.5, 12);
                expect(validateMesh(w.mesh, undefined, STRICT)).toEqual([]);
            });

            it(`a circle over the rim drawn again changes nothing (${name})`, () => {
                const w = crossWall(kind, f);
                const first = imprintCircleOnWall(w.mesh, w.wall, [0.3, 0.9], 1.5 * f.k);
                const before = counts(w.mesh);
                expect(checkCircleOnWall(w.mesh, w.wall, [0.3, 0.9], 1.5 * f.k)).toBeNull();
                const res = imprintCircleOnWall(w.mesh, w.wall, [0.3, 0.9], 1.5 * f.k);
                expect(counts(w.mesh)).toEqual(before);
                expect(new Set(res.inside)).toEqual(new Set(first.inside));
                expect(validateMesh(w.mesh, undefined, STRICT)).toEqual([]);
            });

            it(`a circle over the rim half of which is drawn from the rim is finished from that arc's end (${name})`, () => {
                // The stretch on the wall, read off the same circle drawn on a
                // second copy of the wall; its first half drawn here as an arc
                // from the rim (a slit), then the whole circle.
                const r = 1.5 * f.k, c: [number, number] = [0.3, 0.9];
                const ref = crossWall(kind, f);
                const span = (imprintCircleOnWall(ref.mesh, ref.wall, c, r).edges[0].curve as DevelopedArcTrim).uvCurve;
                const w = crossWall(kind, f);
                const ring: DevelopedArcTrim = { type: 'surface-trim', hostFaceId: w.wall.id, uvCurve: { ...span } };
                bindSurfaceTrimHost(ring, w.wall);
                const piece = developedSubArc(ring, span.startAngle, span.sweepAngle / 2);
                const [p0, p1] = developedArcTrimPointsAt(piece, w.wall, [0, 1]);
                imprint(w.mesh, [{ curve: piece, start: p0, end: p1 }], [w.wall]);
                const [V0, E0] = counts(w.mesh);
                expect(checkCircleOnWall(w.mesh, w.wall, c, r)).toBeNull();
                const res = imprintCircleOnWall(w.mesh, w.wall, c, r);
                // One new edge, from the arc's end to the rim (one new vertex there).
                expect(counts(w.mesh).slice(0, 2)).toEqual([V0 + 1, E0 + 2]);
                expect(res.inside.length).toBe(1);
                expect(res.edges.length).toBe(2);
                const area = bspAreaOf(tessellateMeshForBsp(w.mesh, 'A'), new Set(res.inside.map((x) => x.id)));
                const ref2 = crossWall(kind, f);
                const whole = imprintCircleOnWall(ref2.mesh, ref2.wall, c, r);
                const expected = bspAreaOf(tessellateMeshForBsp(ref2.mesh, 'A'), new Set(whole.inside.map((x) => x.id)));
                // (The two are sampled at different vertices: their chords differ.)
                expect(Math.abs(area / expected - 1)).toBeLessThan(2e-3);
                expect(validateMesh(w.mesh, undefined, STRICT)).toEqual([]);
            });
        }
    }
    for (const f of GEODESIC_FRAMES) {
        it(`a geodesic circle drawn again, whole or after another split it, changes nothing (tilted band, ${f.name})`, () => {
            const g = tiltedBand(f);
            const c = g.center as [number, number];
            const { disc } = imprintDevelopedCircle(g.mesh, g.host, c, 1.5 * f.k);
            let before = counts(g.mesh);
            expect(imprintCircleOnWall(g.mesh, g.host, c, 1.5 * f.k).inside).toEqual([disc]);
            expect(counts(g.mesh)).toEqual(before);
            imprintCircleOnWall(g.mesh, g.host, [c[0] + 0.04, c[1] + 0.05], 1.5 * f.k);
            before = counts(g.mesh);
            expect(checkCircleOnWall(g.mesh, g.host, c, 1.5 * f.k)).toBeNull();
            expect(imprintCircleOnWall(g.mesh, g.host, c, 1.5 * f.k).inside.length).toBe(2);
            expect(counts(g.mesh)).toEqual(before);
            expect(validateMesh(g.mesh, undefined, STRICT)).toEqual([]);
        });
    }
});
