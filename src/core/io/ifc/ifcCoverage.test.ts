/**
 * The coverage table (`ifcCoverage.ts`) against the schemas' list of
 * geometry entities and the reader's own code, and `src/kernel-ifc/COVERAGE.md`
 * as the table writes it. `IFC_COVERAGE_WRITE=1` writes the file.
 */
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { IFC_COVERAGE, type IfcCoverageStatus } from './ifcCoverage';

const ROOT = join(__dirname, '../../../..');
const LIST = JSON.parse(readFileSync(join(ROOT, 'test-models/corpus/ifc/standards/geometry-entities.json'), 'utf8')) as {
    entities: Record<string, { schemas: string[]; supertype: string; corpusFiles: number }>;
    referenceView43OutOfScope: string[];
    corpus: { files: number };
};
const SOURCES = ['ifcReader.ts', 'ifcProfile.ts', 'ifcSolids.ts', 'ifcModel.ts', 'ifcCsg.ts', 'ifcAdvancedBrep.ts', 'ifcLinearPlacement.ts'].map((f) => readFileSync(join(__dirname, f), 'utf8')).join('\n');
const DOC = join(ROOT, 'src/kernel-ifc/COVERAGE.md');

/** Whether the reader's code names the entity in a `case`. */
const hasCase = (name: string) => SOURCES.includes(`case '${name.toUpperCase()}'`);
/** Whether the reader's code names the entity at all. */
const named = (name: string) => SOURCES.includes(`'${name.toUpperCase()}'`);

const HEADINGS: [IfcCoverageStatus, string, string][] = [
    ['exact', 'Read exactly', 'Body items read as the file states them: flat faces stay flat and arcs stay arcs.'],
    ['faces', 'Read as the faces the file gives', 'Faceted bodies: each face as written, or as triangles over its own points where it is not flat (rule BRP003).'],
    ['within', 'Read inside the items above', 'Profiles, curves, points, placements and the topology of faceted bodies, read where an item above uses them.'],
    ['refused', 'Not read yet', 'Refused by name with a reason and counted in the result, never approximated. An element whose body is refused is still listed, with no body.'],
    ['other', 'Not body geometry', 'Annotation, presentation, other representations and alignment geometry. The reader builds bodies only.'],
];

const SCHEMA_SHORT: Record<string, string> = { IFC2X3: '2x3', IFC4: '4', IFC4X3_ADD2: '4.3' };

function render(): string {
    const rv = new Set(LIST.referenceView43OutOfScope);
    const counts = Object.fromEntries(HEADINGS.map(([s]) => [s, Object.values(IFC_COVERAGE).filter(([t]) => t === s).length]));
    const total = Object.keys(IFC_COVERAGE).length;
    let md = `# kernel-ifc: what it reads

Every geometry entity in IFC2x3, IFC4 and IFC 4.3 (each concrete subtype of \`IfcRepresentationItem\` and \`IfcProfileDef\`, ${total} in all), and what \`readIfc\` does with it. Generated from \`src/core/io/ifc/ifcCoverage.ts\`, which a test holds to the schemas' list and to the reader's code; do not edit by hand.

- **Corpus files** counts the ${LIST.corpus.files} files of the IFC corpus suite that hold the entity (\`test-models/corpus/ifc\`).
- **RV 4.3** marks the entities buildingSMART's rule IFC430 does not list as outside the IFC 4.3 Reference View, the narrowest exchange it certifies.

| | Entities |
|---|---|
${HEADINGS.map(([s, h]) => `| ${h} | ${counts[s]} |`).join('\n')}

Files that break one of buildingSMART's normative rules are read as \`src/core/io/ifc/ifcRules.ts\` says, and each break is counted by its rule code in \`stats.rules\`.
`;
    for (const [status, heading, about] of HEADINGS) {
        const rows = Object.entries(IFC_COVERAGE).filter(([, [s]]) => s === status)
            .sort(([a], [b]) => (LIST.entities[b].corpusFiles - LIST.entities[a].corpusFiles) || a.localeCompare(b));
        md += `\n## ${heading}\n\n${about}\n\n| Entity | Schemas | Corpus files | RV 4.3 | Note |\n|---|---|---:|:---:|---|\n`;
        for (const [name, [, note]] of rows) {
            const e = LIST.entities[name];
            const schemas = e.schemas.map((s) => SCHEMA_SHORT[s]).join(', ');
            const inRv = e.schemas.includes('IFC4X3_ADD2') && !rv.has(name) ? '●' : '';
            md += `| \`${name}\` | ${schemas} | ${e.corpusFiles || ''} | ${inRv} | ${note ?? ''} |\n`;
        }
    }
    return md;
}

describe('IFC coverage table', () => {
    it('names every geometry entity of the three schemas, and nothing else', () => {
        expect(Object.keys(IFC_COVERAGE).sort()).toEqual(Object.keys(LIST.entities).sort());
    });

    it('a body item read is named in the reader\'s code, and an item refused is no case of it', () => {
        // A case that refuses with its own reason: a B-rep's voids (a set of one or more) are not carried yet.
        const refusedInCase = new Set(['IfcFacetedBrepWithVoids']);
        for (const [name, [status]] of Object.entries(IFC_COVERAGE)) {
            if (status === 'exact' || status === 'faces') expect(named(name), name).toBe(true);
            if ((status === 'refused' || status === 'other') && !refusedInCase.has(name)) expect(hasCase(name), name).toBe(false);
        }
    });

    it('an entity read inside another is named in the reader\'s code', () => {
        // Read by position, never named: a point list's points, a vector's direction.
        const unnamed = new Set(['IfcVector', 'IfcAxis1Placement']);
        for (const [name, [status]] of Object.entries(IFC_COVERAGE)) {
            if (status === 'within' && !unnamed.has(name)) expect(named(name), name).toBe(true);
        }
    });

    it('COVERAGE.md is the table as written', () => {
        const md = render();
        if (process.env.IFC_COVERAGE_WRITE) writeFileSync(DOC, md);
        expect(readFileSync(DOC, 'utf8')).toBe(md);
    });
});
