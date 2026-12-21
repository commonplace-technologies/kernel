/**
 * Offset wall on a sheet of developable pieces joined along their edges
 * (`OffsetWallDevelopableChain`): a Developable Brush chain thickens to
 * its exact offset, the pieces' copies joined along the rulings they
 * share; a cone piece's apex lifts to a curve with the cone of normals
 * over it; the inner side of a cone's apex and a crease are refused.
 */
import { beforeAll, describe, expect, it } from 'vitest';
import { Vector3 } from '../math/linear';
import { decomposeRailPair, type ChainDecomposition, type ChainStrip } from '../math/DevelopableChain';
import { chainFixtures } from '../math/DevelopableChain.testutil';
import { splitBezierAtParameter } from '../math/BezierMath';
import { projectToRailPair, railPairNormal, railPairPoint, railPairScale, type RailPairValue } from '../math/RailPairSurface';
import { loadDevelopedArcEvaluator } from './DevelopedArcCore';
import { buildDevelopableChain } from './DevelopableChainBuild';
import type { BezierCurve } from './EdgeCurve';
import { tessellateHalfEdge } from './EdgeTessellation';
import { HalfEdgeMesh, type Face } from './HalfEdgeMesh';
import { computeSignedVolume, validateMesh } from './MeshValidator';
import { facesAroundEdge } from './RadialRingCore';
import { buildOffsetWall, planOffsetWall } from './OffsetWall';
import { DevelopableWallRefusal } from './OffsetWallDevelopable';
import { developableRailsOf, railsFacingLoop } from './DevelopableSheetOffset';

beforeAll(async () => { await loadDevelopedArcEvaluator(); });

const v = (x: number, y: number, z: number) => new Vector3(x, y, z);
const cubic = (p: Vector3[]): BezierCurve => ({ type: 'bezier-cubic', controls: p as BezierCurve['controls'] });

function chainOf(pair: { railA: BezierCurve; railB: BezierCurve }): ChainDecomposition {
    const chain = decomposeRailPair(pair.railA, pair.railB);
    if (!chain.ok) throw new Error(`no chain: ${chain.reason}`);
    return chain;
}

function built(chain: ChainDecomposition): { mesh: HalfEdgeMesh; faces: Face[]; surfaces: RailPairValue[] } {
    const mesh = new HalfEdgeMesh();
    const faces = buildDevelopableChain(mesh, chain)!.faces;
    const surfaces = faces.map((f) => {
        const s = f.surface;
        if (s.kind === 'trimmed-rail') return railsFacingLoop(mesh, f, s.rails)!;
        if (s.kind === 'ruled') return { railA: s.railA.curve, railB: s.railB.curve } as RailPairValue;
        return developableRailsOf(mesh, f)!;
    });
    return { mesh, faces, surfaces };
}

/** Two cylinder strips over halves of one arch, sharing the ruling at its middle. */
function twoStrips(lift: (p: Vector3) => Vector3, kind: ChainStrip['kind'] = 'developable-bezier'): ChainDecomposition {
    const a = cubic([v(-2, 0, 0), v(-1, 1, 0), v(1, 1, 0), v(2, 0, 0)]);
    const b = cubic(a.controls.map(lift));
    const [a0, a1] = splitBezierAtParameter(a, 0.5);
    const [b0, b1] = splitBezierAtParameter(b, 0.5);
    const strip = (u0: number, u1: number, railA: BezierCurve, railB: BezierCurve): ChainStrip => ({
        type: 'strip', u0, u1, w0: u0, w1: u1, railA, railB, pieceClass: 'cylinder', kind,
    });
    return { ok: true, whole: false, worstResidual: 0, pieces: [strip(0, 0.5, a0, b0), strip(0.5, 1, a1, b1)] };
}

/** The normal of `s` at `(u, v)`; at an apex, its ruling's. */
function normal(s: RailPairValue, u: number, w: number): Vector3 {
    const n = railPairNormal(s, u, w);
    return n.lengthSq() > 0 ? n : railPairNormal(s, u, 0.5);
}

