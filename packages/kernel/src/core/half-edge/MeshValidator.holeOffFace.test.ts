/**
 * Rule 8d reads where a hole lies against its face's plane, not only
 * across it: a saved model whose hole's boundary was lifted off its flat
 * face is reported. No verb makes one; a file edited by hand can hold one.
 */
import { beforeAll, describe, expect, it } from 'vitest';
import '../kernel';
import { loadKernel } from '../kernelLoad';
import { Model } from '../Model';
import { loadModel, saveModel } from '../modelApi';
import { draw, validate } from '../kernelApi';
import { validateMesh } from './MeshValidator';
import { meshOf } from './ModelTable';

beforeAll(async () => { await loadKernel(); });

type Doc = { mesh: { vertices: { id: string; position: number[] }[]; halfEdges: { id: string; vertex: string; tol?: number; curve?: { type: string; center?: number[] } }[]; faces: { innerLoops?: unknown[]; surface?: { kind?: string } }[] } };

/** A 10 × 10 plate with a hole drawn at (3, 3), `round` or square, saved. */
async function plate(round: boolean): Promise<Doc> {
    const m = new Model();
    await draw.rectangle(m, { origin: [0, 0, 0], xAxis: [1, 0, 0], normal: [0, 0, 1], width: 10, depth: 10 });
    if (round) await draw.circle(m, { center: [3, 3, 0], radius: 1, normal: [0, 0, 1] });
    else await draw.rectangle(m, { origin: [2, 2, 0], xAxis: [1, 0, 0], normal: [0, 0, 1], width: 2, depth: 2 });
    return JSON.parse(JSON.stringify(saveModel(m))) as Doc;
}

/** A disc of radius 4 at (5, 5) with a round hole at (3, 3): its outline is curved, and flat (saved with no surface: planar). */
async function disc(): Promise<Doc> {
    const m = new Model();
    await draw.circle(m, { center: [5, 5, 0], radius: 4, normal: [0, 0, 1] });
    await draw.circle(m, { center: [3, 3, 0], radius: 1, normal: [0, 0, 1] });
    return JSON.parse(JSON.stringify(saveModel(m))) as Doc;
}

/** The plate with its holed face stored as `planar`. */
function asPlanar(doc: Doc): Doc {
    for (const f of doc.mesh.faces) if ((f.innerLoops?.length ?? 0) > 0) f.surface = { kind: 'planar' };
    return doc;
}

/** Lifts the hole's vertices and the center of its circle (all within 1.5 of (3, 3)) by `dz`. */
function liftHole(doc: Doc, dz: number): Doc {
    const near = (p: number[]) => Math.hypot(p[0] - 3, p[1] - 3) < 1.5;
    for (const v of doc.mesh.vertices) if (near(v.position)) v.position[2] += dz;
    for (const h of doc.mesh.halfEdges) if (h.curve?.center && near(h.curve.center)) h.curve.center[2] += dz;
    return doc;
}

const problemsOf = (doc: Doc) => {
    const loaded = loadModel(doc as never);
    expect(loaded.ok).toBe(true);
    if (!loaded.ok) return '';
    return validate(loaded.model).problems.map((p) => p.message).join('\n');
};

describe('rule 8d: a hole lifted off its flat face', () => {
    for (const round of [true, false]) {
        const hole = round ? 'round' : 'square';
        it(`has no problem as drawn (${hole})`, async () => {
            expect(problemsOf(await plate(round))).toBe('');
        });
        for (const dz of [50, 0.5]) {
            it(`is reported ${dz} above the plate (${hole})`, async () => {
                expect(problemsOf(liftHole(await plate(round), dz))).toMatch(/innerLoops\[0\].* off the face's plane/);
            });
        }
    }
    it('is reported on a face stored as planar', async () => {
        expect(problemsOf(asPlanar(await plate(true)))).toBe('');
        expect(problemsOf(liftHole(asPlanar(await plate(true)), 0.5))).toMatch(/innerLoops\[0\].* off the face's plane/);
    });
    it('is reported in a face with a curved outline', async () => {
        const d = await disc();
        expect(problemsOf(d)).toBe('');
        expect(problemsOf(liftHole(await disc(), 0.5))).toMatch(/innerLoops\[0\].* off the face's plane/);
    });
    // An imported part (NIST FTC 11: lettering 3.75 microns off its plate) is placed to within its edges' tolerances.
    it('is not reported within the tolerance the model\'s edges carry, and is past it', async () => {
        const tolerant = async (dz: number) => {
            const doc = liftHole(await plate(false), dz);
            doc.mesh.halfEdges.slice(0, 1).forEach((h) => { h.tol = 2e-4; });
            return doc;
        };
        expect(problemsOf(liftHole(await plate(false), 1e-4))).toMatch(/off the face's plane/);
        expect(problemsOf(await tolerant(1e-4))).not.toMatch(/off the face's plane/);
        expect(problemsOf(await tolerant(4e-4))).toMatch(/off the face's plane/);
    });
    // Thingi10K 295749: corners in single precision, the hole no farther off than the outline's own corners are.
    it('is read from the whole outline, which is flat only to the band itself', async () => {
        const uneven = async (corner: number, dz: number) => {
            const doc = liftHole(await plate(false), dz);
            doc.mesh.vertices.filter((v) => Math.hypot(v.position[0] - 3, v.position[1] - 3) > 1.5)[corner].position[2] += 1e-5;
            return doc;
        };
        for (const corner of [0, 1, 2, 3]) {
            expect(problemsOf(await uneven(corner, -1e-5))).not.toMatch(/off the face's plane/);
            expect(problemsOf(await uneven(corner, -5e-5))).toMatch(/off the face's plane/);
        }
    });
    it('is left out of the checks a verb or a reader runs on its own work', async () => {
        const loaded = loadModel(liftHole(await plate(false), 0.5) as never);
        if (!loaded.ok) throw new Error('not loaded');
        expect(validateMesh(meshOf(loaded.model)).join()).not.toMatch(/off the face's plane/);
    });
});
