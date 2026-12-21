/**
 * ADR-026 4c-X — Offset of a piece of a split circle on a curved wall (a
 * lens or a crescent of two crossing circles): raised or recessed along the
 * wall's normals like a whole circle, a side wall standing on each of its
 * edges (`CirclePieceBump.ts`).
 *
 * Independent measures: on a right cylinder of radius `R` the top of a
 * piece raised by `d` is the piece on the coaxial cylinder of radius
 * `R + d`, so its area is the unrolled lens (or crescent) times
 * `(R + d)/R`; every side wall's area is the length of its edge times `d`
 * times the mean stretch `(1 + d/2R)` along the circumference (checked
 * through the total: the solid's soup closes and nothing moves under the
 * piece but the piece).
 */
import { beforeAll, describe, expect, it } from 'vitest';
import { Vector3 } from '../math/linear';
import { HalfEdgeMesh, type Face } from './HalfEdgeMesh';
import { computeEulerPoincareCounts, validateMesh } from './MeshValidator';
import { loadDevelopedArcEvaluator } from './DevelopedArcCore';
import { imprintCircleOnWall } from './DevelopedCircleCrossing';
import { imprintDevelopedCircle } from './DevelopedCircleImprint';
import { developSurfaceTrimHost } from './DevelopedArcTrim';
import { developPoint } from '../math/RuledDevelopment';
import { CROSS_FRAMES, CROSS_KINDS, crossWall, lensArea } from './DevelopedCircleCrossing.testutil';
import { railHostOf } from './RailHostView';
import { tessellateMeshForBsp } from '../bsp/TessellationGateway';
import { openEdges, quantKey, tJunctions } from '../bsp/TessellationGateway.hostPatch.testutil';
import { halfEdgeToMeshGL } from './MeshGLConverter';
import { isTrimRailWall } from './HostPatchCore';
import { planOffset } from './OffsetPlan';
import { FRAMES as GEODESIC_FRAMES, tiltedBand } from './GeodesicCircle.testutil';
import { meshVerbContext } from '../commands/MeshHistory';
import { pushFaceParams, pushFaceVerb } from '../verbs/offsetVerb';
import { activeMesh } from '../verbs/VerbCore';
import { loadKernel } from '../kernelLoad';

const STRICT = { checkLoopMembership: true, checkFaceLiveness: true } as const;

function areaOf(mesh: HalfEdgeMesh, ids: ReadonlySet<string>): number {
    let sum = 0;
    for (const p of tessellateMeshForBsp(mesh, 'A')) {
        if (!ids.has(p.sourceFace?.faceId ?? '')) continue;
        const [a, b, c] = p.vertices;
        sum += new Vector3().subVectors(b, a).cross(new Vector3().subVectors(c, a)).length() / 2;
    }
    return sum;
}

function openDirectedEdges(mesh: HalfEdgeMesh): number {
    const ids = new Map<string, number>();
    let k = 1;
    for (const x of mesh.faces.values()) ids.set(x.id, k++);
    const tri = halfEdgeToMeshGL(mesh, 0, undefined, ids).triVerts;
    const seen = new Map<string, number>();
    for (let i = 0; i < tri.length; i += 3) {
        for (const [a, b] of [[tri[i], tri[i + 1]], [tri[i + 1], tri[i + 2]], [tri[i + 2], tri[i]]]) {
            const key = `${a}|${b}`, rev = `${b}|${a}`;
            if (seen.get(rev)) seen.set(rev, seen.get(rev)! - 1);
            else seen.set(key, (seen.get(key) ?? 0) + 1);
        }
    }
    let open = 0;
    for (const n of seen.values()) open += Math.abs(n);
    return open;
}

function expectWatertight(mesh: HalfEdgeMesh, scale: number): void {
    expect(validateMesh(mesh, '+1', { expectClosed: true, ...STRICT })).toEqual([]);
    const polys = tessellateMeshForBsp(mesh, 'A');
    expect(openEdges(polys, quantKey(scale))).toBe(0);
    expect(tJunctions(polys, 1e-9 * scale)).toBe(0);
    expect(openDirectedEdges(mesh)).toBe(0);
    const m = new HalfEdgeMesh();
    m.fromJSON(JSON.parse(JSON.stringify(mesh.toJSON())));
    expect(validateMesh(m, '+1', { expectClosed: true, ...STRICT })).toEqual([]);
}

const C1: [number, number] = [0.3, 0.5];
const C2: [number, number] = [0.34, 0.5];

beforeAll(async () => { await loadDevelopedArcEvaluator(); });

