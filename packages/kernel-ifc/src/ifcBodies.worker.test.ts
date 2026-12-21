import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import '../../kernel/src/core/kernel';
import { readIfc, serveIfcReads } from './ifcApi';
import { sameThreadWorker } from '../../kernel/src/core/io/generated-import/readWorker.testutil';
import { meshOf } from '../../kernel/src/core/half-edge/ModelTable';

const FIXTURE = join(__dirname, '../../../test-models/import/ifc/wall-opening-column.ifc');

/** A same-thread worker serving IFC reads. */
function ifcWorker() {
    return sameThreadWorker((scope) => serveIfcReads(scope));
}

describe('readIfc on a worker', () => {
    it('reads the same elements, and the same document, as a read where it is called', async () => {
        const bytes = new Uint8Array(readFileSync(FIXTURE));
        const plain = await readIfc(bytes);
        const { worker } = ifcWorker();
        const read = await readIfc(bytes, { workers: { count: 1, create: () => worker } });
        if (!plain.ok || !read.ok) throw new Error('not read');
        const summary = (r: typeof plain) => r.elements.map((e) => [e.globalId, e.cuts, e.refused, e.bodies.map((b) => [b.id, meshOf(b.model).faces.size, b.matrix])]);
        expect(summary(read)).toEqual(summary(plain));
        expect(read.document?.entityCount).toBe(plain.document?.entityCount);
        expect(read.document?.schema).toBe(plain.document?.schema);
        expect(read.document?.header).toEqual(plain.document?.header);
        const id = plain.document!.ids()[5];
        expect(read.document?.entity(id)).toEqual(plain.document?.entity(id));
    });

    it('spread over three workers, reads the same elements, cuts, ledger and counts, each element handed over once', async () => {
        const bytes = new Uint8Array(readFileSync(FIXTURE));
        const plain = await readIfc(bytes);
        const made = [ifcWorker(), ifcWorker(), ifcWorker()];
        let k = 0;
        const handed = new Set<unknown>();
        const read = await readIfc(bytes, { workers: { count: 3, create: () => made[k++].worker }, onBody: (_b, e) => { handed.add(e); } });
        if (!plain.ok || !read.ok) throw new Error('not read');
        const summary = (r: typeof plain) => r.elements.map((e) => [e.globalId, e.cuts, e.refused, e.bodies.map((b) => [b.id, meshOf(b.model).faces.size, meshOf(b.model).vertices.size, b.matrix])]);
        expect(k).toBe(3);
        expect(summary(read)).toEqual(summary(plain));
        expect(read.ledger).toEqual(plain.ledger);
        expect({ ...read.cuts, milliseconds: 0 }).toEqual({ ...plain.cuts, milliseconds: 0 });
        expect(read.stats).toEqual(plain.stats);
        expect(read.document?.entityCount).toBe(plain.document?.entityCount);
        expect(read.elements.filter((e) => e.bodies.length).every((e) => handed.has(e))).toBe(true);
        expect(made.every((m) => m.terminated())).toBe(true);
    });
});
