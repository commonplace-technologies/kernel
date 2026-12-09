/**
 * ADR-026 4c-X — a circle drawn on a curved wall across the foot of a
 * raised or recessed circle (an Offset bump, ADR-026 4c-7) is imprinted on
 * the wall up to the foot: the foot ring is split where the circle crosses
 * it, the part of the circle inside the foot (under the bump) is not on the
 * wall and is not drawn, and the region between the circle and the foot is
 * a face on the wall. The bump's side wall, whose rail the foot is, is cut
 * along the ruling at each crossing into walls of the same kind
 * (`BumpWallCut.ts`), each on one stretch of the ring at both offsets.
 *
 * Independent measures: the new face's area is the unrolled lune
 * `πr₂² − lens(r₁, r₂, D)` (the circle less its overlap with the foot,
 * `D` the distance between the centers in the wall's development); the
 * bump wall's area is unchanged by the split (its BSP triangles, summed).
 */
import { beforeAll, describe, expect, it } from 'vitest';
import { Vector3 } from '../math/linear';
import { HalfEdgeMesh } from './HalfEdgeMesh';
import { computeEulerPoincareCounts, validateMesh } from './MeshValidator';
import { developedArcImplOrNull, loadDevelopedArcEvaluator } from './DevelopedArcCore';
import { checkCircleOnWall, imprintCircleOnWall } from './DevelopedCircleCrossing';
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

