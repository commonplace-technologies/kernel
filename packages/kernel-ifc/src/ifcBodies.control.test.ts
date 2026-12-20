import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import '../../kernel/src/core/kernel';
import type { ReadProgress } from '@commonplace-technologies/kernel/step-support';
import { readIfcBodies, type IfcElement } from './ifcBodies';
import { meshOf } from '../../kernel/src/core/half-edge/ModelTable';

const FIXTURE = join(__dirname, '../../../test-models/import/ifc/wall-opening-column.ifc');
const bytes = (): Uint8Array => new Uint8Array(readFileSync(FIXTURE));

/** What an element came to, comparable across reads. */
const summary = (e: IfcElement) => ({ id: e.globalId, cuts: e.cuts, refused: e.refused, bodies: e.bodies.map((b) => [b.id, meshOf(b.model).faces.size, b.open, b.matrix]) });

describe('readIfcBodies with a read control', () => {
    it('reads the same elements and cuts, and hands over each body once its element is cut', async () => {
        const plain = await readIfcBodies(bytes(), { document: false });
        const progress: ReadProgress[] = [];
        const handed: [string, IfcElement][] = [];
        let ended = false;
        const read = await readIfcBodies(bytes(), {
            document: false,
            onProgress: (p) => progress.push(p),
            onBody: (b, e) => { expect(ended).toBe(false); handed.push([b.id, e]); },
        }).finally(() => { ended = true; });
        if (!plain.ok || !read.ok) throw new Error('not read');
        expect(read.elements.map(summary)).toEqual(plain.elements.map(summary));
        expect({ ...read.cuts, milliseconds: 0 }).toEqual({ ...plain.cuts, milliseconds: 0 });
        expect(read.ledger).toEqual(plain.ledger);
        expect(read.cuts.made).toBeGreaterThan(0);
        // Every body, each with the element the result lists, its cuts already made.
        expect(handed.map(([id]) => id).sort()).toEqual(read.elements.flatMap((e) => e.bodies.map((b) => b.id)).sort());
        for (const [, e] of handed) expect(read.elements).toContain(e);
        for (const stage of ['parse', 'build', 'cut'] as const) {
            const last = progress.filter((p) => p.stage === stage).at(-1);
            expect(last && last.done === last.total).toBe(true);
        }
    });

    it('rejects when the signal fires during the cuts', async () => {
        const abort = new AbortController();
        const read = readIfcBodies(bytes(), { document: false, signal: abort.signal, onProgress: (p) => { if (p.stage === 'cut') abort.abort(); } });
        await expect(read).rejects.toMatchObject({ name: 'AbortError' });
    });
});
