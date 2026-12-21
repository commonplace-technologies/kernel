/**
 * A refused shell's fallback facets are marked as a mesh's facets where
 * they stand for curved geometry (`sampledFallback.ts`), the builder
 * carries the mark onto the faces it makes (`Face.source`), and a later
 * STEP write does not call those faces exact.
 */
import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { buildDefinitions } from './buildFromImportIR';
import { sampledFallback } from './sampledFallback';
import { readStep } from './readers/stepReader';
import { writeStep } from '../../../../../kernel-step/src/stepApi';
import type { ImportShell } from './ImportIR';
import { modelOf } from '../../Model';

const OCCT = 'test-models/import/step/occt';
const read = (name: string) => readStep(new Uint8Array(readFileSync(`${OCCT}/${name}.step`)));

describe('sampledFallback', () => {
    it('marks the facets of curved faces and of faces with curved edges, not flat faces with straight edges', () => {
        const h = read('box-round-hole').ir.definitions[0].shells![0];
        const marked = sampledFallback(h);
        expect(marked.length).toBe(h.fallback.length);
        const curvedEdge = (e: number) => { const x = h.edges[e < 0 ? -(e + 1) : e]; return !!(x.bezier || x.arc); };
        for (const f of marked) {
            const face = h.faces[f.shellFace!];
            const curved = !!(face.surface || face.ruled || face.tip || face.rails) || face.loops.some((l) => l.some(curvedEdge));
            expect(f.sampled === true, `shell face ${f.shellFace}`).toBe(curved);
        }
        // The box's four sides stay exact; the hole's wall and the two faces it opens are facets.
        expect(marked.some((f) => !f.sampled)).toBe(true);
        expect(marked.some((f) => f.sampled)).toBe(true);
    });

    it('marks every facet that names no face, when the shell has curves', () => {
        const h = read('box-round-hole').ir.definitions[0].shells![0];
        const unnamed: ImportShell = { ...h, fallback: h.fallback.map(({ shellFace: _, ...f }) => f) };
        expect(sampledFallback(unnamed).every((f) => f.sampled)).toBe(true);
    });

    it('leaves a shell with no curves as it is', () => {
        const h = read('box-round-hole').ir.definitions[0].shells![0];
        const flat: ImportShell = { ...h, faces: [], fallback: h.fallback };
        expect(sampledFallback(flat)).toBe(h.fallback);
    });
});

describe('a shell built as its fallback', () => {
    it('marks the faces made of sampled facets, and writeStep reports them as facets', () => {
        const { ir } = read('box-round-hole');
        // Built without `allowOpen`, every shell comes in as its fallback.
        const [b] = buildDefinitions(ir);
        expect(b.status).toBe('built');
        const faces = [...b.mesh!.faces.values()];
        const faceted = faces.filter((f) => f.source?.kind === 'faceted');
        expect(faceted.length).toBeGreaterThan(0);
        // The box's flat sides with straight edges are its own exact faces.
        expect(faces.length - faceted.length).toBeGreaterThanOrEqual(4);
        const out = writeStep([{ model: modelOf(b.mesh!) }]);
        const facets = out.ledger.find((e) => e.subject === 'faces' && e.detail.startsWith('Written as the flat facets'));
        expect(facets?.count).toBe(faceted.length);
        const kept = out.ledger.find((e) => e.subject === 'faces' && e.effect === 'kept');
        expect(kept?.count).toBe(faces.length - faceted.length);
    });

    it('marks them on the open build too (a sheet, by pieces)', () => {
        const { ir } = read('disc-sheet');
        const sheet = { ...ir, definitions: ir.definitions.map((d) => ({ ...d, faces: [...d.faces, ...(d.shells ?? []).flatMap(sampledFallback)], shells: undefined })) };
        const [b] = buildDefinitions(sheet, { allowOpen: true });
        expect(b.status).toBe('built');
        expect([...b.mesh!.faces.values()].some((f) => f.source?.kind === 'faceted')).toBe(true);
    });

    it('an exact shell carries no mark', () => {
        const { ir } = read('box-round-hole');
        const [b] = buildDefinitions(ir, { allowOpen: true });
        expect([...b.mesh!.faces.values()].every((f) => f.source === undefined)).toBe(true);
    });
});
