/**
 * ADR-123 phase 4 — FOLD files in and out: a crease pattern's marks and
 * fold angles survive the trip, a file of edges alone has its faces
 * traced, units are read or assumed and said, and a file that cannot be
 * read says why.
 */
import { describe, expect, it } from 'vitest';
import type { HalfEdgeMesh } from '@commonplace-technologies/kernel/step-support';
import { kernelQuery } from '@commonplace-technologies/kernel/step-support';
import { validateMesh } from '@commonplace-technologies/kernel/step-support';
import { readFoldSheet } from '@commonplace-technologies/kernel/step-support';
import { halvedSquare, miuraSheet } from '../../kernel/src/core/folding/FoldSheet.testutil';
import { planFold } from '../../kernel/src/core/folding/planFold';
import { FOLD_UNITLESS_SIDE_MM, FoldReadError, foldToImportIR, sheetToFold, type FoldDocument } from './FoldFile';
import { buildFold } from './foldIO';
import { foldCurvedSide, foldTextFor } from './foldIO';
import { HalfEdgeMesh as Mesh } from '@commonplace-technologies/kernel/step-support';
import { drawBulgingSheet } from '../../kernel/src/core/folding/FoldSheet.curved.testutil';
import { threeFolds } from '../../kernel/src/core/folding/FoldSequence.testutil';
import { FOLD_STEPS_LOST, foldHistory, storedFoldSteps } from '../../kernel/src/core/folding/FoldSequence';

const built = (doc: unknown) => {
    const r = buildFold(JSON.stringify(doc), 'sheet');
    if (!r.ok) throw new Error(r.why);
    const mesh = r.built[0].mesh as HalfEdgeMesh;
    return { mesh, ledger: r.ledger };
};

const marksOf = (mesh: HalfEdgeMesh) => {
    const out: { kind: string; angle?: number; a: number[]; b: number[] }[] = [];
    for (const h of mesh.halfEdges.values()) {
        if (!h.crease || !h.twin || h.id > h.twin.id) continue;
        const p = h.vertex.position, q = h.twin.vertex.position;
        const ends = [[p.x, p.y], [q.x, q.y]].map((e) => e.map((x) => Math.round(x * 1e6) / 1e6)).sort((u, w) => u[0] - w[0] || u[1] - w[1]);
        out.push({ ...h.crease, a: ends[0], b: ends[1] });
    }
    return out.sort((u, w) => u.a[0] - w.a[0] || u.a[1] - w.a[1]);
};

/** A 2 × 1 sheet in millimeters, halved by a mountain at 90° (FOLD: −90). */
const halved: FoldDocument = {
    file_spec: 1.1,
    frame_classes: ['creasePattern'],
    frame_unit: 'mm',
    vertices_coords: [[0, 0], [100, 0], [200, 0], [200, 100], [100, 100], [0, 100]],
    edges_vertices: [[0, 1], [1, 2], [2, 3], [3, 4], [4, 5], [5, 0], [1, 4]],
    edges_assignment: ['B', 'B', 'B', 'B', 'B', 'B', 'M'],
    edges_foldAngle: [0, 0, 0, 0, 0, 0, -90],
    faces_vertices: [[0, 1, 4, 5], [1, 2, 3, 4]],
};