/** How far `p` is from `S + d·N` of the nearest piece, relative to the pieces' size. */
function offCopy(surfaces: RailPairValue[], d: number, p: Vector3): number {
    let best = Infinity;
    for (const s of surfaces) {
        const q = projectToRailPair(s, p);
        const at = (u: number) => p.distanceTo(railPairPoint(s, u, q.v).addScaledVector(normal(s, u, q.v), d));
        best = Math.min(best, at(q.u));
        // A point of a cone's lifted apex projects onto the apex itself:
        // find its ruling instead (`P + d·N(u)`), on a grid then refined.
        let u = 0;
        for (let i = 0; i <= 64; i++) if (at(i / 64) < at(u)) u = i / 64;
        let lo = Math.max(0, u - 1 / 64), hi = Math.min(1, u + 1 / 64);
        for (let k = 0; k < 80; k++) {
            const m1 = lo + (hi - lo) / 3, m2 = hi - (hi - lo) / 3;
            if (at(m1) < at(m2)) hi = m2; else lo = m1;
        }
        best = Math.min(best, at(0.5 * (lo + hi)));
    }
    return best / Math.max(...surfaces.map(railPairScale));
}

function wall(mesh: HalfEdgeMesh, faces: Face[], d: number) {
    return buildOffsetWall(mesh, planOffsetWall(mesh, faces), d);
}

/** The result is a closed, valid solid of the right orientation; the copies lie on the offsets. */
function expectSlab(mesh: HalfEdgeMesh, faces: Face[], surfaces: RailPairValue[], d: number, copies: Face[]): void {
    expect(validateMesh(mesh)).toEqual([]);
    expect(mesh.vertices.size - mesh.halfEdges.size / 2 + mesh.faces.size).toBe(2);
    for (const h of mesh.halfEdges.values()) expect(h.face).not.toBeNull();
    expect(computeSignedVolume(mesh)).toBeGreaterThan(0);
    for (const f of faces) expect(mesh.faces.get(f.id)).toBe(f);
    for (const c of copies) {
        for (const h of mesh.getFaceHalfEdges(c, 'outer')) {
            for (const p of tessellateHalfEdge(h, 1e-4, mesh)) expect(offCopy(surfaces, d, p)).toBeLessThan(1e-9);
        }
    }
}

