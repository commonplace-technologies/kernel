/**
 * The tip of a tongue no wider than the band of the corner the other solid
 * has there: cut off, its two sides one edge (`TongueTips.ts`).
 */
import { describe, expect, it } from 'vitest';
import { Vector3 } from '../math/linear';
import { addCuboidShell, addPolygonPrismShell } from './CuboidBuilder';
import { HalfEdgeMesh, type HalfEdge, type Vertex } from './HalfEdgeMesh';
import { validateMesh } from './MeshValidator';
import { setVertexTolerance } from './ToleranceOps';
import { cutTongueTips, foldStripsBeside } from './TongueTips';

const TOL = 1e-6;

/** A prism whose top is a tongue, `width` wide where its tip of `length` starts; the tip's two sides. */
function tongue(width: number, length: number): { mesh: HalfEdgeMesh; lonely: HalfEdge; paired: HalfEdge } {
    const mesh = new HalfEdgeMesh();
    addPolygonPrismShell(mesh, [[-0.05, 0], [0.05, 0], [width / 2, 0.8], [0, 0.8 + length], [-width / 2, 0.8]].map(([x, y]) => new Vector3(x, y, 0)), 1);
    const top = [...mesh.faces.values()].find((f) => mesh.getFaceVertices(f).every((v) => v.position.z === 1))!;
    const point = (v: Vertex) => v.position.y > 0.8 + length / 2;
    const loop = mesh.getFaceHalfEdges(top);
    return { mesh, lonely: loop.find((h) => point(h.vertex))!, paired: loop.find((h) => point(h.twin!.vertex))! };
}

/** A partnered seam of the other solid, ending at the one corner it has where the tip starts. */
function seamToCorner(tolerance = TOL): HalfEdge {
    const mesh = new HalfEdgeMesh();
    addCuboidShell(mesh, { min: new Vector3(0, 0.8, 1), max: new Vector3(1, 1.8, 2) });
    const seam = [...mesh.halfEdges.values()].find((h) => h.vertex.position.distanceTo(new Vector3(0, 0.8, 1)) === 0)!;
    setVertexTolerance(seam.vertex, tolerance);
    return seam;
}

describe('cutTongueTips', () => {
    it('cuts the tip off and leaves one edge', () => {
        const { mesh, lonely, paired } = tongue(TOL, 3 * TOL), before = [mesh.vertices.size, mesh.halfEdges.size];
        expect(cutTongueTips(mesh, [lonely], [paired], [seamToCorner()], TOL)).toBe(1);
        // The chord's two ends are one, and the tip's two sides.
        expect([mesh.vertices.size, mesh.halfEdges.size]).toEqual([before[0] - 1, before[1] - 2]);
        expect(mesh.faces.size).toBe(7);
        expect(mesh.halfEdges.get(paired.id)).toBe(paired);
        expect(validateMesh(mesh, undefined, { expectClosed: true })).toEqual([]);
    });

    it.each([['a tip wider than the band', 10 * TOL, 100 * TOL], ['one no longer than it is wide', TOL, TOL / 2]])('leaves %s', (_, width, length) => {
        const { mesh, lonely, paired } = tongue(width, length);
        expect(cutTongueTips(mesh, [lonely], [paired], [seamToCorner()], TOL)).toBe(0);
        expect(mesh.faces.size).toBe(7);
    });
});

describe('cutTongueTips at an exact corner', () => {
    it('leaves the tip', () => {
        const { mesh, lonely, paired } = tongue(TOL, 3 * TOL);
        expect(cutTongueTips(mesh, [lonely], [paired], [seamToCorner(0)], TOL)).toBe(0);
        expect(mesh.faces.size).toBe(7);
    });
});

