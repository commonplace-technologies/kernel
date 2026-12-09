/**
 * Plan 026 4c-X — an arc drawn on a curved wall that runs into a face on
 * the wall (across a circle drawn there), ends on a corner of a face, or
 * closes a loop of edges is imprinted like a circle's stretch: it splits
 * every edge it crosses and divides every face it runs across. It was
 * drawn as a straight 3D arc before, with the reason.
 *
 * Independent measures: the counts and the validator (strict); the part
 * of the disc on the arc's circle's side is the unrolled lens of the two
 * circles `lens(r, r, D)` (`D` between their centers in the wall's
 * development) to 2 %, and the faces inside a circle closed from four arcs
 * add up to `πr²` to 2 %.
 */
import { beforeAll, describe, expect, it } from 'vitest';
import { Vector3 } from '../math/linear';
import type { HalfEdgeMesh, Face } from '../half-edge/HalfEdgeMesh';
import { computeEulerPoincareCounts, validateMesh } from '../half-edge/MeshValidator';
import { loadDevelopedArcEvaluator } from '../half-edge/DevelopedArcCore';
import { imprintDevelopedCircle } from '../half-edge/DevelopedCircleImprint';
import { developSurfaceTrimHost } from '../half-edge/DevelopedArcTrim';
import { developedArcTrimPointsAt } from '../half-edge/DevelopedArcHost';
import { developedSubArc } from '../half-edge/DevelopedArcSplit';
import { bindSurfaceTrimHost, type DevelopedArc, type GeodesicCircleTrim, type IntrinsicCircleTrim } from '../half-edge/EdgeCurve';
import { developPoint } from '../math/RuledDevelopment';
import { developedRingInDomain } from '../half-edge/DevelopedArcCrossing';
import { geodesicRingInDomain } from '../half-edge/GeodesicArcCrossing';
import { RAIL_ACCESS } from '../half-edge/DevelopedArcTrim';
import { CROSS_FRAMES, CROSS_KINDS, crossWall, lensArea } from '../half-edge/DevelopedCircleCrossing.testutil';
import { FRAMES as GEODESIC_FRAMES, tiltedBand } from '../half-edge/GeodesicCircle.testutil';
import { tessellateMeshForBsp } from '../bsp/TessellationGateway';
import { railHostOf } from '../half-edge/RailHostView';
import { commitArcOnCurvedWall, planArcOnCurvedWall } from './ArcCurvedHost';

const STRICT = { checkLoopMembership: true, checkFaceLiveness: true } as const;

beforeAll(async () => { await loadDevelopedArcEvaluator(); });

function counts(mesh: HalfEdgeMesh): [number, number, number] {
    const c = computeEulerPoincareCounts(mesh);
    return [c.V, c.E, c.F];
}

function bspArea(mesh: HalfEdgeMesh, faces: ReadonlyArray<Face>): number {
    const ids = new Set(faces.map((f) => f.id));
    let sum = 0;
    for (const p of tessellateMeshForBsp(mesh, 'A')) {
        if (!ids.has(p.sourceFace?.faceId ?? '')) continue;
        const [a, b, c] = p.vertices;
        sum += new Vector3().subVectors(b, a).cross(new Vector3().subVectors(c, a)).length() / 2;
    }
    return sum;
}

/** Draw the piece `[a, a + s]` of `ring` with the Arc tool's plan and commit; the plan and the edges. */
function drawArc(mesh: HalfEdgeMesh, wall: Face, ring: IntrinsicCircleTrim, a: number, s: number) {
    const piece = developedSubArc(ring, a, s);
    // (The wall may be cut into pieces by now: read it through its rails.)
    const [p0, pm, p1] = developedArcTrimPointsAt(piece, railHostOf(mesh.faces.get(wall.id)) ?? wall, [0, 0.5, 1]);
    const plan = planArcOnCurvedWall(mesh, p0, pm, p1);
    if (!plan || !plan.ok) throw new Error(`not drawn on the wall: ${plan ? plan.reason : 'no wall'}`);
    return { plan, edges: commitArcOnCurvedWall(mesh, plan) };
}

/** The faces left of the arc's edges (its circle's inside). */
function leftFaces(edges: ReadonlyArray<{ face: Face | null }>): Face[] {
    return [...new Set(edges.map((e) => e.face).filter((f): f is Face => !!f))];
}