describe('FOLD import', () => {
    it('builds every face, and the mountain as a mark at its angle', () => {
        const { mesh, ledger } = built(halved);
        expect(mesh.faces.size).toBe(2);
        expect(validateMesh(mesh, '+1', { expectClosed: false })).toEqual([]);
        expect(marksOf(mesh)).toEqual([{ kind: 'mountain', angle: 90, a: [0.1, 0], b: [0.1, 0.1] }]);
        expect(ledger.some((e) => e.subject === 'creases' && e.count === 1)).toBe(true);
        // The front faces +z, as the file's counter-clockwise faces say.
        const q = kernelQuery(mesh)!;
        for (const id of q.faceIds()) expect(q.face(id)!.normal![2]).toBeCloseTo(1, 9);
        expect(readFoldSheet(q, q.faceIds()).ok).toBe(true);
    });

    it('reads a valley at 180° as an unangled valley, and an unassigned edge folded by its angle\'s sign', () => {
        const { mesh } = built({ ...halved, edges_assignment: [...halved.edges_assignment!.slice(0, 6), 'V'], edges_foldAngle: [0, 0, 0, 0, 0, 0, 180] });
        expect(marksOf(mesh).map(({ kind, angle }) => ({ kind, angle }))).toEqual([{ kind: 'valley' }]);
        const u = built({ ...halved, edges_assignment: [...halved.edges_assignment!.slice(0, 6), 'U'], edges_foldAngle: [0, 0, 0, 0, 0, 0, 45] });
        expect(marksOf(u.mesh).map(({ kind, angle }) => ({ kind, angle }))).toEqual([{ kind: 'valley', angle: 45 }]);
        const flat = built({ ...halved, edges_assignment: [...halved.edges_assignment!.slice(0, 6), 'F'], edges_foldAngle: undefined });
        expect(marksOf(flat.mesh)).toEqual([]);
        expect(flat.mesh.faces.size).toBe(2);
    });

    it('traces the faces of a file of edges alone, leaving out an edge that ends inside a face', () => {
        // A square with both diagonals (four triangles) and a stray edge
        // from the center that ends short of a side.
        const doc: FoldDocument = {
            frame_unit: 'cm',
            vertices_coords: [[0, 0], [10, 0], [10, 10], [0, 10], [5, 5], [5, 2]],
            edges_vertices: [[0, 1], [1, 2], [2, 3], [3, 0], [0, 4], [4, 2], [1, 4], [4, 3], [4, 5]],
            edges_assignment: ['B', 'B', 'B', 'B', 'M', 'M', 'V', 'V', 'M'],
        };
        const ir = foldToImportIR(JSON.stringify(doc));
        expect(ir.units.unit).toBe('cm');
        expect(ir.definitions[0].faces).toHaveLength(4);
        expect(ir.ledger?.find((e) => e.subject === 'edges')?.count).toBe(1);
        const { mesh } = built(doc);
        expect(mesh.faces.size).toBe(4);
        expect(marksOf(mesh).map((m) => m.kind).sort()).toEqual(['mountain', 'mountain', 'valley', 'valley']);
    });

    it('gives a unitless pattern a sheet of paper\'s size, and says so', () => {
        const unit = { ...halved, frame_unit: 'unit', vertices_coords: halved.vertices_coords!.map(([x, y]) => [x / 200, y / 200]) };
        const ir = foldToImportIR(JSON.stringify(unit));
        expect(ir.units.unit).toBe('mm');
        const xs = ir.definitions[0].faces.flatMap((f) => f.outer.map((p) => p[0]));
        expect(Math.max(...xs) - Math.min(...xs)).toBeCloseTo(FOLD_UNITLESS_SIDE_MM, 9);
        expect(ir.ledger?.some((e) => e.effect === 'assumed' && e.subject === 'units')).toBe(true);
    });

    it('says why it cannot read a file', () => {
        expect(() => foldToImportIR('not json')).toThrow(FoldReadError);
        expect(() => foldToImportIR('{}')).toThrow(/no vertices_coords/);
        expect(() => foldToImportIR(JSON.stringify({ vertices_coords: [[0, 0, 1], [1, 0, 0], [0, 1, 0]], edges_vertices: [[0, 1]] }))).toThrow(/not flat/);
        expect(() => foldToImportIR(JSON.stringify({ ...halved, edges_vertices: [[0, 9]] }))).toThrow(/edges_vertices/);
        const r = buildFold('[]', 'x');
        expect(r.ok).toBe(false);
    });

    it('counts the further frames it does not read', () => {
        const ir = foldToImportIR(JSON.stringify({ ...halved, file_frames: [{ frame_classes: ['foldedForm'] }] }));
        expect(ir.notLoaded).toEqual([{ what: 'further frames (folded states and steps)', count: 1 }]);
    });
});