function openDirectedEdges(tri: Uint32Array): number {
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

beforeAll(async () => { await loadDevelopedArcEvaluator(); });

describe('ADR-026 4c-X — a circle across the foot of a raised or recessed circle', () => {
    for (const kind of CROSS_KINDS) {
        for (const f of CROSS_FRAMES) {
            for (const d of [0.4, -0.4]) {
                const name = `${kind}, ${f.name}, ${d > 0 ? 'raised' : 'recessed'}`;
                it(`is imprinted up to the foot; the bump wall is cut along its rulings there (${name})`, () => {
                    const w = crossWall(kind, f);
                    const r1 = 1 * f.k, r2 = 1 * f.k;
                    const c1: [number, number] = [0.3, 0.5], c2: [number, number] = [0.34, 0.55];
                    const { disc } = imprintDevelopedCircle(w.mesh, w.wall, c1, r1);
                    w.mesh.extrudeFace(disc, d * f.k);
                    const wallIds = new Set([...w.mesh.faces.values()].filter((x) => x.surface.kind === 'ruled' && x.id !== w.wall.id).map((x) => x.id));
                    expect(wallIds.size).toBe(1);
                    const polys0 = tessellateMeshForBsp(w.mesh, 'A');
                    const wallArea0 = bspAreaOf(polys0, wallIds);
                    expect(openEdges(polys0, quantKey(w.scale))).toBe(0);
                    const host = railHostOf(w.mesh.faces.get(w.wall.id))!;
                    const hd = developSurfaceTrimHost(host);
                    if (!hd.ok) throw new Error('no development');
                    const a = developPoint(hd.development, ...c1), b = developPoint(hd.development, ...c2);
                    const D = Math.hypot(b.x - a.x, b.y - a.y);

                    expect(checkCircleOnWall(w.mesh, w.wall, c2, r2)).toBeNull();
                    const before = computeEulerPoincareCounts(w.mesh);
                    const res = imprintCircleOnWall(w.mesh, w.wall, c2, r2);
                    expect(validateMesh(w.mesh, '+1', { expectClosed: true, ...STRICT })).toEqual([]);
                    const after = computeEulerPoincareCounts(w.mesh);
                    // Two crossings on the foot (V+2, its ring E+2), the arc
                    // between them on the wall (E+1): the lune (F+1). The bump
                    // wall is cut along the ruling at each crossing: its top
                    // rim split there too (V+2, E+2), the two rulings (E+2),
                    // three pieces (F+2).
                    expect([after.V - before.V, after.E - before.E, after.F - before.F, after.H - before.H]).toEqual([4, 7, 3, 0]);
                    expect(res.inside).toHaveLength(1);
                    expect(res.inside[0].surface.kind).toBe('host-patch');
                    // The bump wall is three walls of the same kind, one per stretch of its foot.
                    const pieces = [...w.mesh.faces.values()].filter((x) => isTrimRailWall(x));
                    expect(pieces).toHaveLength(3);
                    for (const x of pieces) expect(w.mesh.getFaceHalfEdges(x, 'outer')).toHaveLength(4);
                    const pieceIds = new Set(pieces.map((x) => x.id));

                    const polys = tessellateMeshForBsp(w.mesh, 'A');
                    expect(openEdges(polys, quantKey(w.scale))).toBe(0);
                    expect(tJunctions(polys, 1e-9 * w.scale)).toBe(0);
                    expect(Math.abs(bspAreaOf(polys, pieceIds) - wallArea0) / wallArea0).toBeLessThan(1e-3);
                    // The lune, unrolled, less the chord sag of its rims.
                    const lune = Math.PI * r2 * r2 - lensArea(r1, r2, D);
                    const got = bspAreaOf(polys, new Set([res.inside[0].id]));
                    expect(Math.abs(got - lune) / lune).toBeLessThan(2e-2);

                    const ids = new Map<string, number>();
                    let k = 1;
                    for (const x of w.mesh.faces.values()) ids.set(x.id, k++);
                    expect(openDirectedEdges(halfEdgeToMeshGL(w.mesh, 0, undefined, ids).triVerts)).toBe(0);

                    const m = new HalfEdgeMesh();
                    m.fromJSON(JSON.parse(JSON.stringify(w.mesh.toJSON())));
                    expect(validateMesh(m, '+1', { expectClosed: true, ...STRICT })).toEqual([]);
                }, 60_000);
            }
        }
    }
});

describe('ADR-026 4c-X — after a circle crossed the foot of a raised circle', () => {
    it('Offset refuses, typed, the new face beside the raised wall and the side wall or a piece of it; the raised top is pushed back or raised again', () => {
        const w = crossWall('cylinder', CROSS_FRAMES[0]);
        const { disc } = imprintDevelopedCircle(w.mesh, w.wall, [0.3, 0.5], 1);
        w.mesh.extrudeFace(disc, 0.4);
        const whole = [...w.mesh.faces.values()].find((x) => isTrimRailWall(x))!;
        expect(planOffset(w.mesh, whole, 0.2)).toMatchObject({ kind: 'reject', code: 'patch-unsupported' });
        const cap = [...w.mesh.faces.values()].find((x) => x.surface.kind === 'host-patch')!;
        const res = imprintCircleOnWall(w.mesh, w.wall, [0.34, 0.55], 1);
        for (const f of [res.inside[0], ...[...w.mesh.faces.values()].filter((x) => isTrimRailWall(x))]) {
            for (const d of [0.2, -0.2]) expect(planOffset(w.mesh, f, d)).toMatchObject({ kind: 'reject', code: 'patch-unsupported' });
        }
        // The top, its rim now three stretches, is a piece of a circle (`CirclePieceBump.ts`).
        expect(planOffset(w.mesh, cap, -0.2)).toMatchObject({ kind: 'disc-reoffset' });
        expect(planOffset(w.mesh, cap, -0.5)).toMatchObject({ kind: 'reject', code: 'patch-unsupported' });
        developedArcImplOrNull()!.bump.reoffsetCap(w.mesh, cap, -0.2);
        expect(validateMesh(w.mesh, '+1', { expectClosed: true, ...STRICT })).toEqual([]);
        const before = computeEulerPoincareCounts(w.mesh);
        w.mesh.extrudeFace(cap, 0.3);
        const after = computeEulerPoincareCounts(w.mesh);
        expect([after.V - before.V, after.E - before.E, after.F - before.F]).toEqual([3, 6, 3]);
        expect(validateMesh(w.mesh, '+1', { expectClosed: true, ...STRICT })).toEqual([]);
        expect(openEdges(tessellateMeshForBsp(w.mesh, 'A'), quantKey(w.scale))).toBe(0);
    });
});

describe('ADR-026 4c-X — a geodesic circle across the foot of a raised or recessed geodesic circle (a wall that does not unroll)', () => {
    for (const f of GEODESIC_FRAMES) {
        for (const d of [1, -1]) {
            it(`is imprinted up to the foot; the bump wall is cut along its rulings there (tilted band, ${f.name}, ${d > 0 ? 'raised' : 'recessed'})`, () => {
                const g = tiltedBand(f);
                const c = g.center as [number, number];
                const { disc } = imprintDevelopedCircle(g.mesh, g.host, c, 1.5 * f.k);
                g.mesh.extrudeFace(disc, d * f.k);
                const wallIds = new Set([...g.mesh.faces.values()].filter((x) => isTrimRailWall(x)).map((x) => x.id));
                const wallArea0 = bspAreaOf(tessellateMeshForBsp(g.mesh, 'A'), wallIds);
                const before = computeEulerPoincareCounts(g.mesh);
                imprintCircleOnWall(g.mesh, g.host, [c[0] + 0.01, c[1] + 0.03], 1.5 * f.k);
                expect(validateMesh(g.mesh, '+1', { expectClosed: true, ...STRICT })).toEqual([]);
                const after = computeEulerPoincareCounts(g.mesh);
                expect([after.V - before.V, after.E - before.E, after.F - before.F, after.H - before.H]).toEqual([4, 7, 3, 0]);
                const pieces = [...g.mesh.faces.values()].filter((x) => isTrimRailWall(x));
                expect(pieces).toHaveLength(3);
                const polys = tessellateMeshForBsp(g.mesh, 'A');
                expect(openEdges(polys, quantKey(g.scale))).toBe(0);
                expect(tJunctions(polys, 1e-9 * g.scale)).toBe(0);
                const got = bspAreaOf(polys, new Set(pieces.map((x) => x.id)));
                expect(Math.abs(got - wallArea0) / wallArea0).toBeLessThan(1e-3);
                const ids = new Map<string, number>();
                let k = 1;
                for (const x of g.mesh.faces.values()) ids.set(x.id, k++);
                expect(openDirectedEdges(halfEdgeToMeshGL(g.mesh, 0, undefined, ids).triVerts)).toBe(0);
                const m = new HalfEdgeMesh();
                m.fromJSON(JSON.parse(JSON.stringify(g.mesh.toJSON())));
                expect(validateMesh(m, '+1', { expectClosed: true, ...STRICT })).toEqual([]);
            }, 60_000);
        }
    }
});
