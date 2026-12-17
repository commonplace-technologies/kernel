/**
 * A pattern's chord budget is its part's, not the model's (2026-12-12):
 * an 80 mm can lid in a model that also holds a box 20 m away was drawn
 * as a decagon 2 mm off its circle, with a glue flap on every chord.
 */
import { beforeAll, describe, expect, it } from 'vitest';
import { Vector3 } from '../math/linear';
import { HalfEdgeMesh } from '../half-edge/HalfEdgeMesh';
import { addPolygonPrismShell } from '../half-edge/CuboidBuilder';
import { loadKernel } from '../kernelLoad';
import { draw, meshVerbContext, offset } from '../kernelApi';
import { unfoldFaces, type Pattern } from './Unfolding';
import { patternDeviation } from './FlatPattern';
import { partDeviation } from './PatternBudget';
import { makeDevelopable, makeDevelopableParams } from '../verbs/developableVerb';
import { loadDevelopedArcEvaluator } from '../half-edge/DevelopedArcCore';

beforeAll(async () => { await loadKernel(); await loadDevelopedArcEvaluator(); });

async function can(): Promise<HalfEdgeMesh> {
    const mesh = new HalfEdgeMesh();
    const ctx = meshVerbContext(mesh);
    expect((await draw.circle(ctx, { center: [0, 0, 0], radius: 0.04, normal: [0, 0, 1] })).ok).toBe(true);
    const lid = [...mesh.faces.values()][0];
    expect((await offset(ctx, { mode: 'push', faceIds: [lid.id], distance: 0.1 })).ok).toBe(true);
    return mesh;
}

/** The lids' rims: the runs of the planar pieces that are not straight. */
function lidRims(p: Pattern): (readonly (readonly [number, number])[])[] {
    return p.islands.flatMap((i) => i.pieces).filter((pc) => pc.method === 'planar')
        .flatMap((pc) => pc.edges.filter((e) => e.path.length > 2).map((e) => e.path));
}

/** Largest gap between a closed run's chords and the circle through its points. */
function circleSag(run: readonly (readonly [number, number])[], r: number): number {
    const n = run.length - 1;
    const cx = run.slice(0, n).reduce((s, q) => s + q[0], 0) / n, cy = run.slice(0, n).reduce((s, q) => s + q[1], 0) / n;
    let sag = 0;
    for (let i = 1; i < run.length; i++) {
        const mx = (run[i][0] + run[i - 1][0]) / 2, my = (run[i][1] + run[i - 1][1]) / 2;
        sag = Math.max(sag, r - Math.hypot(mx - cx, my - cy));
    }
    return sag;
}

describe('flat pattern chord budget per part', () => {
    it('draws a lid alike alone and beside a far part', async () => {
        const alone = await can();
        const crowded = await can();
        addPolygonPrismShell(crowded, [new Vector3(20, 0, 0), new Vector3(20.1, 0, 0), new Vector3(20.1, 0.1, 0), new Vector3(20, 0.1, 0)], 0.1);
        const a = lidRims(unfoldFaces(alone, undefined, { exactOnly: true }));
        const b = lidRims(unfoldFaces(crowded, undefined, { exactOnly: true }));
        expect(a.length).toBe(2);
        expect(b.map((r) => r.length)).toEqual(a.map((r) => r.length));
        // Within the can's own budget, a tenth of a millimeter per meter of the can.
        const lid = [...crowded.faces.values()].find((f) => f.surface.kind === 'planar' && Math.abs(f.outerLoop!.vertex.position.z) < 1e-9)!;
        const budget = partDeviation(crowded, lid);
        expect(budget).toBeLessThan(patternDeviation(crowded) / 100);
        for (const r of b) expect(circleSag(r, 0.04)).toBeLessThanOrEqual(budget * (1 + 1e-6));
        // The wall still hinges to both lids (no cut seam where they meet).
        const net = unfoldFaces(crowded, [...crowded.faces.keys()].filter((id) => {
            const f = crowded.faces.get(id)!;
            return f.outerLoop!.vertex.position.x < 1;
        }));
        expect(net.islands.length).toBe(1);
    });

    it('reads the budget once per shell inside a pattern and per call outside one', async () => {
        const mesh = await can();
        const faces = [...mesh.faces.values()];
        const each = faces.map((f) => partDeviation(mesh, f));
        expect(new Set(each).size).toBe(1);
    });

    // A part's box grown by its Bézier control polygons
    // was larger than the model's vertex box, so a model of one part was
    // drawn with coarser chords than before per-part budgets.
    it('keeps the model budget for a model of one part with curved rails', async () => {
        const mesh = new HalfEdgeMesh();
        const ctx = meshVerbContext(mesh);
        const made = await makeDevelopable(ctx, makeDevelopableParams.parse({
            kind: 'rail',
            rail: [[-0.175, 0, 0], [-0.175, 0.7, 0.2], [-0.175, -0.5, 0.6], [-0.175, -0.1, 0.85]],
            family: { kind: 'cylindrical', offset: [0.35, 0, 0] },
        }));
        expect(made.ok).toBe(true);
        const sheet = [...mesh.faces.keys()][0];
        expect((await offset(ctx, { mode: 'push', faceIds: [sheet], distance: 0.07 })).ok).toBe(true);
        const whole = patternDeviation(mesh);
        for (const face of mesh.faces.values()) expect(partDeviation(mesh, face)).toBe(whole);
    });
});
