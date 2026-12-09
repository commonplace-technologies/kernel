/**
 * Plan 026 4c-7 — Offset of a circle on a curved wall with circles drawn
 * inside it (a ring between two concentric circles, an off-center hole,
 * a hole of two crossing circles): raised or recessed as a face with holes
 * is, a side wall standing on every edge of its outline and of each hole,
 * the circles inside left on the wall (`CirclePieceBump.ts`).
 *
 * Independent measures: on a right cylinder of radius `R` the top of a
 * ring raised by `d` is the ring on the coaxial cylinder of radius
 * `R + d`, area `π(r₁² − r₂²)·(R + d)/R`; the solid's soups close.
 */
import { beforeAll, describe, expect, it } from 'vitest';
import { Vector3 } from '../math/linear';
import { HalfEdgeMesh, type Face } from './HalfEdgeMesh';
import { computeEulerPoincareCounts, validateMesh } from './MeshValidator';
import { developedArcImplOrNull, loadDevelopedArcEvaluator } from './DevelopedArcCore';
import { imprintCircleOnWall } from './DevelopedCircleCrossing';
import { imprintDevelopedCircle } from './DevelopedCircleImprint';
import { CROSS_FRAMES, CROSS_KINDS, crossWall } from './DevelopedCircleCrossing.testutil';
import { tessellateMeshForBsp } from '../bsp/TessellationGateway';
import { openEdges, quantKey, tJunctions } from '../bsp/TessellationGateway.hostPatch.testutil';
import { halfEdgeToMeshGL } from './MeshGLConverter';
import { planOffset } from './OffsetPlan';
import { FRAMES as GEODESIC_FRAMES, tiltedBand } from './GeodesicCircle.testutil';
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

beforeAll(async () => { await loadDevelopedArcEvaluator(); await loadKernel(); });

/** The face holding the circle drawn inside the disc (the ring). */
function ringFace(mesh: HalfEdgeMesh): Face {
    const f = [...mesh.faces.values()].find((x) => x.surface.kind === 'host-patch' && x.innerLoops.length > 0);
    if (!f) throw new Error('no ring');
    return f;
}

describe('Plan 026 4c-7 — a circle with circles drawn inside it is raised or recessed', () => {
    for (const kind of CROSS_KINDS) {
        for (const f of CROSS_FRAMES) {
            for (const d of [0.4, -0.4]) {
                const name = `${kind}, ${f.name}, ${d > 0 ? 'raised' : 'recessed'}`;
                it(`a ring between two concentric circles: walls on both, the inner circle left on the wall (${name})`, () => {
                    const w = crossWall(kind, f);
                    const r1 = 1.2 * f.k, r2 = 0.5 * f.k;
                    const { disc } = imprintDevelopedCircle(w.mesh, w.wall, C1, r1);
                    const { disc: inner } = imprintDevelopedCircle(w.mesh, disc, C1, r2);
                    const ring = ringFace(w.mesh);
                    expect(['sub-region-bump', 'grow']).toContain(planOffset(w.mesh, ring, d * f.k).kind);
                    const before = computeEulerPoincareCounts(w.mesh);
                    const out: { topFace?: Face } = {};
                    w.mesh.extrudeFace(ring, d * f.k, out);
                    const after = computeEulerPoincareCounts(w.mesh);
                    // Two lifted rings (V+2, E+2), a pillar each (E+2), two walls (F+2; the top replaces the ring).
                    expect([after.V - before.V, after.E - before.E, after.F - before.F]).toEqual([2, 4, 2]);
                    expectWatertight(w.mesh, w.scale);
                    expect(w.mesh.faces.get(inner.id)?.surface).toMatchObject({ kind: 'host-patch', offset: 0 });
                    const top = out.topFace!;
                    expect(top.innerLoops).toHaveLength(1);
                    if (kind === 'cylinder') {
                        const R = 5 * f.k;
                        const exact = Math.PI * (r1 * r1 - r2 * r2) * (R + d * f.k) / R;
                        expect(Math.abs(areaOf(w.mesh, new Set([top.id])) / exact - 1)).toBeLessThan(0.02);
                    }
                    // Its top pushed back (in place), and raised again (a second step).
                    expect(planOffset(w.mesh, top, -d * f.k / 2).kind).toBe('disc-reoffset');
                    developedArcImpl().bump.reoffsetCap(w.mesh, top, -d * f.k / 2);
                    expectWatertight(w.mesh, w.scale);
                    w.mesh.extrudeFace(top, d * f.k / 2);
                    expectWatertight(w.mesh, w.scale);
                }, 60_000);
            }

            it(`an off-center hole, and a hole of two crossing circles, raised (${kind}, ${f.name})`, () => {
                const w = crossWall(kind, f);
                const { disc } = imprintDevelopedCircle(w.mesh, w.wall, C1, 1.4 * f.k);
                imprintDevelopedCircle(w.mesh, disc, [C1[0] + 0.01, C1[1] + 0.03], 0.4 * f.k);
                let ring = ringFace(w.mesh);
                w.mesh.extrudeFace(ring, 0.3 * f.k);
                expectWatertight(w.mesh, w.scale);
                const v = crossWall(kind, f);
                const { disc: d2 } = imprintDevelopedCircle(v.mesh, v.wall, C1, 1.4 * f.k);
                imprintDevelopedCircle(v.mesh, d2, [C1[0] - 0.005, C1[1]], 0.4 * f.k);
                imprintCircleOnWall(v.mesh, v.wall, [C1[0] + 0.005, C1[1]], 0.4 * f.k);
                ring = ringFace(v.mesh);
                v.mesh.extrudeFace(ring, 0.3 * f.k);
                expectWatertight(v.mesh, v.scale);
            }, 60_000);
        }
    }
    for (const f of GEODESIC_FRAMES) {
        it(`a ring on a band between tilted circles, raised and recessed (${f.name})`, () => {
            for (const d of [0.5, -0.5]) {
                const g = tiltedBand(f);
                const c = g.center as [number, number];
                const { disc } = imprintDevelopedCircle(g.mesh, g.host, c, 1.5 * f.k);
                imprintDevelopedCircle(g.mesh, disc, c, 0.6 * f.k);
                g.mesh.extrudeFace(ringFace(g.mesh), d * f.k);
                expectWatertight(g.mesh, g.scale);
            }
        }, 60_000);
    }
});

function developedArcImpl() {
    const i = developedArcImplOrNull();
    if (!i) throw new Error('no developed-arc evaluator');
    return i;
}
