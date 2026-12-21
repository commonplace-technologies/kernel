/**
 * Where a face's surface came from (`FaceSource.ts`)
 * survives the conversions between formats, so a part read from STEP,
 * written to STL, fitted back and written to STEP again is not said to
 * be exact at the end.
 */
import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { Matrix4 } from '../math/linear';
import { readStep, writeStep } from '../../../../kernel-step/src/stepApi';
import { readStl, writeStl } from '../../../../kernel-stl/src/stlApi';
import { paperFit } from '../../../../kernel-stl/src/paperFitApi';
import { binaryStl, cylinder } from '../../../../kernel-stl/src/stlShapes.testutil';
import type { LedgerEntry } from './generated-import/ledger';
import { HalfEdgeMesh } from '../half-edge/HalfEdgeMesh';
import { meshFromJSON, meshToJSON } from '../half-edge/HalfEdgeMeshIO';
import { cloneMeshInto } from '../half-edge/MeshClone';
import { joinedFaceSource, parseFaceSource, scaleFaceSourceGaps } from '../half-edge/FaceSource';
import { Vector3 } from '../math/linear';
import { meshVerbContext } from '../commands/MeshHistory';
import { draw, erase } from '../kernelApi';
import { pieceCutFrom } from '../half-edge/FaceLineage';
import { kernelQuery } from '../half-edge/KernelQuery';
import { meshOf } from '../half-edge/ModelTable';

const BOX_ROUND_HOLE = 'test-models/cases/files/step/2026-11-10-box-round-hole.step';

const facesOf = (ledger: readonly LedgerEntry[]) => ledger.filter((e) => e.subject === 'faces');
const kept = (ledger: readonly LedgerEntry[]) => facesOf(ledger).filter((e) => e.effect === 'kept').reduce((n, e) => n + (e.count ?? 0), 0);

async function stepBodies(text: string) {
    const r = await readStep(new TextEncoder().encode(text));
    if (!r.ok) throw new Error(r.error.message);
    return r.bodies.map((b) => ({ model: b.model, mesh: meshOf(b.model) }));
}

async function stlBodies(bytes: Uint8Array) {
    const r = await readStl(bytes);
    if (!r.ok) throw new Error(r.error.message);
    return r;
}

