// The testbed's move from 0.1 to 0.2: the guide's worked port, the presets left alone, and each kind of change.
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { convert, looksLike01 } from '../../../examples/kernel/testbed/convert';
import { EXAMPLES } from '../../../examples/kernel/testbed/examples';

/** The 0.1 host from docs/kernel/MIGRATING_0.2.md's worked port. */
function guidePort01(): string {
    const guide = readFileSync(join(__dirname, '../../../docs/kernel/MIGRATING_0.2.md'), 'utf8');
    const start = guide.indexOf('```ts\n// 0.1\nimport');
    return guide.slice(start + 6, guide.indexOf('```', start + 6));
}

describe('testbed: converting a 0.1 script', () => {
    it('leaves every preset (all 0.2) as it is', () => {
        for (const example of EXAMPLES) {
            const result = convert(example.source);
            expect({ id: example.id, changes: result.changes, notes: result.notes }).toEqual({ id: example.id, changes: [], notes: [] });
            expect(result.source).toBe(example.source);
        }
    });

    it("makes the guide's worked port's mechanical changes and marks the rest", () => {
        const { source, notes } = convert(guidePort01());
        expect(source).toContain('const { Model, draw, loadKernel, meshDifference, offset } = kernel;');
        expect(source).toContain('const { readStep } = step;');
        expect(source).toContain("base: { kind: 'rectangle'");
        expect(source).toContain('await draw.cuboid(block, cube(0));');
        expect(source).toContain('sweepDegrees: 90 }');
        expect(source).toContain("read.error.code");
        expect(source).toContain('const cube = (x) => ({');
        expect(source).not.toMatch(/HalfEdgeMesh|meshVerbContext|as const|getUndoStackSize/);
        expect(notes.map((n) => n.name)).toEqual(expect.arrayContaining(['meshDifference', 'faces', 'getFaceVertices', 'getBoundingBox', 'toJSON', 'fromJSON']));
        expect(looksLike01(guidePort01())).toBe(true);
    });

    it('moves how-words to the options and renames operands inside their verb only', () => {
        const { source } = convert([
            "await fold(sheet, { faceIds, progress: 1, contact: 'pass' });",
            'await erase(sheet, { ids: [a] });',
            'const other = { ids: [a] };',
            'await imprint(sheet, { faceA: f, faceB: g });',
            'await subtract(part, { other: tool, exactOnly: true }, { dryRun: true });',
        ].join('\n'));
        expect(source.split('\n')).toEqual([
            "await fold(sheet, { faceIds, progress: 1 }, { contact: 'pass' });",
            'await erase(sheet, { entityIds: [a] });',
            'const other = { ids: [a] };',
            'await imprint(sheet, { firstFaceId: f, secondFaceId: g });',
            'await subtract(part, { other: tool }, { exactOnly: true, dryRun: true });',
        ]);
    });

    it('reads a radian field in degrees and back, renames counts and refusal codes, and leaves comments alone', () => {
        const { source } = convert([
            "const { query } = kernel;",
            '// HalfEdgeMesh stays in a comment.',
            'const curve = query(m).edgeCurve(id);',
            'print(curve.startAngle, query(m).counts().faces);',
            "if (r.error.code === 'offset.face-too-far') print('HalfEdgeMesh');",
        ].join('\n'));
        expect(source.split('\n')).toEqual([
            "const { query } = kernel;",
            '// HalfEdgeMesh stays in a comment.',
            'const curve = query(m).edgeCurve(id);',
            'print((curve.startDegrees * Math.PI / 180), query(m).counts().faceCount);',
            "if (r.error.code === 'too-far') print('HalfEdgeMesh');",
        ]);
    });

    it('converts a sweep in radians that is not a simple fraction of pi where it is written', () => {
        const { source } = convert('await draw.arcCenterRadius(m, { center, start, sweep: angle });');
        expect(source).toBe('await draw.arcCenterRadius(m, { center, start, sweepDegrees: (angle) * 180 / Math.PI });');
    });
});
