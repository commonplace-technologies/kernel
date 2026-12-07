/**
 * One process of the OpenCASCADE Boolean check (scripts/occt/run.mjs).
 * It reads case ids, one per line, on stdin, and writes one JSON line per
 * case on stdout: the case's outcome. The parent holds each case to a time
 * limit and starts a new process when one is stopped.
 *
 * Each case is what a program outside this repository would do with the
 * two packages: read the STEP file (the object first, the tool second),
 * run the Boolean edit on the object with the tool as its operand, and
 * measure the result on the faces' own surfaces. The measures are compared
 * with OpenCASCADE's result of the same Boolean of the same operands.
 */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { createInterface } from 'node:readline';
import { Matrix4 } from 'three';
import {
    computeMassProperties,
    intersect,
    loadKernel,
    meshVerbContext,
    move,
    setMeshPostconditionGate,
    subtract,
    unite,
    validate,
    type HalfEdgeMesh,
} from '@commonplace-technologies/kernel';
import { readStep } from '@commonplace-technologies/kernel-step';
import { type Entry, type Outcome, compareReference } from './compare';

const manifestPath = process.env.OCCT_MANIFEST!;
const cache = process.env.OCCT_CACHE!;
const entries = new Map<string, Entry>(
    (JSON.parse(readFileSync(manifestPath, 'utf8')).entries as Entry[]).map((e) => [e.id, e]),
);

const VERBS = { fuse: unite, cut: subtract, tuc: subtract, common: intersect } as const;

async function runCase(entry: Entry): Promise<Outcome> {
    const start = performance.now();
    const ms = () => Math.round(performance.now() - start);
    const read = await readStep(new Uint8Array(readFileSync(join(cache, entry.file))));
    if (!read.ok) return { id: entry.id, status: 'read-failed', detail: `${read.code}: ${read.message}`, ms: ms() };
    const solids: HalfEdgeMesh[] = [];
    for (const body of read.bodies) {
        if (body.open) continue;
        const placed = read.placements.filter((p) => p.bodyId === body.id);
        if (placed.length > 1) return { id: entry.id, status: 'read-failed', detail: 'a body placed more than once', ms: ms() };
        const matrix = placed[0] ? new Matrix4().fromArray(placed[0].matrix) : null;
        if (matrix && !matrix.equals(new Matrix4())) {
            const moved = await move(meshVerbContext(body.mesh), { matrix });
            if (!moved.ok) return { id: entry.id, status: 'read-failed', detail: `placing a body: ${moved.error?.code}`, ms: ms() };
        }
        solids.push(body.mesh);
    }
    if (solids.length !== 2) return { id: entry.id, status: 'read-failed', detail: `${solids.length} closed solids read, 2 expected`, ms: ms() };

    const step = entry.steps[0];
    const [object, tool] = step.kind === 'tuc' ? [solids[1], solids[0]] : [solids[0], solids[1]];
    const r = await VERBS[step.kind](meshVerbContext(object), { other: tool });
    const empty = !r.ok || object.faces.size === 0;
    if (step.expectEmpty) {
        return empty
            ? { id: entry.id, status: 'ok', ms: ms() }
            : { id: entry.id, status: 'wrong', detail: 'a result where OpenCASCADE has none', ms: ms() };
    }
    if (!r.ok) return { id: entry.id, status: 'refused', detail: r.error?.code ?? 'unknown', ms: ms() };
    const engine = r.value?.engine;
    const faceted = r.value?.faceted ?? 0;
    const problems = validate(object, { expectClosed: true }).problems;
    if (problems.length > 0) return { id: entry.id, status: 'wrong', detail: `validator: ${problems[0].message}`, engine, faceted, ms: ms() };
    const misses = step.reference ? compareReference(computeMassProperties(object), step.reference) : [];
    return misses.length > 0
        ? { id: entry.id, status: 'wrong', detail: misses.join(', '), engine, faceted, ms: ms() }
        : { id: entry.id, status: 'ok', engine, faceted, ms: ms() };
}

async function main(): Promise<void> {
    setMeshPostconditionGate(true);
    await loadKernel();
    process.stdout.write(`@@occt ${JSON.stringify({ ready: true })}\n`);
    for await (const line of createInterface({ input: process.stdin })) {
        const id = line.trim();
        if (!id) continue;
        const entry = entries.get(id);
        let out: Outcome;
        if (!entry) out = { id, status: 'threw', detail: 'not in the manifest', ms: 0 };
        else {
            try {
                out = await runCase(entry);
            } catch (error) {
                out = { id, status: 'threw', detail: String(error instanceof Error ? error.message : error).split('\n')[0], ms: 0 };
            }
        }
        process.stdout.write(`@@occt ${JSON.stringify(out)}\n`);
    }
}

void main();
