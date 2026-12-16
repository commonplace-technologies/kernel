/**
 * Every validator rule reads the records that widen a touching decision
 * (an entity tolerance, a trim tube, a glue gap) through `TouchBand.ts`,
 * never on its own. Before the readers were one, the fuzz hunt's largest
 * group of fixes was one question answered two ways: rule 39 read an
 * ellipse's end without the vertex tolerance rule 31 read at an arc's
 * (fuzz hunt 21fbaa7d0a), rule 24 read a vertex's own tolerance and not
 * its edges'. A rule that reads a record directly fails here, naming the
 * file and line; read it through a `TouchBand` reader instead.
 *
 * The rules that check the records themselves (rule 35, the tolerances a
 * model keeps; rule 42, glued seams) read them directly by design and are
 * not audited.
 */
import { readFileSync, readdirSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

/** The validator's rule modules, and the predicates that mirror a rule's band. */
const AUDITED = [
    'MeshValidator.ts',
    'CurveEndChecks.ts', // rules 31, 39
    'PlanarFlatnessRule.ts', // rule 24
    'CoplanarFold.ts', // rule 20
    'DegeneracyRules.ts', // rules 33, 34, 40
    'FoldedBackLoop.ts', // rule 43
    'SelfCrossingLoop.ts',
    'SelfLoopSense.ts', // rule 41
    'HostPatch.ts', // rule 18
    'TrimmedRail.ts', // rule 21
    'TrimmedPatch.ts', // rule 27
    'PatchIntersectionEdge.ts', // rule 28
    'SurfaceIntersectionEdge.ts', // rule 37
    'RowEdge.ts', // rule 38
    'RadialRing.ts', // rule 29
    'PinchedLoops.ts', // rule 32
    'CoincidentFaces.ts', // rule 36
    'SamplingRule.ts',
    'TrimSideRule.ts',
    'KeptSolidChecks.ts',
    'RailPairOfFace.ts', // a rail's end band, rule 31's
    'SeamEndBands.ts', // the imprint's end band (`vertexBand`)
] as const;

/** The rules that check a record itself, and the readers. */
const KEEPERS = ['TouchBand.ts', 'ToleranceRule.ts', 'FlatFaceTolerance.ts', 'GluedSeamRule.ts'] as const;

/** A direct read of a record, or one of the per-rule readers `TouchBand` replaced. */
const DIRECT = /\.tol\b|\.glued\b|\bvertexGlueGap\(|\bedgeGlueGap\(|\bvertexTubes\(|\bseamVertexTolerance\(|\bvertexEndBand\(|paramTrim\??\.tolerance/;

/** The text of a source with its comments blanked, lines kept. */
function code(file: string): string[] {
    const src = readFileSync(fileURLToPath(new URL(`./${file}`, import.meta.url)), 'utf8');
    return src
        .replace(/\/\*[\s\S]*?\*\//g, (c) => c.replace(/[^\n]/g, ' '))
        .replace(/\/\/[^\n]*/g, '')
        .split('\n');
}

describe('TouchBand audit: validator rules read tolerances, tubes and glue gaps through one reader', () => {
    it.each(AUDITED)('%s reads none directly', (file) => {
        const found = code(file).flatMap((line, i) => (DIRECT.test(line) ? [`${file}:${i + 1}: ${line.trim()}`] : []));
        expect(found).toEqual([]);
    });

    it('imports the entity-tolerance readers only from TouchBand', () => {
        const found = AUDITED.flatMap((file) =>
            code(file).flatMap((line, i) =>
                /\b(vertexTolerance|edgeTolerance|largestEdgeTolerance)\b.*from '\.\/ToleranceOps'/.test(line) ? [`${file}:${i + 1}`] : []));
        expect(found).toEqual([]);
    });

    it('every rule module is audited or is a keeper', () => {
        const here = fileURLToPath(new URL('.', import.meta.url));
        const rules = readdirSync(here).filter((f) => /(Rule|Rules|Checks)\.ts$/.test(f));
        const known = new Set<string>([...AUDITED, ...KEEPERS]);
        expect(rules.filter((f) => !known.has(f))).toEqual([]);
    });
});
