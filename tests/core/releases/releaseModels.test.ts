/**
 * Models saved by each published release (`test-models/releases/<version>/`,
 * written by `scripts/release-models/add-release.mjs`) load with today's
 * kernel as they were: valid, the same faces, edges and vertices, the same
 * volume, and saved again they load the same. A file a user saved with an
 * older release must keep opening.
 */
import { readFileSync, readdirSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { beforeAll, describe, expect, it } from 'vitest';
import { computeSignedVolume, isMeshClosed, loadKernel, loadModel, query, saveModel, validate, type Model } from '@commonplace-technologies/kernel';

const DIR = resolve(__dirname, '../../../test-models/releases');

interface Saved {
    readonly counts?: { readonly faces: number; readonly edges: number; readonly vertices: number };
    readonly closed?: boolean;
    readonly volume?: number | null;
    readonly problems?: number | null;
    readonly skipped?: string;
}
interface Manifest { readonly version: string; readonly models: Record<string, Saved> }

/** The scenarios every release folder holds (`scripts/release-models/make.mjs`). */
const SCENARIOS = ['box', 'circle', 'curve', 'curved-panel', 'cylinder', 'box-minus-cylinder', 'folded-sheet', 'revolved', 'rounded-box', 'two-boxes-united'].sort();

const RELEASES = readdirSync(DIR).filter((d) => /^\d+\.\d+\.\d+$/.test(d))
    .sort((a, b) => a.localeCompare(b, undefined, { numeric: true }))
    .map((d) => JSON.parse(readFileSync(join(DIR, d, 'manifest.json'), 'utf8')) as Manifest);

const counts = (m: Model) => { const c = query(m).counts(); return { faces: c.faceCount, edges: c.edgeCount, vertices: c.vertexCount }; };
const load = (doc: unknown): Model => {
    const r = loadModel(doc);
    if (!r.ok) throw new Error(`${r.error.code}: ${r.error.message}`);
    return r.model;
};

beforeAll(async () => { await loadKernel(); });

describe('release models', () => {
    it('has a folder for each release, each built from the same scenarios', () => {
        expect(RELEASES.map((r) => r.version)).toContain('0.1.1');
        for (const r of RELEASES) expect(Object.keys(r.models).sort(), r.version).toEqual(SCENARIOS);
    });

    for (const release of RELEASES) {
        describe(release.version, () => {
            for (const [name, saved] of Object.entries(release.models)) {
                if (saved.skipped) continue;
                it(`${name} loads as it was saved`, () => {
                    const doc = JSON.parse(readFileSync(join(DIR, release.version, `${name}.json`), 'utf8'));
                    const model = load(doc);
                    expect(validate(model).problems.length).toBeLessThanOrEqual(saved.problems ?? 0);
                    expect(counts(model)).toEqual(saved.counts);
                    expect(isMeshClosed(model)).toBe(saved.closed);
                    const sameVolume = (m: Model) => {
                        if (saved.closed && saved.volume != null) expect(Math.abs(computeSignedVolume(m) - saved.volume)).toBeLessThanOrEqual(1e-9 * Math.abs(saved.volume));
                    };
                    sameVolume(model);
                    // Saved again with today's kernel, it loads to the same model.
                    const again = load(JSON.parse(JSON.stringify(saveModel(model))));
                    expect(counts(again)).toEqual(saved.counts);
                    expect(validate(again).problems.length).toBeLessThanOrEqual(saved.problems ?? 0);
                    expect(isMeshClosed(again)).toBe(saved.closed);
                    sameVolume(again);
                });
            }
        });
    }
});