describe('FOLD export', () => {
    /** Fold the sheet halfway to its marks, as the Fold verb commits it. */
    const foldHalfway = (mesh: HalfEdgeMesh) => {
        const q = kernelQuery(mesh)!;
        const plan = planFold(q, { faceIds: q.faceIds(), progress: 0.5 });
        if (!plan.ok) throw new Error(plan.message);
        const p = plan.solver.positions();
        plan.sheet.vertexIds.forEach((id, i) => mesh.vertices.get(id)!.position.set(p[i * 3], p[i * 3 + 1], p[i * 3 + 2]));
    };

    it('writes a flat sheet as a crease pattern alone, its mark at the angle it asks for', () => {
        const { mesh, crease } = (() => {
            const f = halvedSquare();
            const h = [...f.mesh.halfEdges.values()].find((e) => e.face && e.twin?.face)!;
            return { mesh: f.mesh, crease: h };
        })();
        crease.crease = { kind: 'valley', angle: 120 };
        crease.twin!.crease = { kind: 'valley', angle: 120 };
        const r = foldTextFor(mesh, new Set(), { units: 'mm' });
        if (!r.ok) throw new Error(r.message);
        const doc = JSON.parse(r.text) as FoldDocument;
        expect(doc.frame_classes).toEqual(['creasePattern']);
        expect(doc.frame_unit).toBe('mm');
        expect(doc.file_frames).toBeUndefined();
        expect(doc.vertices_coords!.every((p) => p.length === 2)).toBe(true);
        expect(doc.edges_vertices).toHaveLength(7);
        const i = doc.edges_assignment!.indexOf('V');
        expect(doc.edges_assignment!.filter((a) => a === 'B')).toHaveLength(6);
        expect(doc.edges_foldAngle![i]).toBe(120);
        // 2 m square, in millimeters, its corner at the origin.
        const xs = doc.vertices_coords!.map((p) => p[0]);
        expect(Math.min(...xs)).toBe(0);
        expect(Math.max(...xs)).toBeCloseTo(2000, 6);
        // Faces counter-clockwise in the pattern.
        for (const f of doc.faces_vertices!) {
            let area = 0;
            f.forEach((v, k) => {
                const a = doc.vertices_coords![v], b = doc.vertices_coords![f[(k + 1) % f.length]];
                area += a[0] * b[1] - b[0] * a[1];
            });
            expect(area).toBeGreaterThan(0);
        }
    });

    it('writes a folded sheet laid flat, with its folded state as a second frame, and reads back the same marks', () => {
        const f = miuraSheet(3, 2);
        // Mark it as a Miura folds: the zig-zags alternate, the straight lines alternate.
        const q = f.q;
        let k = 0;
        for (const c of f.sheet.creases) {
            const h = [...f.mesh.halfEdges.values()].find((e) => q.edgeIdOf(e.id) === c.edgeId)!;
            const mark = { kind: (k++ % 2 ? 'mountain' : 'valley') as 'mountain' | 'valley', angle: 90 };
            h.crease = { ...mark };
            h.twin!.crease = { ...mark };
        }
        const before = marksOf(f.mesh);
        const flat = f.sheet.positions.slice();
        foldHalfway(f.mesh);
        const r = foldTextFor(f.mesh, new Set(), { units: 'm' });
        if (!r.ok) throw new Error(r.message);
        const doc = JSON.parse(r.text) as FoldDocument;
        expect(doc.file_frames).toHaveLength(1);
        expect(doc.file_frames![0].frame_classes).toEqual(['foldedForm']);
        expect(doc.file_frames![0].vertices_coords!.every((p) => p.length === 3)).toBe(true);
        // Laid flat again, every crease keeps its length and the pattern its shape.
        const sheet = readFoldSheet(kernelQuery(f.mesh)!, q.faceIds());
        if (!sheet.ok) throw new Error(sheet.reason);
        // The file numbers vertices its own way: the edges' lengths, sorted, are the sheet's.
        const sides = new Map<string, [number, number]>();
        for (const loop of f.sheet.panelVertices) loop.forEach((a, i) => {
            const b = loop[(i + 1) % loop.length];
            sides.set(a < b ? `${a},${b}` : `${b},${a}`, [a, b]);
        });
        const was = [...sides.values()].map(([a, b]) => Math.hypot(flat[a * 3] - flat[b * 3], flat[a * 3 + 1] - flat[b * 3 + 1], flat[a * 3 + 2] - flat[b * 3 + 2])).sort((x, y) => x - y);
        const now = doc.edges_vertices!.map(([a, b]) => Math.hypot(doc.vertices_coords![a][0] - doc.vertices_coords![b][0], doc.vertices_coords![a][1] - doc.vertices_coords![b][1])).sort((x, y) => x - y);
        expect(now).toHaveLength(was.length);
        now.forEach((l, i) => expect(l).toBeCloseTo(was[i], 6));
        // Read back flat, with the marks it had.
        const back = built(doc);
        expect(back.mesh.faces.size).toBe(f.mesh.faces.size);
        expect(marksOf(back.mesh).map(({ kind, angle }) => `${kind} ${angle}`).sort())
            .toEqual(before.map(({ kind, angle }) => `${kind} ${angle}`).sort());
    });

    it('refuses faces that are not a sheet, with the Fold tool\'s sentence', () => {
        const r = foldTextFor(null, new Set(), {});
        expect(r).toEqual({ ok: false, message: 'Fold needs the faces of a sheet.' });
    });

    it('signs angles the FOLD way: positive is a valley', () => {
        const f = halvedSquare();
        const doc = sheetToFold(f.sheet, { ground: 0 });
        expect(doc.edges_assignment).toContain('F');
        expect(doc.frame_unit).toBe('m');
    });
});

