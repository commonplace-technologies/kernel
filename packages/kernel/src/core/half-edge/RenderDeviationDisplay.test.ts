/**
 * Decision 2026-10-21 ("Relative 1e-3"), the viewport: each curve is
 * drawn at its own render deviation, capped by the model's size
 * (`min(own, 1000 · linear)`), so a sphere, a cylinder and a torus draw to
 * the same triangle and edge-point counts at 1e-3×, 1× and 1e3× with
 * `linear` following the model (1e-6 × its diagonal). `linear` is
 * quantized to a power of two in the tessellation cache key: a model that
 * grows a little does not re-tessellate.
 */
import { beforeAll, describe, expect, it } from 'vitest';
import { cylinder, sphere, torus } from './RevolvedSolids.testutil';
import { loadDevelopedArcEvaluator } from './DevelopedArcCore';
import { loadHostPatchImpl } from './HostPatchCore';
import { kernelTessellation, loadTessellationDigest, type TessellationFrame } from './KernelTessellation';
import { displayDeviationOf } from './RenderDeviation';
import type { HalfEdgeMesh } from './HalfEdgeMesh';

beforeAll(async () => {
    await Promise.all([loadDevelopedArcEvaluator(), loadHostPatchImpl(), loadTessellationDigest()]);
});

const SCALES = [1e-3, 1, 1e3] as const;
const SOLIDS: Record<string, (s: number) => HalfEdgeMesh> = {
    sphere: (s) => sphere(s),
    cylinder: (s) => cylinder(s, 2 * s),
    torus: (s) => torus(s, 0.3 * s),
};

const counts = (f: TessellationFrame): [number, number] => [
    f.faces.reduce((n, x) => n + x.triangleVertexCount / 3, 0),
    f.edges.reduce((n, e) => n + e.points.length / 3, 0),
];

describe('viewport tessellation is similar under scaling', () => {
    for (const [name, make] of Object.entries(SOLIDS)) {
        it(`${name}: the same triangle and edge-point counts at every scale`, () => {
            const got = SCALES.map((s) => {
                const mesh = make(s);
                // The context's `linear` for a model of this size.
                const linear = 1e-6 * 3.5 * s;
                return counts(kernelTessellation(mesh)!.frame({ curvature: false, faceDebug: false, linear }));
            });
            expect(got[0]).toEqual(got[1]);
            expect(got[2]).toEqual(got[1]);
        });
    }

    it('a 1.5 mm hole in a 20 mm part is drawn as a circle', () => {
        const mesh = cylinder(1.5e-3, 2e-2);
        const f = kernelTessellation(mesh)!.frame({ curvature: false, faceDebug: false, linear: 1e-6 * 2e-2 });
        const arcs = f.edges.filter((e) => e.curved);
        expect(arcs.length).toBeGreaterThan(0);
        for (const e of arcs) expect(e.points.length / 3).toBeGreaterThanOrEqual(16);
    });

    it('the model-size cap binds only a curve larger than the model', () => {
        const mesh = cylinder(1, 1);
        const arc = [...mesh.halfEdges.values()].find((h) => h.curve.type === 'arc')!;
        // r = 1: own 1e-3; the cap of a 0.1-diagonal context (1e-4) binds.
        expect(displayDeviationOf(arc, 1e-6)).toBeCloseTo(1e-3, 12);
        expect(displayDeviationOf(arc, 1e-7)).toBeCloseTo(1e-4, 12);
    });
});

describe('the cache key holds linear to a power of two', () => {
    it('a small change of linear does not re-tessellate; a doubling does', () => {
        const mesh = cylinder(1, 2);
        const t = kernelTessellation(mesh)!;
        const opts = { curvature: false, faceDebug: false };
        t.frame({ ...opts, linear: 1.1e-6 });
        expect(t.frame({ ...opts, linear: 1.3e-6 }).reemittedFaces).toEqual([]);
        expect(t.frame({ ...opts, linear: 2.4e-6 }).reemittedFaces.length).toBeGreaterThan(0);
    });
});
