/**
 * The kernel's unfold read side (`Unfolding.ts`, `KernelQuery.develop` /
 * `KernelQuery.unfold`): pieces with provenance, folds with their signed
 * dihedral, typed refusals.
 */
import { beforeAll, describe, expect, it } from 'vitest';
import { Vector3 } from '../math/linear';
import { HalfEdgeMesh } from '../half-edge/HalfEdgeMesh';
import type { ArcCurve } from '../half-edge/EdgeCurve';
import { addPolygonPrismShell } from '../half-edge/CuboidBuilder';
import { kernelQuery, loadUnfolding, type PatternPiece, type Point2 } from '../half-edge/KernelQuery';
import { isDevelopable } from './Developability';
import { developFace, unfoldFaces } from './Unfolding';

beforeAll(async () => { await loadUnfolding(); });

function cube(): HalfEdgeMesh {
    const mesh = new HalfEdgeMesh();
    addPolygonPrismShell(mesh, [new Vector3(0, 0, 0), new Vector3(1, 0, 0), new Vector3(1, 1, 0), new Vector3(0, 1, 0)], 1);
    return mesh;
}

/** A half cylinder of radius 1 and height 2: a semicircular digon pushed up. */
function halfCylinder(): HalfEdgeMesh {
    const mesh = new HalfEdgeMesh();
    const v1 = mesh.addVertex(new Vector3(-1, 0, 0));
    const v2 = mesh.addVertex(new Vector3(1, 0, 0));
    mesh.makeFaceEdge(v1, v2);
    const arc: ArcCurve = {
        type: 'arc', center: new Vector3(0, 0, 0), normal: new Vector3(0, 0, 1), radius: 1,
        startAngle: Math.PI, sweepAngle: -Math.PI, refAxis: new Vector3(1, 0, 0),
    };
    mesh.makeArcEdge(v1, v2, arc, false, true);
    const digon = [...mesh.faces.values()].find((f) => mesh.getFaceHalfEdges(f).length === 2)!;
    mesh.extrudeFace(digon, 2);
    return mesh;
}

function twistedQuad(): HalfEdgeMesh {
    const mesh = new HalfEdgeMesh();
    const vs = [new Vector3(0, 0, 0), new Vector3(4, 0, 0), new Vector3(4, 4, 2), new Vector3(0, 4, 0)].map((p) => mesh.addVertex(p));
    for (let i = 0; i < 4; i++) mesh.makeFaceEdge(vs[i], vs[(i + 1) % 4]);
    return mesh;
}

const length = (path: readonly Point2[]) =>
    path.slice(1).reduce((s, p, i) => s + Math.hypot(p[0] - path[i][0], p[1] - path[i][1]), 0);

const area = (ring: readonly Point2[]) =>
    Math.abs(ring.reduce((s, p, i) => {
        const q = ring[(i + 1) % ring.length];
        return s + p[0] * q[1] - q[0] * p[1];
    }, 0)) / 2;

