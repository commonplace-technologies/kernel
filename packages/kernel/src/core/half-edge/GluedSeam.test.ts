import { describe, expect, it, beforeAll } from 'vitest';
import { loadKernel, paperModel, unfold, validate } from '../../kernel';
import { Matrix4, Vector3 } from '../math/linear';
import { gluedSheetDocument, liftedBendSheet } from './GluedSeam.testutil';
import type { HalfEdgeMesh } from './HalfEdgeMesh';
import { scaleTolerances } from './EntityTolerance';
import { splitEdge } from './MeshSplitEdge';
import { vertexGlueGap } from './GluedSeam';
import { kernelQuery } from './KernelQuery';
import { loadMesh, saveMesh } from './MeshDocument';

const load = (doc: object): HalfEdgeMesh => {
    const r = loadMesh(doc as never);
    if (!r.ok) throw new Error(r.error.message);
    return r.mesh;
};
const messages = (m: HalfEdgeMesh) => validate(m).problems.map((p) => p.message);
/** The flat face's seam half-edges, in its loop order. */
const seamHalves = (m: HalfEdgeMesh) => [...m.halfEdges.values()].filter((h) => h.face?.id === 'f0' && h.twin?.face?.id === 'f1');

beforeAll(async () => { await loadKernel(); });

describe('glued seams (ADR-308): validation', () => {
    // The seam's corners sit halfway between the plane and a cylinder lifted 0.01 off it.
    const { points, faces } = liftedBendSheet(0.01, 4);

    it('a seam whose two sides are 0.01 apart is invalid unglued, and valid glued at 0.02', () => {
        expect(messages(load(gluedSheetDocument(points, faces)))).toContainEqual(expect.stringContaining("off the face's surface"));
        expect(messages(load(gluedSheetDocument(points, faces, 0.02)))).toEqual([]);
    });

    it('a gap smaller than the seam misses is refused by rule 42 and by the faces\' own rules', () => {
        const found = messages(load(gluedSheetDocument(points, faces, 0.004)));
        expect(found).toContainEqual(expect.stringMatching(/\[rule42\] glued seam: its two sides are 5\.00e-3 apart/));
        expect(found).toContainEqual(expect.stringContaining("off the face's surface"));
    });

    it('a gap that differs between the halves, is over the cap, or has no face across is refused', () => {
        const doc = gluedSheetDocument(points, faces, 0.02) as { mesh: { halfEdges: { id: string; twin?: string; face?: string; glued?: { gap: number } }[] } };
        const hs = doc.mesh.halfEdges;
        const seam = hs.find((h) => h.glued)!;
        const twin = hs.find((h) => h.id === seam.twin)!;
        twin.glued = { gap: 0.03 };
        expect(messages(load(doc))).toContainEqual(expect.stringContaining('[rule42] glued seam: its gap 0.02 differs'));
        seam.glued = twin.glued = { gap: 0.5 };
        expect(messages(load(doc))).toContainEqual(expect.stringContaining('is over the cap'));
        seam.glued = twin.glued = { gap: 0.02 };
        const border = hs.find((h) => !h.face)!;
        const inside = hs.find((h) => h.id === border.twin)!;
        border.glued = inside.glued = { gap: 0.02 };
        expect(messages(load(doc))).toContainEqual(expect.stringContaining('has no face on one side'));
    });

    it('an exact sheet glued at a gap stays valid, and a vertex reads its edges\' gap', () => {
        const exact = liftedBendSheet(0, 4);
        const m = load(gluedSheetDocument(exact.points, exact.faces, 0.001));
        expect(messages(m)).toEqual([]);
        const seamCorner = seamHalves(m)[0].vertex;
        expect(vertexGlueGap(seamCorner)).toBe(0.001);
        expect(vertexGlueGap(m.vertices.get('v0')!)).toBe(0);
    });
});

