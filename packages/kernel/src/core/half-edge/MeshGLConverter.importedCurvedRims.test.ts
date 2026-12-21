/**
 * Imported solids whose trimmed-patch and NURBS faces meet along curved
 * rims convert to a closed 2-manifold soup: every directed edge is used
 * once and its reverse once. Before the rim crossings were minted on the
 * shared chord (`splitGridRim`) and T-junctions healed, NIST CTC 01 had
 * 212 such edges, FTC 06 8, FTC 07 1,914 and FTC 10 496, and manifold
 * refused them (Offset push `offset.composer-failed`). CTC 02 kept 29 after
 * that: fins the heal put back, rim crossings the solve could not find
 * minted on the surface, and a rim along one parameter line placed a hair
 * off it. A surface model beside a solid (CTC 02's datum sheet) is open
 * by design and is not checked.
 */
import { beforeAll, describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { readStepBodies } from '../io/generated-import/stepBodies';
import { halfEdgeToMeshGL } from './MeshGLConverter';
import { loadDevelopedArcEvaluator } from './DevelopedArcCore';
import './CurvedSurfaceBuilders';
import { loadKernel } from '../kernelLoad';
import { meshOf } from './ModelTable';

// The bridge installs the T-junction heal, as it does in the app.
const REPO_FILES = 'test-models/cases/files';

beforeAll(async () => { await Promise.all([loadDevelopedArcEvaluator(), loadKernel()]); }, 60_000);

/** Directed edges not paired one-for-one with their reverse. */
function unpairedEdges(tris: ArrayLike<number>): number {
    const n = new Map<string, number>();
    for (let t = 0; t < tris.length / 3; t++) for (let k = 0; k < 3; k++) {
        const e = `${tris[3 * t + k]}>${tris[3 * t + (k + 1) % 3]}`;
        n.set(e, (n.get(e) ?? 0) + 1);
    }
    let bad = 0;
    for (const [e, c] of n) {
        const [a, b] = e.split('>');
        if (c !== 1 || n.get(`${b}>${a}`) !== 1) bad++;
    }
    return bad;
}

describe('imported curved solids convert watertight', () => {
    for (const part of ['nist_ctc_01_asme1_rd', 'nist_ctc_02_asme1_rc', 'nist_ftc_07_asme1_rd']) {
        it(part, async () => {
            const file = `public/nist/${part}.stp`;
            const r = await readStepBodies(new Uint8Array(readFileSync(`${REPO_FILES}/${file}`)));
            if (!r.ok) throw new Error(`${r.error.code}: ${r.error.message}`);
            let solids = 0;
            for (const { model } of r.bodies) {
                const mesh = meshOf(model);
                if ([...mesh.halfEdges.values()].some((h) => !h.face || !h.twin?.face)) continue;
                solids++;
                const kinds = new Set([...mesh.faces.values()].map((f) => f.surface.kind));
                expect(kinds.has('trimmed-patch')).toBe(true);
                expect(unpairedEdges(halfEdgeToMeshGL(mesh, 1).triVerts)).toBe(0);
            }
            expect(solids).toBeGreaterThan(0);
        }, 400_000);
    }
});