describe('Plan 026 4c-X — an arc on a curved wall cuts what it meets', () => {
    for (const kind of CROSS_KINDS) {
        for (const f of CROSS_FRAMES) {
            const name = `${kind}, ${f.name}`;
            it(`an arc across a circle on the wall cuts the disc; the part on its side is the lens (${name})`, () => {
                const w = crossWall(kind, f);
                const r = 1 * f.k;
                const c1: [number, number] = [0.3, 0.5], c2: [number, number] = [0.3, 0.68];
                imprintDevelopedCircle(w.mesh, w.wall, c1, r);
                const ring: IntrinsicCircleTrim = { type: 'surface-trim', hostFaceId: w.wall.id, uvCurve: { type: 'developed-arc', center: c2, radius: r, startAngle: 0, sweepAngle: 2 * Math.PI } };
                bindSurfaceTrimHost(ring, w.wall);
                const before = counts(w.mesh);
                const { plan, edges } = drawArc(w.mesh, w.wall, ring, -3, 2.8);
                expect(plan.cuts).toBe(true);
                // Two ends, two crossings on the ring (split); three pieces; the disc in two.
                expect(counts(w.mesh).map((x, i) => x - before[i])).toEqual([4, 5, 1]);
                expect(edges).toHaveLength(3);
                expect(validateMesh(w.mesh, undefined, STRICT)).toEqual([]);
                const hd = developSurfaceTrimHost(w.wall);
                if (!hd.ok) throw new Error('no development');
                const A = developPoint(hd.development, ...c1), B = developPoint(hd.development, ...c2);
                const lens = lensArea(r, r, Math.hypot(B.x - A.x, B.y - A.y));
                // The middle piece runs across the disc: its left face is the disc's part inside the arc's circle.
                const inDisc = leftFaces([edges[1]]);
                expect(inDisc).toHaveLength(1);
                expect(Math.abs(bspArea(w.mesh, inDisc) / lens - 1)).toBeLessThan(0.02);
            });

            it(`four arcs closing a circle across a disc bound faces of the circle's area (${name})`, () => {
                const w = crossWall(kind, f);
                const r = 1 * f.k;
                imprintDevelopedCircle(w.mesh, w.wall, [0.3, 0.5], r);
                const ring: IntrinsicCircleTrim = { type: 'surface-trim', hostFaceId: w.wall.id, uvCurve: { type: 'developed-arc', center: [0.3, 0.68], radius: r, startAngle: 0, sweepAngle: 2 * Math.PI } };
                bindSurfaceTrimHost(ring, w.wall);
                const all = [
                    drawArc(w.mesh, w.wall, ring, -3, 2.8).edges,
                    drawArc(w.mesh, w.wall, ring, -0.2, 1).edges,
                    drawArc(w.mesh, w.wall, ring, 0.8, 1.5).edges,
                ];
                const last = drawArc(w.mesh, w.wall, ring, 2.3, 2 * Math.PI - 5.3);
                expect(last.plan.cuts).toBe(true);
                expect(validateMesh(w.mesh, undefined, STRICT)).toEqual([]);
                const live = [...all.flat(), ...last.edges].filter((e) => w.mesh.halfEdges.has(e.id));
                const inside = leftFaces(live);
                expect(Math.abs(bspArea(w.mesh, inside) / (Math.PI * r * r) - 1)).toBeLessThan(0.02);
            });

            it(`an arc from the wall's rim, and one from rim to rim, cut the wall (${name})`, () => {
                const w = crossWall(kind, f);
                // A circle over the top rim: its stretch on the wall runs rim to rim.
                const r = 1.5 * f.k;
                const ring: IntrinsicCircleTrim = { type: 'surface-trim', hostFaceId: w.wall.id, uvCurve: { type: 'developed-arc', center: [0.3, 0.9], radius: r, startAngle: 0, sweepAngle: 2 * Math.PI } };
                bindSurfaceTrimHost(ring, w.wall);
                const hd = developSurfaceTrimHost(w.wall);
                if (!hd.ok) throw new Error('no development');
                // Its stretch on the wall, from rim to rim (ring parameter `t`).
                const iv = developedRingInDomain(hd.development, ring.uvCurve as DevelopedArc, 1e-9 * w.scale);
                if (!iv || iv === 'whole' || iv.length !== 1) throw new Error('expected one stretch');
                const [t0, t1] = iv[0];
                const a0 = 2 * Math.PI * t0, a1 = 2 * Math.PI * t1;
                // From the rim into the wall: a slit (V+2: its end and the rim split; E+2).
                let before = counts(w.mesh);
                const slit = drawArc(w.mesh, w.wall, ring, a0, 0.5);
                expect(slit.plan.cuts).toBe(true);
                expect(counts(w.mesh).map((x, i) => x - before[i])).toEqual([2, 2, 0]);
                expect(validateMesh(w.mesh, undefined, STRICT)).toEqual([]);
                // On to the rim again: the wall is cut in two (V+1, E+2, F+1).
                before = counts(w.mesh);
                const rest = drawArc(w.mesh, w.wall, ring, a0 + 0.5, a1 - a0 - 0.5);
                expect(rest.plan.cuts).toBe(true);
                expect(counts(w.mesh).map((x, i) => x - before[i])).toEqual([1, 2, 1]);
                expect(validateMesh(w.mesh, undefined, STRICT)).toEqual([]);
            });

            it(`an arc from a corner of a face on the wall is drawn on the wall (${name})`, () => {
                const w = crossWall(kind, f);
                const r = 1 * f.k;
                const { discEdge } = imprintDevelopedCircle(w.mesh, w.wall, [0.3, 0.5], r);
                // Out from the disc's corner: through the points of a ring twice its
                // radius about the same center, straight out and a little round.
                const corner = discEdge.vertex.position.clone();
                const ring: IntrinsicCircleTrim = { type: 'surface-trim', hostFaceId: w.wall.id, uvCurve: { type: 'developed-arc', center: [0.3, 0.5], radius: 2 * r, startAngle: 0, sweepAngle: 2 * Math.PI } };
                bindSurfaceTrimHost(ring, w.wall);
                const out = (discEdge.curve as IntrinsicCircleTrim).uvCurve.startAngle / (2 * Math.PI);
                const [through, far] = developedArcTrimPointsAt(ring, w.wall, [out, out + 0.03]);
                const plan = planArcOnCurvedWall(w.mesh, corner, through, far);
                if (!plan || !plan.ok) throw new Error(`not drawn on the wall: ${plan ? plan.reason : 'no wall'}`);
                expect(plan.cuts).toBe(true);
                const before = counts(w.mesh);
                commitArcOnCurvedWall(w.mesh, plan);
                expect(counts(w.mesh).map((x, i) => x - before[i])).toEqual([1, 1, 0]);
                expect(validateMesh(w.mesh, undefined, STRICT)).toEqual([]);
            });
        }
    }
    for (const f of GEODESIC_FRAMES) {
        it(`a geodesic arc across a geodesic circle cuts the disc (tilted band, ${f.name})`, () => {
            const g = tiltedBand(f);
            const c = g.center as [number, number];
            const r = 1.5 * f.k;
            imprintDevelopedCircle(g.mesh, g.host, c, r);
            const ring: IntrinsicCircleTrim = { type: 'surface-trim', hostFaceId: g.host.id, uvCurve: { type: 'geodesic-circle', center: [c[0], c[1] + 0.18], radius: r, startAngle: 0, sweepAngle: 2 * Math.PI } };
            bindSurfaceTrimHost(ring, g.host);
            const before = counts(g.mesh);
            const { plan, edges } = drawArc(g.mesh, g.host, ring, -3, 2.8);
            expect(plan.cuts).toBe(true);
            expect(counts(g.mesh).map((x, i) => x - before[i])).toEqual([4, 5, 1]);
            expect(edges).toHaveLength(3);
            expect(validateMesh(g.mesh, undefined, STRICT)).toEqual([]);
        });

        it(`a geodesic arc from the rim, then on to the rim, cuts the wall (tilted band, ${f.name})`, () => {
            const g = tiltedBand(f);
            const ring: IntrinsicCircleTrim = { type: 'surface-trim', hostFaceId: g.host.id, uvCurve: { type: 'geodesic-circle', center: [0.3, 0.9], radius: 1.5 * f.k, startAngle: 0, sweepAngle: 2 * Math.PI } };
            bindSurfaceTrimHost(ring, g.host);
            const iv = geodesicRingInDomain(ring as GeodesicCircleTrim, g.host, RAIL_ACCESS);
            if (!iv || iv === 'whole' || iv.length !== 1) throw new Error('expected one stretch');
            const a0 = 2 * Math.PI * iv[0][0], a1 = 2 * Math.PI * iv[0][1];
            let before = counts(g.mesh);
            expect(drawArc(g.mesh, g.host, ring, a0, 0.5).plan.cuts).toBe(true);
            expect(counts(g.mesh).map((x, i) => x - before[i])).toEqual([2, 2, 0]);
            expect(validateMesh(g.mesh, undefined, STRICT)).toEqual([]);
            before = counts(g.mesh);
            expect(drawArc(g.mesh, g.host, ring, a0 + 0.5, a1 - a0 - 0.5).plan.cuts).toBe(true);
            expect(counts(g.mesh).map((x, i) => x - before[i])).toEqual([1, 2, 1]);
            expect(validateMesh(g.mesh, undefined, STRICT)).toEqual([]);
        });
    }
});