describe('glued seams (ADR-308): the record', () => {
    const { points, faces } = liftedBendSheet(0.01, 4);

    it('saves and loads with each side keeping its own curve', () => {
        const doc = gluedSheetDocument(points, faces, 0.02);
        const m = load(doc);
        for (const h of seamHalves(m)) {
            expect(h.glued).toBe(0.02);
            expect(h.twin!.glued).toBe(0.02);
            // The flat side keeps its straight edge; the curved side its row on the cylinder.
            expect(h.curve.type).toBe('line');
            expect(h.twin!.curve.type).toBe('trim-rim');
        }
        const again = saveMesh(m);
        expect(saveMesh(load(again))).toEqual(again);
        const saved = (again as unknown as { mesh: { halfEdges: { glued?: unknown }[] } }).mesh.halfEdges.filter((h) => h.glued);
        expect(saved).toHaveLength(8);
        expect(saved[0].glued).toEqual({ gap: 0.02 });
    });

    it('is read by kernelQuery, kept by an edge split and scaled with the model', () => {
        const m = load(gluedSheetDocument(points, faces, 0.02));
        const h = seamHalves(m)[0];
        expect(kernelQuery(m).edge(h.id)?.glued).toEqual({ gap: 0.02 });
        const mid = new Vector3().addVectors(h.vertex.position, h.twin!.vertex.position).multiplyScalar(0.5);
        const v = splitEdge(m, h, mid);
        expect(vertexGlueGap(v)).toBe(0.02);
        scaleTolerances(m, new Matrix4().makeScale(2, 2, 2));
        for (const x of m.halfEdges.values()) if (x.glued !== undefined) expect(x.glued).toBeCloseTo(0.04, 12);
        // A rigid motion leaves it bit for bit.
        scaleTolerances(m, new Matrix4().makeRotationZ(0.3));
        for (const x of m.halfEdges.values()) if (x.glued !== undefined) expect(x.glued).toBeCloseTo(0.04, 12);
    });

    it('an unglued document saves no glued key', () => {
        const exact = liftedBendSheet(0, 1);
        const saved = saveMesh(load(gluedSheetDocument(exact.points, exact.faces))) as unknown as { mesh: { halfEdges: object[] } };
        expect(saved.mesh.halfEdges.some((h) => 'glued' in h)).toBe(false);
    });
});

describe('glued seams (ADR-308): unfold and paper models', () => {
    it('unfold hinges an exact seam but always cuts a glued one', () => {
        const exact = liftedBendSheet(0, 4);
        const hinged = unfold(load(gluedSheetDocument(exact.points, exact.faces)), undefined, { exactOnly: true });
        expect(hinged.islands).toHaveLength(1);
        const cut = unfold(load(gluedSheetDocument(exact.points, exact.faces, 0.001)), undefined, { exactOnly: true });
        expect(cut.refused).toEqual([]);
        expect(cut.islands).toHaveLength(2);
    });

    it('lays a flat face flat exactly when its glued corners stand off its plane within the gap', () => {
        // The seam's corners zigzag 0.04 up and down about their line, so the flat face is not flat past its
        // planar band; each corner is still within the gap of both faces' surfaces.
        const { points, faces } = liftedBendSheet(0.09, 4);
        for (let k = 0; k <= 4; k++) points[2 + k] = [points[2 + k][0], points[2 + k][1], points[2 + k][2] + (k % 2 ? 0.04 : -0.04)];
        const sheet = load(gluedSheetDocument(points, faces, 0.18));
        expect(messages(sheet)).toEqual([]);
        const net = unfold(sheet, undefined, { exactOnly: true });
        expect(net.refused).toEqual([]);
        expect(net.islands).toHaveLength(2);
    });

    it('a paper model numbers a run of glued edges as one seam, with both sides\' flat lengths', () => {
        const { points, faces } = liftedBendSheet(0.01, 4);
        const model = paperModel(load(gluedSheetDocument(points, faces, 0.02)));
        const glued = model.numbering.seams.filter((s) => s.glued);
        expect(glued).toHaveLength(1);
        const [seam] = glued;
        expect(seam.run?.[0]).toHaveLength(4);
        expect(seam.run?.[1]).toHaveLength(4);
        expect(seam.glued!.gap).toBe(0.02);
        // The flat side is the straight seam, 1 long; the curved side's row is as long.
        expect(seam.glued!.lengths[0]).toBeCloseTo(1, 9);
        expect(seam.glued!.lengths[1]).toBeCloseTo(1, 9);
        expect(seam.straight).toBe(true);
        // One number on each side of the run.
        const ids = model.pages.flatMap((p) => p.texts.filter((t) => t.kind === 'edge-id').map((t) => t.text));
        expect(ids.filter((t) => t === String(seam.id))).toHaveLength(2);
        // One flap along the whole run.
        const flaps = model.flaps.flaps.filter((f) => f.seamKey === seam.key);
        expect(flaps).toHaveLength(1);
    });
});
