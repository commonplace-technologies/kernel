// Regression for docs/limitations/live/two-solids-touching-only-at-a-vertex-stay-apart.md (and the other ADR-110 phase 4 entries that name it, among them docs/limitations/retired/adr-110-cells-are-counted-not-named.md)
import { describe, it, expect, beforeAll } from 'vitest';
import { Matrix4, Vector3 } from '../../math/linear';
import { HalfEdgeMesh } from '../HalfEdgeMesh';
import { validateMesh, computeSignedVolume } from '../MeshValidator';
import { loadKernel } from '../../kernelLoad';
import { sketchDrawSegment } from '../../arrangement/ArrangementFaceSync';
import { meshDifference, meshUnion } from '../../bsp/MeshBoolean';
import { resolveDrawVertex } from '../../controller/DrawCommit';
import { addOrientedCuboidShell } from '../CuboidBuilder';
import { commitImprintImplOrNull, loadCommitImprint } from '../CommitImprintCore';
import { RADIAL_FRAMES, boxWithInnerWall } from '../RadialFixtures.testutil';
import { radialEdgeOpsOrNull } from '../RadialRingCore';

// ---------------------------------------------------------------------------
// ADR-110 phase 4 — what drawing a second use leaves (2026-10-15)
// ---------------------------------------------------------------------------
// The limitations list: the "ADR-110 phase 4" entries. The ADR's "Not decided here"
// list (cells, two solids touching at a vertex) and what phase 4 did not
// reach (a fin's edge lying on a face it meets at a corner; a wall closed
// only along edges that already have two faces). Two were closed the same
// day by the phase 4 follow-up: a Boolean whose result shares an edge
// between its own shells (decision), and the imprint of a fin where a
// Boolean cuts across it (Q6, ADR-108 D8). The two phase 4 left were
// closed the same day too (the wall; the fin's edge across a face).
describe('regression: ADR-110 phase 4 — what drawing a second use leaves', () => {
    const P = (x: number, y: number, z: number) => new Vector3(x, y, z);
    const box = (x0 = 0, y0 = 0) => {
        const m = new HalfEdgeMesh();
        addOrientedCuboidShell(m, [P(x0, y0, 0), P(x0 + 2, y0, 0), P(x0 + 2, y0 + 2, 0), P(x0, y0 + 2, 0)], 2);
        return m;
    };
    const line = (m: HalfEdgeMesh, a: Vector3, b: Vector3) => {
        const v1 = resolveDrawVertex(m, a);
        const v2 = resolveDrawVertex(m, b);
        if (v1 !== v2) sketchDrawSegment(m, v1, v2);
    };
    const polygon = (m: HalfEdgeMesh, ps: Vector3[]) => { for (let i = 0; i < ps.length; i++) line(m, ps[i], ps[(i + 1) % ps.length]); };
    const t = (20 * Math.PI) / 180;
    const fin = [P(2, 2, 0), P(2, 2, 2), P(2 + 1.2 * Math.sin(t), 2 - 1.2 * Math.cos(t), 2), P(2 + 1.2 * Math.sin(t), 2 - 1.2 * Math.cos(t), 0)];
    const stored = (m: HalfEdgeMesh) => [...m.halfEdges.values()].some((h) => h.radialNext);

    beforeAll(async () => {
        await loadKernel();
    }, 120_000);

    // Cells (ADR-110 "Not decided here"): ruled 2026-10-16 (derived, not an
    // entity) and answered by a Space over each cell. Kept as a pin.
    it('RETIRED 2026-10-24: cells: a wall across a box is counted as a second region (b₂ = 2) and the kernel names both (radialCells); a cell is not an entity (Spaces are placed over cells)', () => {
        const { mesh } = boxWithInnerWall(RADIAL_FRAMES['axis-aligned']);
        const c = radialEdgeOpsOrNull()!.radialCounts(mesh);
        expect({ b0: c.b0, b1: c.b1, b2: c.b2 }).toEqual({ b0: 1, b1: 0, b2: 2 });
        // Named: two cells, each a unit cube, each bounded by six face sides.
        const cells = radialEdgeOpsOrNull()!.radialCells(mesh)!;
        expect(cells.map((x) => [x.sides.length, +x.volume.toFixed(9)])).toEqual([[6, 1], [6, 1]]);
        // Not an entity: a cell id is none of the mesh's selectable ids.
        for (const x of cells) {
            expect(mesh.faces.has(x.id) || mesh.halfEdges.has(x.id) || mesh.vertices.has(x.id)).toBe(false);
        }
        // One volume, the box's: the wall is carried as a sheet (D7).
        expect(computeSignedVolume(mesh)).toBeCloseTo(2, 9);
        expect(validateMesh(mesh, '+1', { expectClosed: true, checkRadialRing: true, checkComplexCounts: true })).toEqual([]);
    });

    // A wall closed only along edges that already have two faces —
    // CLOSED 2026-10-15 (`SheetOnSharedEdge.dividesAFlatFace`): a loop of
    // shared edges in one plane, closed by a line drawn on a face, is a
    // face of its own (a new use of each edge).
    it('CLOSED 2026-10-15: a wall drawn across a box on its faces is made (F 11), joined on its four edges, two regions (b₂ = 2)', () => {
        const m = box();
        polygon(m, [P(1, 0, 0), P(1, 0, 2), P(1, 2, 2), P(1, 2, 0)]);
        expect(m.faces.size).toBe(11);
        expect(stored(m)).toBe(true);
        const c = radialEdgeOpsOrNull()!.radialCounts(m);
        expect({ V: c.V, E: c.E, F: c.F, chi: c.chi, b0: c.b0, b1: c.b1, b2: c.b2 })
            .toEqual({ V: 12, E: 20, F: 11, chi: 3, b0: 1, b1: 0, b2: 2 });
        expect(validateMesh(m, '+1', { expectClosed: true, checkRadialRing: true, checkComplexCounts: true })).toEqual([]);
    });

    // Two solids touching only at a vertex (ADR-034 property 4, kept; decision).
    it('a loop that meets a solid only at a corner stays lines (two fans meeting only at a vertex are not joined)', () => {
        const m = box();
        polygon(m, [P(2, 2, 2), P(3, 3, 3), P(2, 3, 3)]);
        expect(m.faces.size).toBe(6);
        expect(m.vertices.size).toBe(10);
        expect(stored(m)).toBe(false);
        expect(validateMesh(m, '+1')).toEqual([]);
    });

    // A Boolean whose result would share an edge between two of its shells
    // — CLOSED 2026-10-15 (the assembly gives each shell its own copy of
    // the edge's ends). Until 2026-12-19 the Boolean then joined the edge
    // as two uses; since then the two solids stay apart, sharing nothing
    // (ADR-110 as amended). The corner-only control stays refused (decision).
    it('CLOSED 2026-10-15: the union of two boxes that touch along an edge is two shells, each with its own copy of the edge', () => {
        const r = meshUnion(box(), box(2, 2));
        expect(r.ok).toBe(true);
        if (!r.ok) return;
        expect(stored(r.mesh)).toBe(false);
        expect(r.mesh.vertices.size).toBe(16);
        expect(validateMesh(r.mesh, '+1', { expectClosed: true, checkRadialRing: true, checkComplexCounts: true })).toEqual([]);
        expect(computeSignedVolume(r.mesh)).toBeCloseTo(16, 9);
    });

    it('control: two boxes touching at a corner only are still refused, typed, the operands untouched (decision)', () => {
        const a = box();
        const b = new HalfEdgeMesh();
        addOrientedCuboidShell(b, [P(2, 2, 2), P(4, 2, 2), P(4, 4, 2), P(2, 4, 2)], 2);
        const before = [JSON.stringify(a.toJSON()), JSON.stringify(b.toJSON())];
        const r = meshUnion(a, b);
        expect(r.ok).toBe(false);
        if (!r.ok) expect(r.reason).toBe('numerical-failure');
        expect([JSON.stringify(a.toJSON()), JSON.stringify(b.toJSON())]).toEqual(before);
    });

    // The imprint of a fin where a Boolean cuts across it (ADR-108 D8, Q6)
    // — CLOSED 2026-10-15 (`SheetImprint.carrySheetsOntoResult`).
    const cutter = () => {
        const c = new HalfEdgeMesh();
        addOrientedCuboidShell(c, [P(1.5, 1.5, 0.5), P(2.5, 1.5, 0.5), P(2.5, 2.5, 0.5), P(1.5, 2.5, 0.5)], 1);
        return c;
    };
    it('CLOSED 2026-10-15: a Boolean that cuts across a fin\'s edge imprints the fin and keeps it attached where the edge survives', async () => {
        await loadCommitImprint();
        const m = box();
        polygon(m, fin);
        const r = meshDifference(m, cutter());
        expect(r.ok && r.sheets).toEqual({ attached: 2, loose: 0 });
        if (!r.ok) return;
        // The fin is notched with the box (its piece inside the cutter goes).
        const sheet = [...r.mesh.faces.values()].filter((f) => r.mesh.getFaceEdges(f).some((h) => !h.twin!.face));
        expect(sheet).toHaveLength(1);
        expect(r.mesh.getFaceVertices(sheet[0])).toHaveLength(8);
        expect(validateMesh(r.mesh, '+1', { expectClosed: true, checkRadialRing: true, checkComplexCounts: true })).toEqual([]);
    });

    // A fin's edge lying on a face it meets at a corner (ADR-108 D8's
    // "two faces that share a vertex meet there already") — CLOSED
    // 2026-10-15 (`CommitImprint.landSheetEdges`). The fixture first
    // pinned here had the fin's top edge stopping INSIDE the top face,
    // which no imprint divides: a line stopping in a face is held as a
    // free edge lying on it, which the fin's edge already is. That case
    // is kept as the control. The case it stood for is a fin whose top
    // edge reaches across the top face: turned about the upright onto it,
    // the top face is divided and the edge so made takes the fin.
    const into = [P(2, 2, 0.5), P(2, 2, 2), P(2 - 1.2 * Math.sin(Math.PI / 3), 2 - 1.2 * Math.cos(Math.PI / 3), 2), P(2 - 1.2 * Math.sin(Math.PI / 3), 2 - 1.2 * Math.cos(Math.PI / 3), 0.5)];
    it('CLOSED 2026-10-15: a fin turned about the upright until its top edge lies across the top face divides the top face (F 8) and is joined there', async () => {
        await loadCommitImprint();
        const m = box();
        const t = (20 * Math.PI) / 180;
        const w = 2 / Math.sin(Math.PI / 3);
        polygon(m, [P(2, 2, 0.5), P(2, 2, 2), P(2 + w * Math.sin(t), 2 - w * Math.cos(t), 2), P(2 + 1.2 * Math.sin(t), 2 - 1.2 * Math.cos(t), 0.5)]);
        expect(m.faces.size).toBe(7);
        const before = m.toJSON();
        const turn = new Matrix4().makeTranslation(2, 2, 0).multiply(new Matrix4().makeRotationZ((-80 * Math.PI) / 180)).multiply(new Matrix4().makeTranslation(-2, -2, 0));
        for (const p of [P(2 + w * Math.sin(t), 2 - w * Math.cos(t), 2), P(2 + 1.2 * Math.sin(t), 2 - 1.2 * Math.cos(t), 0.5)]) {
            m.findVertexAt(p, 1e-9)!.position.applyMatrix4(turn);
        }
        m.fromJSON(m.toJSON());
        const impl = commitImprintImplOrNull()!;
        const report = impl.imprintCommitted(m, impl.subjectSince(m, before));
        expect(report).toMatchObject({ cutFaces: 1, joins: 1 });
        expect(m.faces.size).toBe(8);
        const c = radialEdgeOpsOrNull()!.radialCounts(m);
        expect({ V: c.V, E: c.E, F: c.F, chi: c.chi, b0: c.b0, b1: c.b1, b2: c.b2 })
            .toEqual({ V: 11, E: 17, F: 8, chi: 2, b0: 1, b1: 0, b2: 1 });
        expect(validateMesh(m, '+1', { expectClosed: true, checkRadialRing: true, checkComplexCounts: true })).toEqual([]);
    });

    it('control: a fin whose top edge stops inside the top face is joined on the upright, and the top face is not divided', async () => {
        await loadCommitImprint();
        const m = box();
        const before = m.toJSON();
        polygon(m, into);
        expect(stored(m)).toBe(true);
        const impl = commitImprintImplOrNull()!;
        const report = impl.imprintCommitted(m, impl.subjectSince(m, before));
        expect(report.cutFaces).toBe(0);
        expect(m.faces.size).toBe(7);
        expect(validateMesh(m, '+1', { expectClosed: true, checkRadialRing: true })).toEqual([]);
    });
});
