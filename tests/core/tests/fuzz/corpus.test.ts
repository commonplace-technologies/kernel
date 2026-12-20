/**
 * ADR-018 Phase 1 — corpus replay.
 *
 * Iterates every JSON file under `tests/core/tests/fuzz/corpus/`,
 * deserializes the saved mesh + sequence, replays through
 * `runSequence`, and asserts the failure that originally triggered
 * the corpus entry no longer reproduces. A successful replay means
 * the underlying bug is still fixed; a failure means the regression
 * is back.
 *
 * The corpus directory starts empty — entries get added by hand
 * after a fuzz run finds + minimizes a real bug. See the directory's
 * README for the format and ingestion workflow.
 *
 * This test file participates in the regular `npm test` run (no
 * special script needed) so every PR re-checks every minimized
 * regression.
 */
import { describe, it, expect } from 'vitest';
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { HalfEdgeMesh } from '../../../../packages/kernel/src/core/half-edge/HalfEdgeMesh';
import { runSequence, type CorpusEntry } from './GeometricFuzzer';
import { PHASE_2_ALPHABET } from './operations';

const CORPUS_DIR = fileURLToPath(new URL('./corpus/', import.meta.url));

function listCorpusEntries(): { file: string; entry: CorpusEntry }[] {
    let names: string[];
    try {
        names = readdirSync(CORPUS_DIR);
    } catch {
        // Directory missing entirely — treat as empty corpus.
        return [];
    }
    const out: { file: string; entry: CorpusEntry }[] = [];
    for (const name of names) {
        if (!name.endsWith('.json')) continue;
        const full = join(CORPUS_DIR, name);
        const raw = readFileSync(full, 'utf-8');
        const entry = JSON.parse(raw) as CorpusEntry;
        out.push({ file: name, entry });
    }
    // Stable order — alphabetical by filename.
    out.sort((a, b) => a.file.localeCompare(b.file));
    return out;
}

describe('ADR-018 fuzzer corpus — every minimized failure stays fixed', () => {
    const entries = listCorpusEntries();
    if (entries.length === 0) {
        it('corpus is empty (no minimized failures pinned yet)', () => {
            // First-run state. As soon as the fuzzer surfaces a real
            // bug and a developer commits the minimized JSON, this
            // test gets replaced by the per-entry replays below.
            expect(entries.length).toBe(0);
        });
        return;
    }

    for (const { file, entry } of entries) {
        it(`replays ${file} — ${entry.description} (${entry.discoveredAt})`, () => {
            const mesh = new HalfEdgeMesh();
            // eslint-disable-next-line @typescript-eslint/no-explicit-any
            mesh.fromJSON(entry.meshStartJSON as any);

            const result = runSequence(mesh, entry.sequence, PHASE_2_ALPHABET);

            if (result.failure) {
                throw new Error(
                    `Corpus regression: ${file} (${entry.description}) still fails.\n` +
                    `Step ${result.failure.opIndex} (${result.failure.opName}) ` +
                    `kind=${result.failure.kind}:\n` +
                    result.failure.errors.map((e) => `  - ${e}`).join('\n'),
                );
            }
            // Pass — the fix held.
            expect(result.failure).toBeNull();
        });
    }
});