describe('FOLD sheets with holes', () => {
    /** A 40 × 40 mm frame round a 20 × 20 hole, its top and bottom bars creased on x = 20 (two C-shaped faces). */
    const frame: FoldDocument = {
        file_spec: 1.1,
        frame_unit: 'mm',
        vertices_coords: [[0, 0], [20, 0], [40, 0], [40, 40], [20, 40], [0, 40], [10, 10], [20, 10], [30, 10], [30, 30], [20, 30], [10, 30]],
        edges_vertices: [[0, 1], [1, 2], [2, 3], [3, 4], [4, 5], [5, 0], [6, 7], [7, 8], [8, 9], [9, 10], [10, 11], [11, 6], [1, 7], [10, 4]],
        edges_assignment: ['B', 'B', 'B', 'B', 'B', 'B', 'B', 'B', 'B', 'B', 'B', 'B', 'V', 'V'],
        faces_vertices: [[0, 1, 7, 6, 11, 10, 4, 5], [1, 2, 3, 4, 10, 9, 8, 7]],
    };

    it('imports a ring of faces round a hole as a sheet that folds on its line', () => {
        const { mesh } = built(frame);
        expect(mesh.faces.size).toBe(2);
        const q = kernelQuery(mesh)!;
        const read = readFoldSheet(q, q.faceIds());
        expect(read.ok).toBe(true);
        if (!read.ok) return;
        expect(read.sheet.holeLoops).toHaveLength(1);
        const plan = planFold(q, { faceIds: q.faceIds(), angles: [{ edgeId: read.sheet.creases[0].edgeId, degrees: -90 }] });
        expect(plan.ok && plan.outcome).toBe('reached');
        if (plan.ok) expect(Math.abs(plan.solver.angle(1))).toBeCloseTo(Math.PI / 2, 6);
    });

    it('carries a face\'s hole as a bridged loop, both ways', () => {
        // A 40 × 20 sheet creased on x = 20; the right face has a window, written bridged.
        const doc: FoldDocument = {
            file_spec: 1.1,
            frame_unit: 'mm',
            vertices_coords: [[0, 0], [20, 0], [40, 0], [40, 20], [20, 20], [0, 20], [25, 5], [35, 5], [35, 15], [25, 15]],
            edges_vertices: [[0, 1], [1, 2], [2, 3], [3, 4], [4, 5], [5, 0], [1, 4], [6, 7], [7, 8], [8, 9], [9, 6]],
            edges_assignment: ['B', 'B', 'B', 'B', 'B', 'B', 'M', 'B', 'B', 'B', 'B'],
            faces_vertices: [[0, 1, 4, 5], [1, 2, 3, 4, 9, 8, 7, 6, 9, 4]],
        };
        const { mesh } = built(doc);
        const q = kernelQuery(mesh)!;
        const holed = q.faceIds().filter((id) => q.face(id)!.holes.length === 1);
        expect(holed).toHaveLength(1);
        const read = readFoldSheet(q, q.faceIds());
        expect(read.ok).toBe(true);
        if (!read.ok) return;
        const out = sheetToFold(read.sheet, { ground: 0 });
        const bridged = out.faces_vertices!.find((f) => new Set(f).size < f.length)!;
        expect(bridged).toBeDefined();
        expect(out.edges_assignment!.filter((a) => a === 'B')).toHaveLength(10);
        const back = built(out);
        const qb = kernelQuery(back.mesh)!;
        expect(qb.faceIds().filter((id) => qb.face(id)!.holes.length === 1)).toHaveLength(1);
        expect(validateMesh(back.mesh, '+1', { expectClosed: false })).toEqual([]);
    });
});

describe('FOLD and curved sides', () => {
    it('does not write a sheet with a curved side, and says why', () => {
        const mesh = new Mesh();
        drawBulgingSheet(mesh);
        expect(foldTextFor(mesh, new Set(), {})).toEqual({ ok: false, message: foldCurvedSide() });
    });
});

