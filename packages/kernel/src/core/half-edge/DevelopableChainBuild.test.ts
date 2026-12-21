/**
 * ADR-031 §6 — `buildDevelopableChain` on its own:
 * a rail pair's chain decomposition built straight into a mesh, without
 * the Brush tool or a command around it.
 */
import { beforeAll, describe, expect, it } from 'vitest';
import { Vector3 } from '../math/linear';
import { decomposeRailPair, type ChainDecomposition } from '../math/DevelopableChain';
import { chainFixtures } from '../math/DevelopableChain.testutil';
import { pointOnBezier } from '../math/BezierMath';
import { loadDevelopedArcEvaluator } from './DevelopedArcCore';
import { buildDevelopableChain } from './DevelopableChainBuild';
import type { BezierCurve } from './EdgeCurve';
import { HalfEdgeMesh, type Face, type HalfEdge } from './HalfEdgeMesh';
import { validateMesh } from './MeshValidator';

function chainOf(pair: { railA: BezierCurve; railB: BezierCurve }): ChainDecomposition {
    const chain = decomposeRailPair(pair.railA, pair.railB);
    if (!chain.ok) throw new Error(`no chain: ${chain.reason}`);
    return chain;
}

function loop(face: Face): HalfEdge[] {
    const out: HalfEdge[] = [];
    for (let h = face.outerLoop; h; h = h.next) {
        out.push(h);
        if (h.next === face.outerLoop || out.length > 16) break;
    }
    return out;
}

const counts = (m: HalfEdgeMesh) => ({ V: m.vertices.size, E: m.halfEdges.size / 2, F: m.faces.size });

/** The edge two faces share, or null. */
function sharedEdge(f: Face, g: Face): HalfEdge | null {
    const hs = loop(f).filter((h) => h.twin?.face === g);
    return hs.length === 1 ? hs[0] : null;
}

/** An open strip with clean topology: χ = 1, the validator clean, neighbors sharing one straight ruling. */
function expectOpenStrip(mesh: HalfEdgeMesh, faces: Face[]): void {
    const { V, E, F } = counts(mesh);
    expect(V - E + F).toBe(1);
    expect(validateMesh(mesh)).toEqual([]);
    for (let i = 0; i + 1 < faces.length; i++) {
        const e = sharedEdge(faces[i], faces[i + 1]);
        expect(e, `faces ${i} and ${i + 1} share an edge`).not.toBeNull();
        expect(e!.curve.type).toBe('line');
    }
    // Saved and loaded, byte for byte.
    const saved = JSON.stringify(mesh.toJSON());
    const restored = new HalfEdgeMesh();
    restored.fromJSON(JSON.parse(saved));
    expect(JSON.stringify(restored.toJSON())).toBe(saved);
}

describe('buildDevelopableChain', () => {
    // A cone piece is a `trimmed-rail` face, whose evaluator is lazy.
    beforeAll(async () => { await loadDevelopedArcEvaluator(); });

    it('builds a cylinder then a cone, joined along the ruling at A(½)', () => {
        const pair = chainFixtures.cylinderThenCone();
        const chain = chainOf(pair);
        const mesh = new HalfEdgeMesh();
        const built = buildDevelopableChain(mesh, chain)!;
        expect(built.pieces).toBe(chain.pieces);
        expect(built.faces.map((f) => f.surface.kind)).toEqual(['developable-bezier', 'trimmed-rail']);
        expect([...mesh.faces.values()]).toEqual(built.faces);
        // Rail A is cut once, rail B not at all: 3 + 2 vertices; 3 rail edges and 3 rulings.
        expect(counts(mesh)).toEqual({ V: 5, E: 6, F: 2 });
        const shared = sharedEdge(built.faces[0], built.faces[1])!;
        const ends = [shared.twin!.vertex.position, shared.vertex.position].sort((a, b) => a.z - b.z);
        expect(ends[0].distanceTo(new Vector3(1, 1, 0))).toBeLessThan(1e-12);
        expect(ends[1].distanceTo(new Vector3(1, 1, 1))).toBe(0);
        // Each piece of rail A is its exact de Casteljau piece.
        const railAEdges = [...mesh.halfEdges.values()].filter(
            (e) => e.face && e.curve.type === 'bezier-cubic' && e.twin!.vertex.position.z === 0 && e.vertex.position.z === 0,
        );
        expect(railAEdges).toHaveLength(2);
        for (const e of railAEdges) {
            const c = e.curve as BezierCurve;
            const [a, b] = c.controls[0].x < 0.5 ? [0, 0.5] : [0.5, 1];
            for (const t of [0.2, 0.5, 0.9]) {
                expect(pointOnBezier(c, t).distanceTo(pointOnBezier(pair.railA, a + t * (b - a)))).toBeLessThan(1e-12);
            }
        }
        expectOpenStrip(mesh, built.faces);
    });

    it('builds a tangent-developable piece and a cone', () => {
        const mesh = new HalfEdgeMesh();
        const built = buildDevelopableChain(mesh, chainOf(chainFixtures.tangentThenCone()))!;
        expect(built.faces.map((f) => f.surface.kind)).toEqual(['tangent-developable', 'trimmed-rail']);
        expectOpenStrip(mesh, built.faces);
    });

    it('a pair developable as a whole is one strip: one face between the two whole rails', () => {
        const pair = chainFixtures.wholeCylinder();
        const chain = chainOf(pair);
        expect(chain.whole).toBe(true);
        const mesh = new HalfEdgeMesh();
        const built = buildDevelopableChain(mesh, chain)!;
        expect(built.faces).toHaveLength(1);
        expect(counts(mesh)).toEqual({ V: 4, E: 4, F: 1 });
        const [railA, , railBBack] = loop(built.faces[0]);
        expect((railA.curve as BezierCurve).controls).toEqual(pair.railA.controls);
        expect((railBBack.curve as BezierCurve).controls).toEqual(pair.railB.controls);
        expectOpenStrip(mesh, built.faces);
    });

    it('builds into a mesh that already holds geometry, leaving it alone', () => {
        const mesh = new HalfEdgeMesh();
        const v = mesh.addVertex(new Vector3(10, 10, 10));
        const wire = mesh.makeEdgeVertex(v, new Vector3(11, 10, 10)).edge;
        const built = buildDevelopableChain(mesh, chainOf(chainFixtures.cylinderThenCone()))!;
        expect(built.faces).toHaveLength(2);
        expect(mesh.halfEdges.get(wire.id)).toBe(wire);
        expect(wire.face).toBeNull();
        expect(counts(mesh)).toEqual({ V: 7, E: 7, F: 2 });
        expect(validateMesh(mesh)).toEqual([]);
    });

    it('a chain of no pieces builds nothing and returns null', () => {
        const mesh = new HalfEdgeMesh();
        expect(buildDevelopableChain(mesh, { ok: true, pieces: [], whole: false, worstResidual: 0 })).toBeNull();
        expect(counts(mesh)).toEqual({ V: 0, E: 0, F: 0 });
    });
});
