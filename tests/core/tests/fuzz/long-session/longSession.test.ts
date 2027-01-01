/**
 * The long session: many verb sequences run one after another in one
 * process, nothing reset between them, as a browser tab runs the kernel for
 * hours. The test runner gives every other test file a fresh module graph,
 * while the kernel keeps tables and caches at module level that live as long
 * as the process does; a cache that carries one model's state into another's
 * answer shows here and nowhere else.
 *
 * Each sequence's answer is reduced to a digest with no ids in it (entity
 * ids come from a process-wide counter, so they differ by design): per mesh,
 * its vertex, half-edge and face counts and every vertex position to the
 * last bit, per step done or the refusal code, and the count of each
 * outcome the fuzzer tallies (skipped steps among them).
 *
 *   1. Every sequence runs in order, then every sequence again in reverse
 *      order, in the same module graph. The two digests of a sequence must
 *      agree: the second run comes after every other sequence, the first
 *      after only those before it.
 *   2. `LONG_SESSION_OUT=<file>` writes the first pass's digests.
 *      `LONG_SESSION_ONLY=<i>` runs sequence i alone, and with
 *      `LONG_SESSION_EXPECT=<file>` compares it with the digest written
 *      there: a fresh process against the long session
 *      (`scripts/where-users-run/long-session.mjs` runs both).
 *
 * `LONG_SESSION_SEQUENCES` sets the count (default 6, a minute on a pull
 * request; the nightly where-users-run workflow runs 300).
 * `LONG_SESSION_SEED` sets the seed. A sequence the fuzzer itself fails is
 * not this test's failure (the verb fuzzer and the hunt own those); only a
 * difference between runs is.
 */
import { createHash } from 'node:crypto';
import { readFileSync, writeFileSync } from 'node:fs';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import * as fc from 'fast-check';
import {
    _resetMeshPostconditionGate,
    setMeshPostconditionGate,
    setMeshPostconditionRefusalHandler,
} from '../../../../../packages/kernel/src/core/commands/MeshPostconditionGate';
import type { HalfEdgeMesh } from '../../../../../packages/kernel/src/core/half-edge/HalfEdgeMesh';
import { runVerbSequence, type VerbStep } from '../verb-soak/VerbFuzzer';
import { arbVerbSequence } from '../verb-soak/arbVerbSequence';

const COUNT = Math.max(1, Number.parseInt(process.env.LONG_SESSION_SEQUENCES ?? '6', 10));
const SEED = Number.parseInt(process.env.LONG_SESSION_SEED ?? '20270101', 10);
const ONLY = process.env.LONG_SESSION_ONLY;

const at = (v: { position: { x: number; y: number; z: number } }): string => `${v.position.x},${v.position.y},${v.position.z}`;

/** A face loop as the positions it visits, started at its least position, so the loop's first half-edge does not matter. */
function loopKey(start: HalfEdge | null): string {
    if (!start) return '-';
    const around: string[] = [];
    let h: HalfEdge | null = start;
    do { around.push(at(h.vertex)); h = h.next; } while (h && h !== start && around.length <= 100000);
    const first = around.indexOf([...around].sort()[0]);
    return [...around.slice(first), ...around.slice(0, first)].join(' ');
}

/**
 * The mesh with its ids left out: every vertex position to the last bit,
 * every half-edge as the positions it runs between (which carries the twin
 * pairs and the wires), every face as its loops, and the counts.
 */
function meshDigest(id: string, mesh: HalfEdgeMesh): string {
    const positions = [...mesh.vertices.values()].map(at).sort();
    const halfEdges = [...mesh.halfEdges.values()].map((h) => `${h.twin ? at(h.twin.vertex) : '-'}>${at(h.vertex)}${h.next ? '' : ' wire'}`).sort();
    const faces = [...mesh.faces.values()].map((f) => [loopKey(f.outerLoop), ...f.innerLoops.map(loopKey).sort()].join(' | ')).sort();
    const hash = createHash('sha256').update([positions, halfEdges, faces].map((part) => part.join(';')).join('\n')).digest('hex').slice(0, 16);
    return `${id}:${mesh.vertices.size}/${mesh.halfEdges.size}/${mesh.faces.size}:${hash}`;
}

interface Digest { steps: string[]; outcomes: string[]; meshes: string[]; failure: string | null }

/** One sequence, run, reduced to what must not depend on what ran before it. */
async function digestOf(steps: readonly VerbStep[]): Promise<Digest> {
    const outcomes: string[] = steps.map(() => 'done');
    let meshes: string[] = [];
    const run = await runVerbSequence(steps, {
        undoRedo: true,
        onRefusal: (index, code) => { outcomes[index] = `refused ${code}`; },
        afterStep: (all) => { meshes = [...all].map(([id, mesh]) => meshDigest(id, mesh)); },
    });
    return { steps: outcomes, outcomes: [...run.outcomes].map(([k, n]) => `${k} ${n}`).sort(), meshes, failure: run.failure ? `${run.failure.index} ${run.failure.signature}` : null };
}

const sequences = fc.sample(arbVerbSequence(10), { seed: SEED, numRuns: COUNT });

beforeAll(() => {
    setMeshPostconditionGate(true);
    setMeshPostconditionRefusalHandler(() => {});
});
afterAll(() => { _resetMeshPostconditionGate(); });

describe('long session — verb sequences in one process', () => {
    if (ONLY !== undefined) {
        const i = Number.parseInt(ONLY, 10);
        it(`sequence ${i} alone in a fresh process gives the long session's answer`, async () => {
            const alone = await digestOf(sequences[i]);
            const expectFile = process.env.LONG_SESSION_EXPECT;
            if (process.env.LONG_SESSION_OUT) writeFileSync(process.env.LONG_SESSION_OUT, JSON.stringify({ [i]: alone }));
            if (!expectFile) return;
            const session = (JSON.parse(readFileSync(expectFile, 'utf8')) as Record<string, Digest>)[i];
            expect(alone, `sequence ${i}: ${JSON.stringify(sequences[i])}`).toEqual(session);
        }, 600_000);
        return;
    }

    it(`${COUNT} sequences give the same answers run again after all the others (seed ${SEED})`, async () => {
        const first: Digest[] = [];
        for (const steps of sequences) first.push(await digestOf(steps));
        if (process.env.LONG_SESSION_OUT) writeFileSync(process.env.LONG_SESSION_OUT, JSON.stringify(Object.fromEntries(first.map((d, i) => [i, d]))));
        const differ: string[] = [];
        for (let i = sequences.length - 1; i >= 0; i--) {
            const again = await digestOf(sequences[i]);
            if (JSON.stringify(again) !== JSON.stringify(first[i])) {
                differ.push(`sequence ${i}: ${JSON.stringify(sequences[i])}\n  first:  ${JSON.stringify(first[i])}\n  again:  ${JSON.stringify(again)}`);
            }
        }
        expect(differ.join('\n')).toBe('');
    }, Math.max(120_000, COUNT * 60_000));
});
