/**
 * ADR-026 4c-X — a piece of a split circle on a curved wall (a lens or a
 * crescent of two crossing circles) drilled straight through the wall
 * (`CirclePieceDrill.ts`).
 *
 * Independent measures: on a right cylinder the faces the other circle
 * leaves on the wall are the unrolled closed forms (a crescent is the disc
 * less the lens), read off the BSP soup; the mouth's corners are the
 * circles' crossings; the solid gains one tunnel and nothing else changes
 * topologically; the soups close.
 */
import { beforeAll, describe, expect, it } from 'vitest';
import { Vector3 } from '../math/linear';
import { HalfEdgeMesh, type Face } from './HalfEdgeMesh';
import { computeEulerPoincareCounts, validateMesh } from './MeshValidator';
import { DevelopedTrimRejection, loadDevelopedArcEvaluator } from './DevelopedArcCore';
import { imprintCircleOnWall } from './DevelopedCircleCrossing';
import { imprintDevelopedCircle } from './DevelopedCircleImprint';
import { developSurfaceTrimHost } from './DevelopedArcTrim';
import { developPoint } from '../math/RuledDevelopment';
import { CROSS_FRAMES, CROSS_KINDS, crossWall, lensArea } from './DevelopedCircleCrossing.testutil';
import { railHostOf } from './RailHostView';
import { tessellateMeshForBsp } from '../bsp/TessellationGateway';
import { openSoupEdges } from '../bsp/TrimmedRailRefit.testutil';
import { planOffset } from './OffsetPlan';
import { FRAMES as GEODESIC_FRAMES, tiltedBand } from './GeodesicCircle.testutil';
import { drillDiscOnTrimmedRail } from '../bsp/TrimmedRailDrill';
import { loadHostPatchImpl } from './HostPatchCore';
import { loadRailSweep } from '../scene/railSweepLoader';
import { isIntrinsicCircleTrim } from './EdgeCurve';
import { meshVerbContext } from '../commands/MeshHistory';
import { pushFaceParams, pushFaceVerb } from '../verbs/offsetVerb';
import { activeMesh } from '../verbs/VerbCore';
import { loadKernel } from '../kernelLoad';

const STRICT = { checkLoopMembership: true, checkFaceLiveness: true } as const;
const C1: [number, number] = [0.3, 0.5];
const C2: [number, number] = [0.34, 0.5];

beforeAll(async () => {
    await loadDevelopedArcEvaluator();
    await loadHostPatchImpl();
    await loadRailSweep();
}, 30_000);

/** The Offset tool's drill on a rail wall: the BSP Boolean, re-fitted. */
function drill(mesh: HalfEdgeMesh, face: Face) {
    return drillDiscOnTrimmedRail(mesh, face);
}

function areaOf(mesh: HalfEdgeMesh, ids: ReadonlySet<string>): number {
    let sum = 0;
    for (const p of tessellateMeshForBsp(mesh, 'A')) {
        if (!ids.has(p.sourceFace?.faceId ?? '')) continue;
        const [a, b, c] = p.vertices;
        sum += new Vector3().subVectors(b, a).cross(new Vector3().subVectors(c, a)).length() / 2;
    }
    return sum;
}

function expectClosed(mesh: HalfEdgeMesh): void {
    expect(validateMesh(mesh, '+1', { expectClosed: true, ...STRICT })).toEqual([]);
    // (The composer soup, as every drill on a rail wall is checked: `TrimmedRailHostedOffset.test.ts`.)
    expect(openSoupEdges(mesh)).toBe(0);
    const m = new HalfEdgeMesh();
    m.fromJSON(JSON.parse(JSON.stringify(mesh.toJSON())));
    expect(validateMesh(m, '+1', { expectClosed: true, ...STRICT })).toEqual([]);
}

