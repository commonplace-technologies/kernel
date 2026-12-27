import { describe, expect, it } from 'vitest';
import '../../kernel/src/core/kernel';
import { readStlBodies } from './stlRead';
import { binaryStl, box, cylinder, torus } from './stlShapes.testutil';
import { meshOf } from '../../kernel/src/core/half-edge/ModelTable';

describe('readStlBodies with a read control', () => {
    const twoParts = (): Uint8Array => binaryStl([...cylinder(10, 50), ...box([40, 0, 0], [45, 5, 5])]);

    it('reads the same bodies, reports each stage, and hands over every body', async () => {
        const bytes = twoParts();
        const plain = await readStlBodies(bytes);
        const stages = new Set<string>();
        const handed: string[] = [];
        const read = await readStlBodies(bytes, { onProgress: (p) => { if (p.done === p.total) stages.add(p.stage); }, onBody: (b) => handed.push(b.id) });
        if (!plain.ok || !read.ok) throw new Error('not read');
        expect(read.bodies.map((b) => meshOf(b.model).faces.size)).toEqual(plain.bodies.map((b) => meshOf(b.model).faces.size));
        expect(read.report.faces).toEqual(plain.report.faces);
        expect(handed).toEqual(read.bodies.map((b) => b.id));
        expect([...stages].sort()).toEqual(['build', 'fit', 'parse']);
    });

    it('stops after fitting when the signal fires there', async () => {
        const abort = new AbortController();
        const read = readStlBodies(twoParts(), { signal: abort.signal, onProgress: (p) => { if (p.stage === 'fit' && p.done === p.total) abort.abort(); } });
        await expect(read).rejects.toMatchObject({ name: 'AbortError' });
    });

    it('reports the fit seed by seed, and stops in the middle of it when the signal fires there', async () => {
        const abort = new AbortController();
        let midway: { done: number; total: number } | undefined;
        const read = readStlBodies(binaryStl(torus(40, 10, 64, 32)), {
            signal: abort.signal,
            onProgress: (p) => { if (p.stage === 'fit' && p.done > 0 && p.done < p.total && !midway) { midway = p; abort.abort(); } },
        });
        await expect(read).rejects.toMatchObject({ name: 'AbortError' });
        expect(midway!.total).toBeGreaterThan(1);
    });
});
