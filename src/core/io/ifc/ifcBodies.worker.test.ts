import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import '../../kernel';
import { readIfc, serveIfcReads } from '../../ifcApi';
import { sameThreadWorker } from '../generated-import/readWorker.testutil';

const FIXTURE = join(__dirname, '../../../../test-models/import/ifc/wall-opening-column.ifc');

describe('readIfc on a worker', () => {
    it('reads the same elements, and the same document, as a read where it is called', async () => {
        const bytes = new Uint8Array(readFileSync(FIXTURE));
        const plain = await readIfc(bytes);
        const host = globalThis as unknown as { onmessage: unknown; postMessage: unknown };
        const saved = { onmessage: host.onmessage, postMessage: host.postMessage };
        const { worker } = sameThreadWorker((scope) => {
            // serveIfcReads serves on the global scope, as it does in a worker: lend it this scope.
            host.postMessage = scope.postMessage;
            serveIfcReads();
            scope.onmessage = host.onmessage as typeof scope.onmessage;
        });
        const read = await readIfc(bytes, { workers: { count: 1, create: () => worker } }).finally(() => Object.assign(host, saved));
        if (!plain.ok || !read.ok) throw new Error('not read');
        const summary = (r: typeof plain) => r.elements.map((e) => [e.globalId, e.cuts, e.refused, e.bodies.map((b) => [b.id, b.mesh.faces.size, b.matrix])]);
        expect(summary(read)).toEqual(summary(plain));
        expect(read.document?.size).toBe(plain.document?.size);
        expect(read.document?.schema).toBe(plain.document?.schema);
        expect(read.document?.header).toEqual(plain.document?.header);
        const id = plain.document!.ids()[5];
        expect(read.document?.entity(id)).toEqual(plain.document?.entity(id));
    });
});