/** The faces the circles bound on the wall: a patch on it, or a piece of it between a circle and the tunnel's mouth. */
function circleFaces(mesh: HalfEdgeMesh): Face[] {
    return [...mesh.faces.values()].filter((f) => f.innerLoops.length === 0
        && mesh.getFaceHalfEdges(f, 'outer').some((h) => isIntrinsicCircleTrim(h.curve)));
}

describe('ADR-026 4c-X — a piece of a split circle drilled through a wall that unrolls', () => {
    for (const kind of CROSS_KINDS) {
        for (const f of CROSS_FRAMES) {
            for (const which of [0, 1]) {
                it(`drills the piece and draws the rest of the circles round the hole (${kind}, ${f.name}, piece ${which})`, () => {
                    const w = crossWall(kind, f);
                    const r = 1 * f.k;
                    imprintDevelopedCircle(w.mesh, w.wall, C1, r);
                    const res = imprintCircleOnWall(w.mesh, w.wall, C2, r);
                    const piece: Face = res.inside[which];
                    // The piece's corners: where its outline turns from one circle to the other.
                    const loop = w.mesh.getFaceHalfEdges(piece, 'outer');
                    const circleOf = (h: (typeof loop)[number]) => JSON.stringify((h.curve as { uvCurve: { center: number[]; radius: number } }).uvCurve.center);
                    const corners = loop.filter((h, k) => circleOf(h) !== circleOf(loop[(k + 1) % loop.length])).map((h) => h.vertex.position.clone());
                    expect(corners).toHaveLength(2);
                    const area0 = areaOf(w.mesh, new Set([piece.id]));
                    const others = circleFaces(w.mesh).filter((x) => x !== piece);
                    const otherArea = areaOf(w.mesh, new Set(others.map((x) => x.id)));
                    const plan = planOffset(w.mesh, piece, -20 * f.k);
                    expect(plan.kind).toBe('disc-through-cut');
                    const before = computeEulerPoincareCounts(w.mesh);
                    expect(drill(w.mesh, piece).carved).toBe(true);
                    const after = computeEulerPoincareCounts(w.mesh);
                    expect(after.C).toBe(before.C);
                    expect(after.G).toBe(before.G + 1);
                    expectClosed(w.mesh);
                    // The pieces beside it are back, with their area.
                    const left = circleFaces(w.mesh);
                    expect(left).toHaveLength(others.length);
                    const got = areaOf(w.mesh, new Set(left.map((x) => x.id)));
                    expect(Math.abs(got - otherArea) / otherArea).toBeLessThan(1e-3);
                    // Every corner of the piece is a vertex of the drilled solid.
                    for (const c of corners) {
                        const near = Math.min(...[...w.mesh.vertices.values()].map((v) => v.position.distanceTo(c)));
                        expect(near).toBeLessThan(1e-6 * w.scale);
                    }
                    if (kind === 'cylinder') {
                        const host = railHostOf(left[0].surface.kind === 'host-patch' ? w.mesh.faces.get(left[0].surface.hostFaceId) : left[0])!;
                        const hd = developSurfaceTrimHost(host);
                        if (!hd.ok) throw new Error('no development');
                        const a = developPoint(hd.development, ...C1), b = developPoint(hd.development, ...C2);
                        const lens = lensArea(r, r, Math.hypot(b.x - a.x, b.y - a.y));
                        const crescent = Math.PI * r * r - lens;
                        const drilledLens = Math.abs(area0 - lens) < Math.abs(area0 - crescent);
                        // The lens drilled leaves two crescents; a crescent drilled leaves the lens and the other crescent.
                        const want = drilledLens ? 2 * crescent : lens + crescent;
                        expect(Math.abs(got - want) / want).toBeLessThan(2e-2);
                    }
                }, 120_000);
            }
        }
    }
});