describe('Unfolding — nets with provenance', () => {
    it('a cube unfolds to one island of six exact pieces, five folds of +90° and the rest cuts', () => {
        const mesh = cube();
        const pattern = unfoldFaces(mesh);
        expect(pattern.refused).toEqual([]);
        expect(pattern.islands).toHaveLength(1);
        const pieces = pattern.islands[0].pieces;
        expect(pieces).toHaveLength(6);
        for (const p of pieces) {
            expect(p.method).toBe('planar');
            expect(p.exact).toBe(true);
            expect(p.strain).toBe(0);
            expect(area(p.loops[0])).toBeCloseTo(1, 12);
            expect(p.edges).toHaveLength(4);
            for (const e of p.edges) expect(length(e.path)).toBeCloseTo(1, 12);
        }
        const edges = pieces.flatMap((p) => p.edges);
        const folds = edges.filter((e) => e.role === 'fold');
        // A spanning tree of six faces has five hinges, each seen from both faces.
        expect(folds).toHaveLength(10);
        expect(edges.filter((e) => e.role === 'cut')).toHaveLength(14);
        // A convex box seen from outside: every fold a mountain of 90°.
        for (const f of folds) expect(f.foldDegrees).toBeCloseTo(90, 9);
        // Every edge names the one face across it.
        for (const e of edges) expect(e.mateFaceIds).toHaveLength(1);
        // A fold's two records sit on the same segment of the page.
        for (const f of folds) {
            const twin = mesh.halfEdges.get(f.halfEdgeId)!.twin!;
            const other = folds.find((g) => g.halfEdgeId === twin.id)!;
            expect(other).toBeDefined();
            const [a, b] = f.path;
            const [c, d] = other.path;
            expect(Math.hypot(a[0] - d[0], a[1] - d[1])).toBeLessThan(1e-12);
            expect(Math.hypot(b[0] - c[0], b[1] - c[1])).toBeLessThan(1e-12);
        }
    });

    it('a scored sheet unfolds whole: an edge that closes a loop of hinges is a fold, not a cut', () => {
        // A square scored corner to corner both ways, folded 90° along one
        // diagonal. Four pieces hinge on three creases; the fourth closes
        // the loop round the center and must not be cut on the page.
        const mesh = new HalfEdgeMesh();
        const c = [[-1, -1], [1, -1], [1, 1], [-1, 1]].map(([x, y]) => mesh.addVertex(new Vector3(x, y, 0)));
        const o = mesh.addVertex(new Vector3(0, 0, 0));
        for (let i = 0; i < 4; i++) mesh.makeFaceEdge(c[i], c[(i + 1) % 4]);
        mesh.makeFaceEdge(c[0], o);
        mesh.makeFaceEdge(o, c[2]);
        mesh.makeFaceEdge(c[1], o);
        mesh.makeFaceEdge(o, c[3]);
        c[1].position.set(0, 0, Math.SQRT2);
        const pattern = unfoldFaces(mesh);
        expect(pattern.islands).toHaveLength(1);
        const edges = pattern.islands[0].pieces.flatMap((p) => p.edges);
        // Only the outline is cut; all four creases fold, each seen from both sides.
        expect(edges.filter((e) => e.role === 'cut')).toHaveLength(4);
        for (const e of edges.filter((x) => x.role === 'cut')) expect(e.mateFaceIds).toHaveLength(0);
        const folds = edges.filter((e) => e.role === 'fold');
        expect(folds).toHaveLength(8);
        const turned = folds.filter((f) => Math.abs(f.foldDegrees ?? 0) > 1e-6);
        expect(turned).toHaveLength(4);
        for (const f of turned) expect(Math.abs(f.foldDegrees!)).toBeCloseTo(90, 9);
        for (const f of folds.filter((g) => !turned.includes(g))) expect(f.foldDegrees).toBeCloseTo(0, 9);
    });

    it('`connect: false` gives one island per face, every edge a cut', () => {
        const pattern = unfoldFaces(cube(), undefined, { connect: false });
        expect(pattern.islands).toHaveLength(6);
        for (const e of pattern.islands.flatMap((i) => i.pieces).flatMap((p) => p.edges)) {
            expect(e.role).toBe('cut');
            expect(e.foldDegrees).toBeUndefined();
        }
    });

    it('a half cylinder\'s wall develops exactly: its arcs are π long on the page', () => {
        const mesh = halfCylinder();
        const band = [...mesh.faces.values()].find((f) => f.surface.kind !== 'planar' && isDevelopable(f)
            && mesh.getFaceEdges(f).some((h) => h.curve.type === 'arc'))!;
        const r = developFace(mesh, band.id);
        expect(r.ok).toBe(true);
        const piece = (r as { piece: PatternPiece }).piece;
        expect(piece.method).toBe('developed');
        expect(piece.exact).toBe(true);
        const arcs = piece.edges.filter((e) => mesh.halfEdges.get(e.halfEdgeId)!.curve.type === 'arc');
        expect(arcs).toHaveLength(2);
        // Within the pattern's 1 mm chord budget.
        for (const e of arcs) expect(Math.abs(length(e.path) - Math.PI)).toBeLessThan(2e-3);
        const lines = piece.edges.filter((e) => mesh.halfEdges.get(e.halfEdgeId)!.curve.type === 'line');
        for (const e of lines) expect(length(e.path)).toBeCloseTo(2, 9);
        expect(area(piece.loops[0])).toBeCloseTo(2 * Math.PI, 2);
    });

    it('a twisted quad is refused `not-exact` when only exact pieces are asked, and split into strips otherwise', () => {
        const mesh = twistedQuad();
        const face = [...mesh.faces.values()][0];
        const exact = developFace(mesh, face.id, { exactOnly: true });
        expect(exact.ok).toBe(false);
        expect((exact as { refusal: { code: string } }).refusal.code).toBe('not-exact');
        const strips = developFace(mesh, face.id);
        expect(strips.ok).toBe(true);
        const piece = (strips as { piece: PatternPiece }).piece;
        expect(piece.method).toBe('strips');
        expect(piece.exact).toBe(false);
        expect(piece.strain).toBeGreaterThan(0);
        expect(piece.scores.length).toBeGreaterThan(0);
    });

    it('an unknown face is refused by name', () => {
        const r = developFace(cube(), 'no-such-face');
        expect(r).toEqual({ ok: false, refusal: { faceId: 'no-such-face', code: 'unknown-face', message: expect.any(String) } });
    });

    it('KernelQuery answers once the module is loaded', () => {
        const mesh = cube();
        const q = kernelQuery(mesh)!;
        const pattern = q.unfold();
        expect(pattern?.islands).toHaveLength(1);
        const first = q.faceIds()[0];
        expect(q.develop(first)?.ok).toBe(true);
    });
});
