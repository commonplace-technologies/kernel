/**
 * ADR-100 amendment — a twisted `ruled-chain` face drawn by the
 * tessellation core (`RuledChainSampling.ts`): on its surface, its rims
 * shared point for point with the faces across them, wound outward, and
 * still refused by the Boolean's pass, which cuts such a face into its
 * strips first.
 */
import { beforeAll, describe, expect, it } from 'vitest';
import { Vector3 } from '../math/linear';
import { HalfEdgeMesh, type Face } from './HalfEdgeMesh';
import { closeBottomFromNullFaceLoop } from './CuboidBuilder';
import { resolveMoveBend } from './BendResolve';
import { applyBendTopology } from '../verbs/VertexPlacement';
import { chainPoint, ruledChainRails } from './RuledChain';
import { RimSampler } from './RimSampler';
import { booleanRule, meshRule } from './SamplingRule';
import { OWN_SIZE_DEVIATION } from './RenderDeviation';
import { sampleCoreFace } from './MeshGLEmit';
import { faceRoute } from './FaceSamplers';
import { BooleanTessellationRejection } from './TessellationRejection';

/** A prism on `pts`, its top's corner over `pts[lifted]` raised by `lift` (a twist). */
function twistedPrism(pts: ReadonlyArray<readonly [number, number]>, lifted: number, lift = 0.5): { m: HalfEdgeMesh; top: Face } {
    const m = new HalfEdgeMesh();
    const vs = [m.addVertex(new Vector3(pts[0][0], pts[0][1], 0))];
    for (let i = 1; i < pts.length; i++) vs.push(m.makeEdgeVertex(vs[i - 1], new Vector3(pts[i][0], pts[i][1], 0)).vertex);
    m.makeFaceEdge(vs[vs.length - 1], vs[0]);
    const base = [...m.faces.values()][0];
    const open = base.outerLoop!.twin!;
    m.extrudeFace(base, 1);
    closeBottomFromNullFaceLoop(m, open);
    const at = new Vector3(pts[lifted][0], pts[lifted][1], 1);
    const c = [...m.vertices.values()].find((v) => v.position.distanceTo(at) < 1e-12)!;
    const d = new Vector3(0, 0, lift);
    const r = resolveMoveBend(m, [c.id], d, { mode: 'twist' });
    if (r.kind !== 'translate') throw new Error(`expected a twist, got ${r.kind}`);
    applyBendTopology(m, r);
    c.position.add(d);
    const top = [...m.faces.values()].find((f) => f.surface.kind === 'ruled-chain');
    if (!top) throw new Error('no ruled-chain top');
    return { m, top };
}

const L = [[0, 0], [3, 0], [3, 1], [1, 1], [1, 3], [0, 3]] as const;
const HEXAGON = Array.from({ length: 6 }, (_, k) => [2 * Math.cos((k * Math.PI) / 3), 2 * Math.sin((k * Math.PI) / 3)] as const);

const key = (p: Vector3) => `${p.x},${p.y},${p.z}`;

for (const [name, pts, lifted] of [['an L', L, 1], ['a hexagon', HEXAGON, 0]] as const) {
    describe(`a twisted ${name}'s top, drawn by the core`, () => {
        let m: HalfEdgeMesh;
        let top: Face;
        let sampler: RimSampler;
        beforeAll(() => {
            ({ m, top } = twistedPrism(pts, lifted));
            sampler = new RimSampler(m, meshRule(OWN_SIZE_DEVIATION));
        });

        it('is drawn as a chain, not flat over its outline', () => {
            const one = sampleCoreFace(m, top, sampler)!;
            expect(one.route).toBe('chain');
            expect(one.sampled.triangles.length / 3).toBeGreaterThan(2 * (pts.length - 2));
        });

        it('lies on its surface: each point the ruling at its u, at its v', () => {
            if (top.surface.kind !== 'ruled-chain') throw new Error('not a chain');
            const r = ruledChainRails(m, top, top.surface)!;
            const { positions, uv } = sampleCoreFace(m, top, sampler)!.sampled;
            positions.forEach((p, i) => {
                const [u, v] = uv[i]!;
                const q = chainPoint(r.a, r.ta, u).lerp(chainPoint(r.b, r.tb, u), v);
                expect(p.distanceTo(q)).toBeLessThan(1e-9);
            });
        });

        it('meets every face across its rims point for point: each edge of the drawing is used once each way', () => {
            const uses = new Map<string, number>();
            for (const f of m.faces.values()) {
                const { positions: P, triangles: T } = sampleCoreFace(m, f, sampler)!.sampled;
                for (let t = 0; t + 2 < T.length; t += 3) {
                    for (let k = 0; k < 3; k++) {
                        const e = `${key(P[T[t + k]])}>${key(P[T[t + ((k + 1) % 3)]])}`;
                        uses.set(e, (uses.get(e) ?? 0) + 1);
                    }
                }
            }
            const open = [...uses].filter(([e, n]) => {
                const [p, q] = e.split('>');
                return n !== 1 || uses.get(`${q}>${p}`) !== 1;
            });
            expect(open).toEqual([]);
        });

        it('faces up, out of the solid', () => {
            const { positions: P, triangles: T } = sampleCoreFace(m, top, sampler)!.sampled;
            let up = 0;
            for (let t = 0; t + 2 < T.length; t += 3) {
                const n = new Vector3().subVectors(P[T[t + 1]], P[T[t]]).cross(new Vector3().subVectors(P[T[t + 2]], P[T[t]]));
                up += n.z;
            }
            expect(up).toBeGreaterThan(0);
        });

        it('is still refused by the Boolean pass, which cuts it into strips first', () => {
            const boolean = new RimSampler(m, booleanRule(1e-6));
            expect(() => faceRoute(m, top, boolean)).toThrow(BooleanTessellationRejection);
        });
    });
}