describe('ADR-026 4c-X — a piece of a split geodesic circle drilled through (a wall that does not unroll)', () => {
    for (const f of GEODESIC_FRAMES) {
        it(`drills the lens of two circles on a band between tilted circles (${f.name})`, () => {
            const g = tiltedBand(f);
            const c = g.center as [number, number];
            imprintDevelopedCircle(g.mesh, g.host, c, 1.5 * f.k);
            const res = imprintCircleOnWall(g.mesh, g.host, [c[0] + 0.02, c[1]], 1.5 * f.k);
            const piece = res.inside[0];
            const others = circleFaces(g.mesh).filter((x) => x !== piece);
            const otherArea = areaOf(g.mesh, new Set(others.map((x) => x.id)));
            const before = computeEulerPoincareCounts(g.mesh);
            expect(drill(g.mesh, piece).carved).toBe(true);
            const after = computeEulerPoincareCounts(g.mesh);
            expect([after.C, after.G]).toEqual([before.C, before.G + 1]);
            expectClosed(g.mesh);
            const left = circleFaces(g.mesh);
            expect(left).toHaveLength(others.length);
            expect(Math.abs(areaOf(g.mesh, new Set(left.map((x) => x.id))) - otherArea) / otherArea).toBeLessThan(1e-3);
        }, 120_000);
    }
});

describe('ADR-026 4c-X — the Offset command on a piece of a split circle, pushed through', () => {
    beforeAll(async () => { await loadKernel(); }, 60_000);

    it('drills the lens through the cylinder, and undo puts it back', async () => {
        const w = crossWall('cylinder', CROSS_FRAMES[1]);
        imprintDevelopedCircle(w.mesh, w.wall, C1, 1);
        const res = imprintCircleOnWall(w.mesh, w.wall, C2, 1);
        const ctx = meshVerbContext(w.mesh);
        const mesh = activeMesh(ctx);
        const before = computeEulerPoincareCounts(mesh);
        const out = await pushFaceVerb(ctx, pushFaceParams.parse({ faceId: res.inside[0].id, distance: -20 }));
        expect(out.ok).toBe(true);
        const after = computeEulerPoincareCounts(mesh);
        expect([after.C, after.G]).toEqual([before.C, before.G + 1]);
        expectClosed(mesh);
        ctx.commandManager.undo();
        expect(computeEulerPoincareCounts(activeMesh(ctx))).toEqual(before);
    }, 120_000);
});

describe('ADR-026 4c-X — what a piece drill still refuses', () => {
    it('a raised piece, and a piece with a circle drawn inside it, are refused and the document is untouched', () => {
        const w = crossWall('cylinder', CROSS_FRAMES[0]);
        imprintDevelopedCircle(w.mesh, w.wall, C1, 1);
        const res = imprintCircleOnWall(w.mesh, w.wall, C2, 1);
        imprintCircleOnWall(w.mesh, w.wall, [0.3, 0.5], 0.2);
        const holed = [...w.mesh.faces.values()].find((x) => x.surface.kind === 'host-patch' && x.innerLoops.length > 0)!;
        expect(res.inside).toHaveLength(2);
        const json = JSON.stringify(w.mesh.toJSON());
        expect(() => drill(w.mesh, holed)).toThrow(DevelopedTrimRejection);
        expect(JSON.stringify(w.mesh.toJSON())).toBe(json);

        const v = crossWall('cylinder', CROSS_FRAMES[0]);
        imprintDevelopedCircle(v.mesh, v.wall, C1, 1);
        const lens = imprintCircleOnWall(v.mesh, v.wall, C2, 1).inside[0];
        const out: { topFace?: Face } = {};
        v.mesh.extrudeFace(lens, -0.3, out);
        const top = out.topFace!;
        expect(planOffset(v.mesh, top, -20).kind).toBe('reject');
        const json2 = JSON.stringify(v.mesh.toJSON());
        expect(() => drill(v.mesh, top)).toThrow(DevelopedTrimRejection);
        expect(JSON.stringify(v.mesh.toJSON())).toBe(json2);
    }, 120_000);
});