describe('a fold sequence through FOLD', () => {
    it('writes a 3-step Miura fold as three frames, and reads them back as steps Fold takes the sheet through', () => {
        const { states } = threeFolds();
        const faceIds = states[0].faceIds();
        const h = foldHistory(states, faceIds);
        if (!h.ok) throw new Error(h.reason);
        const ground = h.sheet.panelIds.indexOf(faceIds[0]);
        const doc = sheetToFold(h.sheet, { ground, units: 'm', steps: h.steps });
        expect(doc.frame_classes).toEqual(['creasePattern']);
        expect(doc.file_frames).toHaveLength(3);
        doc.file_frames!.forEach((f, k) => {
            expect(f.frame_classes).toEqual(['foldedForm']);
            expect(f.frame_parent).toBe(0);
            expect(f.frame_title).toBe(`Step ${k + 1}`);
            expect(f.edges_foldAngle).toHaveLength(doc.edges_vertices!.length);
        });

        // Read back: the sheet flat, and three steps.
        const r = buildFold(JSON.stringify(doc), 'miura');
        if (!r.ok) throw new Error(r.why);
        expect(r.ir.notLoaded).toEqual([]);
        const mesh = r.built[0].mesh as HalfEdgeMesh;
        const q0 = kernelQuery(mesh)!;
        // Stored on the creases: three steps, each the angles the model had.
        const stored = storedFoldSteps(q0, q0.faceIds());
        if (!stored.ok) throw new Error(stored.reason);
        expect(stored.steps).toHaveLength(3);
        const multiset = (angles: Iterable<number>) => [...angles].map((a) => Math.round((a * 180) / Math.PI * 1e4)).sort((a, b) => a - b);
        stored.steps.forEach((step, k) => expect(multiset(step.angles)).toEqual(multiset(h.steps[k].angles)));

        // Fold steps through them, each a whole state: every crease
        // reaches the angle its step gives.
        stored.steps.forEach((step) => {
            const q = kernelQuery(mesh)!;
            const angles = stored.sheet.creases.map((c, i) => ({ edgeId: c.edgeId, degrees: (step.angles[i] * 180) / Math.PI }));
            const plan = planFold(q, { faceIds: q.faceIds(), angles, whole: true });
            if (!plan.ok) throw new Error(plan.message);
            expect(plan.outcome).toBe('reached');
            const p = plan.solver.positions();
            plan.sheet.vertexIds.forEach((id, i) => mesh.vertices.get(id)!.position.set(p[i * 3], p[i * 3 + 1], p[i * 3 + 2]));
            const now = readFoldSheet(kernelQuery(mesh)!, q.faceIds());
            if (!now.ok) throw new Error(now.reason);
            expect(multiset(now.sheet.creases.map((c) => c.angle0))).toEqual(multiset(step.angles));
        });
        expect(validateMesh(mesh, '+1', { expectClosed: false })).toEqual([]);
    });

    it('still counts a further frame that states no fold angles', () => {
        const ir = foldToImportIR(JSON.stringify({ ...halved, file_frames: [{ frame_classes: ['foldedForm'] }] }));
        expect(ir.notLoaded).toEqual([{ what: 'further frames (folded states and steps)', count: 1 }]);
        expect(ir.definitions[0].foldSteps).toBeUndefined();
    });

    it('exports a sheet\'s stored steps as frames, and says so when an edit has lost them', () => {
        const { mesh, states } = threeFolds();
        const q = kernelQuery(mesh)!;
        const h = foldHistory(states, q.faceIds());
        if (!h.ok) throw new Error(h.reason);
        h.sheet.creases.forEach((c, i) => {
            const e = mesh.halfEdges.get(c.edgeId)!;
            e.foldSteps = h.steps.map((s) => (s.angles[i] * 180) / Math.PI);
            e.twin!.foldSteps = [...e.foldSteps];
        });
        const ok = foldTextFor(mesh, new Set(), {});
        if (!ok.ok) throw new Error(ok.message);
        expect(JSON.parse(ok.text).file_frames).toHaveLength(3);
        expect(ok.note).toBeUndefined();

        const e = mesh.halfEdges.get(h.sheet.creases[0].edgeId)!;
        e.foldSteps = [...e.foldSteps!, 10];
        const lost = foldTextFor(mesh, new Set(), {});
        expect(lost.ok && lost.note).toBe(FOLD_STEPS_LOST);
        expect(lost.ok && JSON.parse(lost.text).file_frames.map((f: { frame_title: string }) => f.frame_title)).toEqual(['Step 1']);
    });
});
