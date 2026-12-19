/**
 * Where a face's surface came from (`FaceSource.ts`)
 * survives the conversions between formats, so a part read from STEP,
 * written to STL, fitted back and written to STEP again is not said to
 * be exact at the end.
 */
import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { Matrix4 } from '../math/linear';
import { readStep, writeStep } from '../stepApi';
import { readStl, writeStl } from '../stlApi';
import { paperFit } from '../paperFitApi';
import { binaryStl, cylinder } from './stl/stlShapes.testutil';
import type { LedgerEntry } from './generated-import/ledger';
import { HalfEdgeMesh } from '../half-edge/HalfEdgeMesh';
import { meshFromJSON, meshToJSON } from '../half-edge/HalfEdgeMeshIO';
import { cloneMeshInto } from '../half-edge/MeshClone';
import { parseFaceSource, scaleFaceSourceGaps } from '../half-edge/FaceSource';
import { pieceCutFrom } from '../half-edge/FaceLineage';
import { kernelQuery } from '../half-edge/KernelQuery';

const BOX_ROUND_HOLE = 'test-models/cases/files/step/2026-11-10-box-round-hole.step';

const facesOf = (ledger: readonly LedgerEntry[]) => ledger.filter((e) => e.subject === 'faces');
const kept = (ledger: readonly LedgerEntry[]) => facesOf(ledger).filter((e) => e.effect === 'kept').reduce((n, e) => n + (e.count ?? 0), 0);

async function stepBodies(text: string) {
    const r = await readStep(new TextEncoder().encode(text));
    if (!r.ok) throw new Error(r.error.message);
    return r.bodies.map((b) => ({ mesh: b.mesh }));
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
        for (const b of fitted.bodies) for (const f of b.mesh.faces.values()) expect(f.source?.kind).toBe('fitted');

        const last = writeStep(fitted.bodies.map((b) => ({ mesh: b.mesh })));
        expect(kept(last.ledger)).toBe(0);
        const fit = facesOf(last.ledger).find((e) => e.effect === 'changed' && e.detail.includes('triangle mesh'));
        expect(fit?.count).toBe(fitted.bodies.reduce((n, b) => n + b.mesh.faces.size, 0));
        expect(fit?.reversible).toBe('none');
        // The gap is the fit's, in the ledger's words.
        expect(fit?.detail).toMatch(/^Written on surfaces fitted to a triangle mesh before this write, within [\d.e-]+ of it/);
        // The deprecated summary still counts them as written on exact surfaces, as before.
        expect(last.summary.faces.exact).toBe(fit?.count);
        // Their edges follow them: none is said to be on its exact curve either.
        const edges = last.ledger.filter((e) => e.subject === 'edges');
        expect(edges.filter((e) => e.effect === 'kept')).toEqual([]);
        expect(edges.find((e) => e.effect === 'changed')?.count).toBe(last.summary.edges.exact);
    });

    it('an STL read as its triangles is written to STEP as a mesh\'s facets', async () => {
        const r = await readStl(binaryStl(cylinder(10, 50)), { fit: false });
        if (!r.ok) throw new Error(r.error.message);
        const out = writeStep(r.bodies.map((b) => ({ mesh: b.mesh })));
        expect(kept(out.ledger)).toBe(0);
        const facets = facesOf(out.ledger).find((e) => e.detail.startsWith('Written as the flat facets of a triangle mesh'));
        expect(facets?.count).toBe(r.bodies[0].mesh.faces.size);
    });

    it('a paper fit\'s sheet carries its largest distance', () => {
        const tris = cylinder(10, 50);
        const points = tris.flat().map(([x, y, z]) => ({ x: x / 1000, y: y / 1000, z: z / 1000 }));
        const triangles = tris.map((_, i) => [3 * i, 3 * i + 1, 3 * i + 2] as const);
        const fit = paperFit({ points, triangles }, { gap: 0.0005 });
        if (!fit.ok) throw new Error(fit.error.message);
        for (const f of fit.mesh.faces.values()) expect(f.source).toEqual({ kind: 'fitted', gap: fit.largestDistance });
        // A host reads it as `face.source`: the face's source is fitted, within the gap.
        const q = kernelQuery(fit.mesh);
        for (const id of q.faceIds()) expect(q.face(id)?.source).toEqual({ kind: 'fitted', gap: fit.largestDistance });
        const out = writeStep([{ mesh: fit.mesh }]);
        expect(kept(out.ledger)).toBe(0);
    });

    it('the record survives save and load, a clone, a cut piece and a scale', async () => {
        const { bodies } = await stlBodies(binaryStl(cylinder(10, 50)));
        const mesh = bodies[0].mesh;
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

    it('reads only a well-formed record', () => {
        expect(parseFaceSource({ kind: 'fitted', gap: 0.001 })).toEqual({ kind: 'fitted', gap: 0.001 });
        expect(parseFaceSource({ kind: 'faceted' })).toEqual({ kind: 'faceted' });
        expect(parseFaceSource({ kind: 'fitted', gap: -1 })).toEqual({ kind: 'fitted' });
        expect(parseFaceSource({ kind: 'guessed' })).toBeUndefined();
        expect(parseFaceSource('fitted')).toBeUndefined();
        expect(parseFaceSource(null)).toBeUndefined();
    });
});