describe('Offset wall on joined developable pieces', () => {
    it('two cylinder strips sharing a ruling: either side, one copy edge along the shared ruling', () => {
        for (const d of [0.1, -0.1]) {
            const { mesh, faces, surfaces } = built(twoStrips((p) => p.clone().add(v(0, 0, 1))));
            const before = mesh.faces.size;
            const r = wall(mesh, faces, d);
            expect(r.copies.length).toBe(2);
            // Two strips: 6 boundary edges, each with its wall.
            expect(r.rims.length).toBe(6);
            expect(mesh.faces.size).toBe(before + 2 + 6);
            expectSlab(mesh, faces, surfaces, d, r.copies);
            // The copies share one edge, straight.
            const shared = mesh.getFaceHalfEdges(r.copies[0], 'outer').filter((h) => h.twin?.face === r.copies[1]);
            expect(shared.map((h) => h.curve.type)).toEqual(['line']);
        }
    });

    it('the same strips held as ruled faces (as the Brush holds a piece it does not classify)', () => {
        const { mesh, faces, surfaces } = built(twoStrips((p) => p.clone().add(v(0, 0, 1)), 'ruled'));
        expect(faces.map((f) => f.surface.kind)).toEqual(['ruled', 'ruled']);
        const r = wall(mesh, faces, 0.1);
        expectSlab(mesh, faces, surfaces, 0.1, r.copies);
    });

    it('a cylinder then a cone (the Brush\'s chain): its outer side, the apex lifted to a curve', () => {
        let built1 = 0;
        for (const d of [0.05, -0.05]) {
            const { mesh, faces, surfaces } = built(chainOf(chainFixtures.cylinderThenCone()));
            expect(faces.map((f) => f.surface.kind)).toEqual(['developable-bezier', 'trimmed-rail']);
            const plan = planOffsetWall(mesh, faces);
            let r: ReturnType<typeof buildOffsetWall>;
            try {
                r = buildOffsetWall(mesh, plan, d);
            } catch (err) {
                expect(err).toBeInstanceOf(DevelopableWallRefusal);
                expect((err as Error).message).toMatch(/cone piece's offset folds over itself.*other side/);
                expect(mesh.faces.size).toBe(2);
                continue;
            }
            built1++;
            expectSlab(mesh, faces, surfaces, d, r.copies);
            // The cone's copy has four sides: its apex is a curve now, and
            // a three-sided wall (the cone of normals) stands on it.
            expect(mesh.getFaceHalfEdges(r.copies[1], 'outer').length).toBe(4);
            const tri = r.rims.filter((f) => mesh.getFaceHalfEdges(f, 'outer').length === 3);
            expect(tri.length).toBe(1);
            expect(tri[0].surface.kind).toBe('trimmed-rail');
        }
        expect(built1).toBe(1);
    });

    it('a tangent developable then a cone', () => {
        let built1 = 0;
        for (const d of [0.02, -0.02]) {
            const { mesh, faces, surfaces } = built(chainOf(chainFixtures.tangentThenCone()));
            try {
                const r = wall(mesh, faces, d);
                built1++;
                expectSlab(mesh, faces, surfaces, d, r.copies);
            } catch (err) {
                expect(err).toBeInstanceOf(DevelopableWallRefusal);
            }
        }
        expect(built1).toBe(1);
    });

    it('two pieces meeting at a crease are refused, saying why', () => {
        // The second strip turned about the ruling it shares with the first.
        const pieces = twoStrips((p) => p.clone().add(v(0, 0, 1))).pieces as ChainStrip[];
        const axisP = pieces[1].railA.controls[0].clone();
        const axis = pieces[1].railB.controls[0].clone().sub(axisP).normalize();
        const turn = (p: Vector3) => p.clone().sub(axisP).applyAxisAngle(axis, 0.4).add(axisP);
        pieces[1] = { ...pieces[1], railA: cubic(pieces[1].railA.controls.map(turn)), railB: cubic(pieces[1].railB.controls.map(turn)) };
        const { mesh, faces } = built({ ok: true, whole: false, worstResidual: 0, pieces });
        expect(() => planOffsetWall(mesh, faces)).toThrow(/crease/);
    });

    it('twisted strips (not paper) take their shifted copy (decision 2026-11-19), the thinning stated', () => {
        const { mesh, faces } = built(twoStrips((p) => p.clone().add(v(0, 0.4 * p.x, 1)), 'ruled'));
        const plan = planOffsetWall(mesh, faces);
        expect(plan.shift).toBeDefined();
        const r = buildOffsetWall(mesh, plan, 0.1);
        expect(validateMesh(mesh, '+1')).toEqual([]);
        expect(r.thickness!.thinnest).toBeLessThan(r.thickness!.thickest);
    });

    for (const d of [0.1, -0.1]) {
        it(`part of a joined sheet (decision 2026-12-21): that piece's exact slab, the other piece joined at its edge, ${d > 0 ? 'in front' : 'behind'}`, () => {
            const { mesh, faces } = built(twoStrips((p) => p.clone().add(v(0, 0, 1))));
            const [part, other] = faces.map((f) => f.id);
            const plan = planOffsetWall(mesh, [faces[0]]);
            expect(plan.part).toBeDefined();
            buildOffsetWall(mesh, plan, d);
            expect(validateMesh(mesh, '+1')).toEqual([]);
            expect(mesh.faces.has(part) && mesh.faces.has(other)).toBe(true);
            // The other piece stands on the slab's edge: its shared ruling is an edge of three faces.
            const rest = mesh.faces.get(other)!;
            expect(mesh.getFaceHalfEdges(rest, 'all').some((h) => facesAroundEdge(h).length === 3)).toBe(true);
        });
    }
});
