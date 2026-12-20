// The testbed's preset scripts run clean through the page's own runner.
import { beforeAll, describe as suite, expect, it } from 'vitest';
import * as kernel from '@commonplace-technologies/kernel';
import { setMeshPostconditionGate } from '../commands/MeshPostconditionGate';
import { EXAMPLES } from '../../../examples/kernel/testbed/examples';
import { describe, runScript, TRACED_VERBS } from '../../../examples/kernel/testbed/run';

suite('kernel testbed examples', () => {
    // The budget is the script's, not the kernel's first load.
    // The check after each edit is on wherever the testbed runs; this
    // suite runs with the kernel's self-checks, which start it off.
    beforeAll(async () => { await kernel.loadKernel(); setMeshPostconditionGate(true); });

    for (const example of EXAMPLES) {
        it(`${example.id}: runs, shows a valid mesh, refuses only on purpose`, async () => {
            const started = performance.now();
            const outcome = await runScript(example.source);
            const ms = performance.now() - started;
            expect(outcome.error).toBeUndefined();
            expect(outcome.lines.join('\n')).not.toMatch(/^refused:/m);
            expect(outcome.trace.filter((t) => t.outcome === 'refused').map((t) => t.code)).toEqual(example.refusals ?? []);
            expect(outcome.shown.length).toBeGreaterThan(0);
            for (const flat of outcome.flats) expect(flat.svg).toMatch(/^<svg[\s\S]*<(path|line|polyline)\b/);
            // A preset is a first look: it answers at once, about 0.2 s on a laptop. The bound
            // only catches a gross regression: a shared CI runner, with other test files in
            // parallel, has taken over 3 s for the same script.
            expect(ms).toBeLessThan(10_000);
            for (const mesh of outcome.shown) {
                expect(kernel.validate(mesh).problems).toEqual([]);
                expect(describe(mesh)).toMatch(/validator clean/);
            }
        });
    }

    it('hands the script the file the page opened, and places what it shows', async () => {
        const { readFileSync } = await import('node:fs');
        const { join } = await import('node:path');
        const bytes = new Uint8Array(readFileSync(join(__dirname, '../../../test-models/import/ifc/wall-opening-column.ifc')));
        const ifcExample = EXAMPLES.find((e) => e.id === 'ifc')!;
        const outcome = await runScript(ifcExample.source, {}, { name: 'wall-opening-column.ifc', bytes });
        expect(outcome.error).toBeUndefined();
        expect(outcome.lines[0]).toMatch(/^wall-opening-column\.ifc - IFC4 in mm: 4 elements/);
        const column = outcome.labels.indexOf('IfcColumn Round column');
        expect(outcome.matrices[column]?.slice(12, 15)).toEqual([5, 0, 0]);
    });

    it('reads a STEP file the page opened through the STEP example', async () => {
        const { readFileSync } = await import('node:fs');
        const { join } = await import('node:path');
        const bytes = new Uint8Array(readFileSync(join(__dirname, '../../../test-models/import/step/occt/box-square-hole.step')));
        const stepExample = EXAMPLES.find((e) => e.id === 'step')!;
        const outcome = await runScript(stepExample.source, {}, { name: 'box-square-hole.step', bytes });
        expect(outcome.error).toBeUndefined();
        expect(outcome.lines.some((l) => /^box-square-hole\.step - 1 body in /.test(l))).toBe(true);
        expect(outcome.labels.length).toBe(1);
    });

    it('reports what a script throws instead of throwing', async () => {
        const outcome = await runScript('throw new Error("no");');
        expect(outcome.error).toBe('no');
    });

    it('traces each verb call, a refusal with its code', async () => {
        const outcome = await runScript([
            'const { HalfEdgeMesh, draw, meshVerbContext, subtract } = kernel;',
            'const a = new HalfEdgeMesh();',
            "await draw.cuboid(meshVerbContext(a), { base: { shape: 'rectangle', corners: [[0, 0, 0], [1, 0, 0], [1, 1, 0], [0, 1, 0]] }, height: 1 });",
            'await subtract(meshVerbContext(a), { other: a });',
            "show(a, 'block');",
        ].join('\n'));
        expect(outcome.error).toBeUndefined();
        expect(outcome.trace.map((t) => [t.verb, t.outcome, t.code])).toEqual([
            ['draw.cuboid', 'committed', undefined],
            ['subtract', 'refused', 'same-operand'],
        ]);
        expect(outcome.trace[0].facesCreated).toBe(6);
        expect(outcome.labels).toEqual(['block']);
    });

    it('traces every verb it names, and each is a public verb', () => {
        for (const name of TRACED_VERBS) {
            const fn = name.startsWith('draw.')
                ? (kernel.draw as unknown as Record<string, unknown>)[name.slice(5)]
                : (kernel as unknown as Record<string, unknown>)[name];
            expect(typeof fn, name).toBe('function');
        }
    });

    it('names the script line a throw came from', async () => {
        const outcome = await runScript('print(1);\n\nnull.x;');
        expect(outcome.errorLine).toBe(3);
    });

    it('refuses to show what is not a model', async () => {
        const outcome = await runScript('show({});');
        expect(outcome.error).toMatch(/takes a Model/);
    });
});