describe('face sources across conversions', () => {
    it('STEP to STL to fit to STEP: the last write calls no face exact', async () => {
        const original = await stepBodies(readFileSync(BOX_ROUND_HOLE, 'utf8'));
        const first = writeStep(original);
        const faces = original.reduce((n, b) => n + b.mesh.faces.size, 0);
        // The original's faces are its own: all written exactly, none fitted before, and so are its edges.
        expect(kept(first.ledger)).toBe(faces);
        expect(first.ledger.filter((e) => e.effect === 'changed')).toEqual([]);

        const stl = writeStl(await stepBodies(first.text));
        const fitted = await stlBodies(stl.bytes);
        expect(fitted.report.bodies.every((b) => b.fitted)).toBe(true);
        for (const b of fitted.bodies) for (const f of meshOf(b.model).faces.values()) expect(f.source?.kind).toBe('fitted');

        const last = writeStep(fitted.bodies.map((b) => ({ model: b.model })));
        expect(kept(last.ledger)).toBe(0);
        const fit = facesOf(last.ledger).find((e) => e.effect === 'changed' && e.detail.includes('triangle mesh'));
        expect(fit?.count).toBe(fitted.bodies.reduce((n, b) => n + meshOf(b.model).faces.size, 0));
        expect(fit?.reversible).toBe('none');
        // The gap is the fit's, in the ledger's words.
        expect(fit?.detail).toMatch(/^Written on surfaces fitted to a triangle mesh before this write, within [\d.e-]+ of it/);
        // Their edges follow them: none is said to be on its exact curve either.
        const edges = last.ledger.filter((e) => e.subject === 'edges');
        expect(edges.filter((e) => e.effect === 'kept')).toEqual([]);
        expect(edges.find((e) => e.effect === 'changed')?.count).toBeGreaterThan(0);
    });

    it('the STEP file carries where each face came from, and a read of it gets it back', async () => {
        const fitted = await stlBodies(writeStl(await stepBodies(readFileSync(BOX_ROUND_HOLE, 'utf8'))).bytes);
        const meshes = fitted.bodies.map((b) => ({ model: b.model, mesh: meshOf(b.model) }));
        const gap = Math.max(...fitted.bodies.flatMap((b) => [...meshOf(b.model).faces.values()].map((f) => f.source?.gap ?? 0)));
        for (const units of ['m', 'mm', 'in'] as const) {
            const out = writeStep(meshes, { units });
            // One `source` per face, by the CAx-IF practice: a text attribute and, the gap being known, a length.
            const faces = meshes.reduce((n, b) => n + b.mesh.faces.size, 0);
            expect(out.text.match(/DESCRIPTIVE_REPRESENTATION_ITEM\('source','fitted'\)/g)?.length).toBe(faces);
            expect(out.text.match(/MEASURE_REPRESENTATION_ITEM\('source gap'/g)?.length).toBe(faces);
            expect(out.text.match(/GEOMETRIC_ITEM_SPECIFIC_USAGE\(/g)?.length).toBe(faces);
            expect(out.text).toContain(`INTEGER_REPRESENTATION_ITEM('face user attributes',${2 * faces}.)`);
            const back = await stepBodies(out.text);
            const sources = back.flatMap((b) => [...b.mesh.faces.values()].map((f) => f.source));
            expect(sources.every((x) => x?.kind === 'fitted')).toBe(true);
            // In meters again, whatever unit the file was written in.
            for (const x of sources) expect(x!.gap!).toBeGreaterThan(0);
            expect(Math.max(...sources.map((x) => x!.gap!))).toBeCloseTo(gap, 9);
            // Written again, it is still a reading of a mesh, not exact.
            expect(kept(writeStep(back).ledger)).toBe(0);
        }
    });

    it('a mesh\'s facets keep their source through a STEP file, and a drawn model writes none', async () => {
        const r = await readStl(binaryStl(cylinder(10, 50)), { fit: false });
        if (!r.ok) throw new Error(r.error.message);
        const out = writeStep(r.bodies.map((b) => ({ model: b.model })), { schema: 'ap214' });
        expect(out.text).not.toContain("'source gap'");
        expect(out.text).toContain("VALUE_REPRESENTATION_ITEM('face user attributes',COUNT_MEASURE(");
        const back = await stepBodies(out.text);
        const faces = back.flatMap((b) => [...b.mesh.faces.values()]);
        expect(faces.length).toBeGreaterThan(0);
        expect(faces.every((f) => f.source?.kind === 'faceted' && f.source.gap === undefined)).toBe(true);
        // The original part, read from a file without the attributes, carries no source and writes none.
        const original = writeStep(await stepBodies(readFileSync(BOX_ROUND_HOLE, 'utf8')));
        expect(original.text).not.toMatch(/GENERAL_PROPERTY|SHAPE_ASPECT/);
    });

    it('an STL read as its triangles is written to STEP as a mesh\'s facets', async () => {
        const r = await readStl(binaryStl(cylinder(10, 50)), { fit: false });
        if (!r.ok) throw new Error(r.error.message);
        const out = writeStep(r.bodies.map((b) => ({ model: b.model })));
        expect(kept(out.ledger)).toBe(0);
        const facets = facesOf(out.ledger).find((e) => e.detail.startsWith('Written as the flat facets of a triangle mesh'));
        expect(facets?.count).toBe(meshOf(r.bodies[0].model).faces.size);
    });

    it('a paper fit\'s sheet carries its largest distance', () => {
        const tris = cylinder(10, 50);
        const points = tris.flat().map(([x, y, z]) => ({ x: x / 1000, y: y / 1000, z: z / 1000 }));
        const triangles = tris.map((_, i) => [3 * i, 3 * i + 1, 3 * i + 2] as const);
        const fit = paperFit({ points, triangles }, { gap: 0.0005 });
        if (!fit.ok) throw new Error(fit.error.message);
        for (const f of meshOf(fit.model).faces.values()) expect(f.source).toEqual({ kind: 'fitted', gap: fit.largestDistance });
        // A host reads it as `face.source`: the face's source is fitted, within the gap.
        const q = kernelQuery(meshOf(fit.model));
        for (const id of q.faceIds()) expect(q.face(id)?.source).toEqual({ kind: 'fitted', gap: fit.largestDistance });
        const out = writeStep([{ model: fit.model }]);
        expect(kept(out.ledger)).toBe(0);
    });

    it('the record survives save and load, a clone, a cut piece and a scale', async () => {
        const { bodies } = await stlBodies(binaryStl(cylinder(10, 50)));
        const mesh = meshOf(bodies[0].model);
        const face = [...mesh.faces.values()][0];
        const source = face.source!;
        expect(source.kind).toBe('fitted');
        expect(source.gap).toBeGreaterThan(0);

        const loaded = new HalfEdgeMesh();
        meshFromJSON(loaded, JSON.parse(JSON.stringify(meshToJSON(mesh))));
        expect(loaded.faces.get(face.id)?.source).toEqual(source);
        const copy = new HalfEdgeMesh();
        expect(cloneMeshInto(mesh, copy)).toBe(true);
        expect(copy.faces.get(face.id)?.source).toEqual(source);

        const piece: { id: string; source?: typeof source } = { id: 'piece' };
        pieceCutFrom(piece, face);
        expect(piece.source).toEqual(source);

        scaleFaceSourceGaps(loaded, new Matrix4().makeScale(2, 2, 2));
        expect(loaded.faces.get(face.id)?.source?.gap).toBeCloseTo(2 * source.gap!, 12);
        // A rigid motion leaves it.
        scaleFaceSourceGaps(loaded, new Matrix4().makeTranslation(1, 2, 3));
        expect(loaded.faces.get(face.id)?.source?.gap).toBeCloseTo(2 * source.gap!, 12);
    });

    it('a join never makes a reading of a mesh exact', () => {
        const fitted = (gap?: number) => (gap === undefined ? { kind: 'fitted' as const } : { kind: 'fitted' as const, gap });
        expect(joinedFaceSource(undefined, undefined)).toBeUndefined();
        expect(joinedFaceSource(fitted(0.002), undefined)).toEqual(fitted(0.002));
        expect(joinedFaceSource(undefined, { kind: 'faceted' })).toEqual({ kind: 'faceted' });
        expect(joinedFaceSource(fitted(0.001), fitted(0.003))).toEqual(fitted(0.003));
        expect(joinedFaceSource(fitted(0.001), fitted())).toEqual(fitted());
        expect(joinedFaceSource(fitted(0.001), { kind: 'faceted' })).toEqual({ kind: 'faceted' });
    });

    it('a face merged into another gives it its source: killing the edge between them', () => {
        for (const [a, b, joined] of [
            [{ kind: 'faceted' }, undefined, { kind: 'faceted' }],
            [undefined, { kind: 'fitted', gap: 0.002 }, { kind: 'fitted', gap: 0.002 }],
            [{ kind: 'fitted', gap: 0.001 }, { kind: 'faceted' }, { kind: 'faceted' }],
        ] as const) {
            const mesh = new HalfEdgeMesh();
            const v1 = mesh.addVertex(new Vector3(0, 0, 0));
            const { vertex: v2 } = mesh.makeEdgeVertex(v1, new Vector3(4, 0, 0));
            const { vertex: v3 } = mesh.makeEdgeVertex(v2, new Vector3(4, 4, 0));
            const { vertex: v4 } = mesh.makeEdgeVertex(v3, new Vector3(0, 4, 0));
            mesh.makeFaceEdge(v4, v1);
            const diag = mesh.makeFaceEdge(v1, v3);
            if (a) diag.face!.source = a;
            if (b) diag.twin!.face!.source = b;
            expect(mesh.killEdge(diag)).toBe(true);
            const faces = [...mesh.faces.values()].filter((f) => f.outerLoop);
            expect(faces).toHaveLength(1);
            expect(faces[0].source).toEqual(joined);
        }
    });

    it('erasing a line between a fitted part of a face and a drawn part keeps the merged face fitted', async () => {
        const m = new HalfEdgeMesh();
        const made = await draw.cuboid(meshVerbContext(m), { base: { shape: 'rectangle', corners: [[0, 0, 0], [4, 0, 0], [4, 4, 0], [0, 4, 0]] }, height: 4 });
        expect(made.ok).toBe(true);
        const line = await draw.line(meshVerbContext(m), { points: [[2, 0, 4], [2, 4, 4]] });
        expect(line.ok).toBe(true);
        const [part] = line.created.faces;
        m.faces.get(part)!.source = { kind: 'fitted', gap: 0.0005 };
        const onLine = (p: Vector3) => p.x === 2 && p.z === 4;
        const edge = [...m.halfEdges.values()].find((h) => onLine(h.vertex.position) && h.twin !== null && onLine(h.twin.vertex.position))!;
        const erased = await erase(meshVerbContext(m), { entityIds: [edge.id] });
        expect(erased.ok).toBe(true);
        const [merged] = erased.became.faces.filter((l) => l.kind === 'merged');
        expect(merged).toBeDefined();
        expect(m.faces.get(merged.face)?.source).toEqual({ kind: 'fitted', gap: 0.0005 });
    });

    it('reads only a well-formed record', () => {
        expect(parseFaceSource({ kind: 'fitted', gap: 0.001 })).toEqual({ kind: 'fitted', gap: 0.001 });
        expect(parseFaceSource({ kind: 'faceted' })).toEqual({ kind: 'faceted' });
        expect(parseFaceSource({ kind: 'fitted', gap: -1 })).toEqual({ kind: 'fitted' });
        expect(parseFaceSource({ kind: 'guessed' })).toBeUndefined();
        expect(parseFaceSource('fitted')).toBeUndefined();
        expect(parseFaceSource(null)).toBeUndefined();
    });
});