describe('foldStripsBeside', () => {
    /**
     * A unit cube with a strip `width` wide across its top, both of its sides
     * split at x = 0.3 and 0.7 and the paired one in the middle too; and the
     * other solid's seam, one edge from x = 0.3 to 0.7.
     */
    const strip = (width: number) => {
        const mesh = new HalfEdgeMesh(), other = new HalfEdgeMesh();
        addCuboidShell(mesh, { min: new Vector3(0, 0, 0), max: new Vector3(1, 1, 1) });
        addCuboidShell(other, { min: new Vector3(0.3, 0.5, 1), max: new Vector3(0.7, 1, 2) });
        const edges = () => [...mesh.halfEdges.values()].filter((h) => h.twin);
        const splitAt = (p: Vector3): Vertex => mesh.splitEdge(edges().find((h) => {
            const from = h.twin!.vertex.position, along = h.vertex.position.clone().sub(from), t = p.clone().sub(from).dot(along) / along.lengthSq();
            return t > 0 && t < 1 && from.clone().addScaledVector(along, t).distanceTo(p) < TOL / 100;
        })!, p);
        const side = (y: number, at: number[]): HalfEdge[] => {
            const [from, to] = [0, 1].map((x) => splitAt(new Vector3(x, y, 1)));
            const top = [...mesh.faces.values()].find((f) => [from, to].every((v) => mesh.getFaceVertices(f).includes(v)))!;
            mesh.splitFace(top, from, to);
            const v = at.map((x) => splitAt(new Vector3(x, y, 1)));
            return v.slice(1).map((end, i) => edges().find((h) => h.vertex === end && h.twin!.vertex === v[i])!);
        };
        const paired = side(0.5 - width / 2, [0.3, 0.5, 0.7]), lonely = side(0.5 + width / 2, [0.3, 0.7]);
        const seam = [...other.halfEdges.values()].find((h) => [h.vertex, h.twin!.vertex].every((v) => v.position.y === 0.5 && v.position.z === 1))!;
        for (const v of [seam.vertex, seam.twin!.vertex]) setVertexTolerance(v, TOL);
        return { mesh, paired, lonely, seam };
    };

    it('makes the stretch the other solid has one edge for one edge, and leaves the strip on either side of it', () => {
        const { mesh, paired, lonely, seam } = strip(TOL), before = [mesh.faces.size, mesh.vertices.size];
        expect(foldStripsBeside(mesh, lonely, paired, [seam], TOL)).toBe(1);
        // The strip is two; the lonely side's two corners are the paired side's.
        expect([mesh.faces.size, mesh.vertices.size]).toEqual([before[0] + 1, before[1] - 2]);
        expect(paired.every((h) => mesh.halfEdges.get(h.id) === h && Math.abs(h.tol! - TOL) < TOL / 100)).toBe(true);
        expect(validateMesh(mesh, undefined, { expectClosed: true })).toEqual([]);
    });

    it('leaves a strip wider than the band', () => {
        const { mesh, paired, lonely, seam } = strip(10 * TOL), faces = mesh.faces.size;
        expect(foldStripsBeside(mesh, lonely, paired, [seam], TOL)).toBe(0);
        expect(mesh.faces.size).toBe(faces);
    });

    it('leaves a strip wider than the wall beyond it lets an edge stand off', () => {
        const wide = 1e-2, folded = strip(wide), kept = strip(wide);
        expect(foldStripsBeside(folded.mesh, folded.lonely, folded.paired, [folded.seam], wide)).toBe(1);
        const beyond = [kept.lonely[0], kept.lonely[0].twin!].map((h) => h.face!).find((f) => !kept.mesh.getFaceHalfEdges(f).includes(kept.paired[0]) && !kept.mesh.getFaceHalfEdges(f).includes(kept.paired[0].twin!))!;
        beyond.surface = { kind: 'trimmed-rail', sourceKind: 'ruled', rails: {
            railA: { type: 'segment', a: new Vector3(0, 0.505, 1), b: new Vector3(1, 0.505, 1) }, railB: { type: 'segment', a: new Vector3(0, 1, 1), b: new Vector3(1, 1, 1) },
        } };
        expect(foldStripsBeside(kept.mesh, kept.lonely, kept.paired, [kept.seam], wide)).toBe(0);
    });
});
