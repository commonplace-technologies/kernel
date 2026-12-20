import { describe, expect, it } from 'vitest';
import { paperFit } from '../paperFitApi';
import { paperModel, unfold } from '../../../kernel/src/core/kernelApi';
import type { SurfaceFitPatch } from '../surfaceFitApi';
import { meshOf } from '../../../kernel/src/core/half-edge/ModelTable';

type P = { x: number; y: number; z: number };

/** A box's six sides as a triangle soup, which `paperFit` welds into six planes joined by glued seams. */
function boxSoup(a: number, b: number, c: number): SurfaceFitPatch {
    const points: P[] = [], triangles: [number, number, number][] = [];
    const quad = (p: P[]) => { const k = points.length; points.push(...p); triangles.push([k, k + 1, k + 2], [k, k + 2, k + 3]); };
    const v = (x: number, y: number, z: number): P => ({ x: x * a, y: y * b, z: z * c });
    quad([v(0, 0, 0), v(0, 1, 0), v(1, 1, 0), v(1, 0, 0)]);
    quad([v(0, 0, 1), v(1, 0, 1), v(1, 1, 1), v(0, 1, 1)]);
    quad([v(0, 0, 0), v(1, 0, 0), v(1, 0, 1), v(0, 0, 1)]);
    quad([v(0, 1, 0), v(0, 1, 1), v(1, 1, 1), v(1, 1, 0)]);
    quad([v(0, 0, 0), v(0, 0, 1), v(0, 1, 1), v(0, 1, 0)]);
    quad([v(1, 0, 0), v(1, 1, 0), v(1, 1, 1), v(1, 0, 1)]);
    return { points, triangles };
}

function sheet() {
    const r = paperFit(boxSoup(2, 3, 1), { gap: 0.001 });
    if (!r.ok) throw new Error(r.error.message);
    return meshOf(r.model);
}

describe('glued seams that fold (ADR-308)', () => {
    it('are cut by default, and fold into one net where both sides lay flat alike', () => {
        const mesh = sheet();
        expect(unfold(mesh).islands).toHaveLength(6);
        const net = unfold(mesh, undefined, { foldGlued: { within: 1e-6 } });
        expect(net.islands).toHaveLength(1);
        const edges = net.islands[0].pieces.flatMap((p) => p.edges);
        // A box's net: five of its twelve edges fold, each at a right angle; the other seven are cut, on both sides.
        const folds = edges.filter((e) => e.role === 'fold');
        expect(folds).toHaveLength(10);
        for (const f of folds) expect(Math.abs(f.foldDegrees ?? 0)).toBeCloseTo(90, 6);
        expect(edges.filter((e) => e.role === 'cut')).toHaveLength(14);
    });

    it('stay cut along a run shorter than the shortest asked', () => {
        const mesh = sheet();
        // Every side of the 2 × 3 × 1 box is shorter than 4.
        expect(unfold(mesh, undefined, { foldGlued: { within: 1e-6, shortest: 4 } }).islands).toHaveLength(6);
        // Only the 3-long sides fold: the 2 × 1 ends stay apart, the four 3-long sides make one band.
        const long = unfold(mesh, undefined, { foldGlued: { within: 1e-6, shortest: 2.5 } });
        expect(long.islands.map((i) => i.pieces.length).sort()).toEqual([1, 1, 4]);
    });

    it('carry through paperModel: fewer parts, and a folded run is no numbered seam', () => {
        const mesh = sheet();
        const cut = paperModel(mesh), folded = paperModel(mesh, undefined, { foldGlued: { within: 1e-6 } });
        expect(cut.pattern.islands).toHaveLength(6);
        expect(folded.pattern.islands).toHaveLength(1);
        expect(folded.numbering.seams.length).toBeLessThan(cut.numbering.seams.length);
    });
});