describe('ADR-026 4c-X — Offset of a piece of a split circle on a wall that unrolls', () => {
    for (const kind of CROSS_KINDS) {
        for (const f of CROSS_FRAMES) {
            for (const which of [0, 1]) {
                for (const d of [0.3, -0.3]) {
                    const name = `${kind}, ${f.name}, piece ${which}, ${d > 0 ? 'raised' : 'recessed'}`;
                    it(`stands a wall on each edge and a top on the offset surface (${name})`, () => {
                        const w = crossWall(kind, f);
                        const r = 1 * f.k;
                        imprintDevelopedCircle(w.mesh, w.wall, C1, r);
                        const res = imprintCircleOnWall(w.mesh, w.wall, C2, r);
                        const piece: Face = res.inside[which];
                        const n = w.mesh.getFaceHalfEdges(piece, 'outer').length;
                        const area0 = areaOf(w.mesh, new Set([piece.id]));
                        const plan = planOffset(w.mesh, piece, d * f.k);
                        expect(plan.kind).not.toBe('reject');
                        const before = computeEulerPoincareCounts(w.mesh);
                        const out: { topFace?: Face } = {};
                        w.mesh.extrudeFace(piece, d * f.k, out);
                        const after = computeEulerPoincareCounts(w.mesh);
                        expect([after.V - before.V, after.E - before.E, after.F - before.F, after.H - before.H]).toEqual([n, 2 * n, n, 0]);
                        const top = out.topFace!;
                        expect(top.surface).toMatchObject({ kind: 'host-patch', offset: d * f.k });
                        expect([...w.mesh.faces.values()].filter((x) => isTrimRailWall(x))).toHaveLength(n);
                        expectWatertight(w.mesh, w.scale);
                        if (kind === 'cylinder') {
                            const host = railHostOf(w.mesh.faces.get(w.wall.id))!;
                            const hd = developSurfaceTrimHost(host);
                            if (!hd.ok) throw new Error('no development');
                            const a = developPoint(hd.development, ...C1), b = developPoint(hd.development, ...C2);
                            const lens = lensArea(r, r, Math.hypot(b.x - a.x, b.y - a.y));
                            const crescent = Math.PI * r * r - lens;
                            const flat = Math.abs(area0 - lens) < Math.abs(area0 - crescent) ? lens : crescent;
                            const R = 5 * f.k;
                            const got = areaOf(w.mesh, new Set([top.id]));
                            expect(Math.abs(got - flat * (R + d * f.k) / R) / flat).toBeLessThan(2e-2);
                        }
                    }, 60_000);
                }
            }
        }
    }
});

describe('ADR-026 4c-X — Offset of a piece of a split geodesic circle (a wall that does not unroll)', () => {
    for (const f of GEODESIC_FRAMES) {
        for (const d of [1, -1]) {
            it(`raises or recesses the lens and the crescent (tilted band, ${f.name}, ${d > 0 ? 'raised' : 'recessed'})`, () => {
                for (const which of [0, 1]) {
                    const g = tiltedBand(f);
                    const c = g.center as [number, number];
                    imprintDevelopedCircle(g.mesh, g.host, c, 1.5 * f.k);
                    const res = imprintCircleOnWall(g.mesh, g.host, [c[0] + 0.02, c[1]], 1.5 * f.k);
                    const piece = res.inside[which];
                    const n = g.mesh.getFaceHalfEdges(piece, 'outer').length;
                    const before = computeEulerPoincareCounts(g.mesh);
                    g.mesh.extrudeFace(piece, d * f.k);
                    const after = computeEulerPoincareCounts(g.mesh);
                    expect([after.V - before.V, after.E - before.E, after.F - before.F, after.H - before.H]).toEqual([n, 2 * n, n, 0]);
                    expectWatertight(g.mesh, g.scale);
                }
            }, 60_000);
        }
    }
});

describe('ADR-026 4c-X — the Offset command on a piece of a split circle', () => {
    beforeAll(async () => { await loadKernel(); }, 60_000);

    it('raises it along the wall\'s front, pushes its top back, and raises the top again', async () => {
        for (const which of [0, 1]) {
            const w = crossWall('cylinder', CROSS_FRAMES[1]);
            imprintDevelopedCircle(w.mesh, w.wall, C1, 1);
            const res = imprintCircleOnWall(w.mesh, w.wall, C2, 1);
            const ctx = meshVerbContext(w.mesh);
            const mesh = activeMesh(ctx);
            const up = await pushFaceVerb(ctx, pushFaceParams.parse({ faceId: res.inside[which].id, distance: 0.4 }));
            expect(up.ok).toBe(true);
            const top = [...mesh.faces.values()].find((x) => x.surface.kind === 'host-patch' && x.surface.offset !== 0)!;
            expect(top.surface).toMatchObject({ offset: 0.4 });
            expect(planOffset(mesh, top, -0.2)).toMatchObject({ kind: 'disc-reoffset' });
            const back = await pushFaceVerb(ctx, pushFaceParams.parse({ faceId: top.id, distance: -0.2 }));
            expect(back.ok).toBe(true);
            expect(mesh.faces.get(top.id)!.surface).toMatchObject({ offset: 0.2 });
            expectWatertight(mesh, w.scale);
            const again = await pushFaceVerb(ctx, pushFaceParams.parse({ faceId: top.id, distance: 0.3 }));
            expect(again.ok).toBe(true);
            expectWatertight(mesh, w.scale);
        }
    }, 120_000);
});

describe('ADR-026 4c-X — what Offset still refuses on a piece of a split circle, typed', () => {
    it('a push into the wall\'s far side drills (`CirclePieceDrill.test.ts`); the top pushed through its base is refused', () => {
        const w = crossWall('cylinder', CROSS_FRAMES[0]);
        imprintDevelopedCircle(w.mesh, w.wall, C1, 1);
        const res = imprintCircleOnWall(w.mesh, w.wall, C2, 1);
        expect(planOffset(w.mesh, res.inside[0], -12)).toMatchObject({ kind: 'disc-through-cut' });
        const out: { topFace?: Face } = {};
        w.mesh.extrudeFace(res.inside[0], 0.4, out);
        expect(planOffset(w.mesh, out.topFace!, -0.5)).toMatchObject({ kind: 'reject', code: 'patch-unsupported' });
    });

    it('a piece along the foot of a raised circle (its wall would stand on that circle\'s wall)', () => {
        const w = crossWall('cylinder', CROSS_FRAMES[0]);
        const { disc } = imprintDevelopedCircle(w.mesh, w.wall, C1, 1);
        w.mesh.extrudeFace(disc, 0.4);
        const res = imprintCircleOnWall(w.mesh, w.wall, [0.34, 0.55], 1);
        expect(planOffset(w.mesh, res.inside[0], 0.2)).toMatchObject({ kind: 'reject', code: 'patch-unsupported' });
    });
});
