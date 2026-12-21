/**
 * ADR-108 K4 — the live compositor's converter emits a grid-kind face (a
 * rational bicubic patch, a NURBS surface, a tangent developable) on its
 * own cells, sharing its rim with the faces across it. It used to fill such
 * a face flat, as a fan over its corners: a closed solid with a grid face
 * composed to the wrong solid (the dome box's volume read 24.40 against
 * 25.32).
 *
 * Truth: each fixture's volume in closed form or by the testutil's
 * quadrature; every soup point on the top by the fixture's independent
 * inverse (`offTop`). Three frames.
 */
import { beforeAll, describe, expect, it } from 'vitest';
import { Vector3 } from '../math/linear';
import type { HalfEdgeMesh } from './HalfEdgeMesh';
import { halfEdgeToMeshGL } from './MeshGLConverter';
import { loadDevelopedArcEvaluator } from './DevelopedArcCore';
import { FRAMES, bicubicDomeBox, nurbsDomeBox, offTop, tangentDevelopableBox, type Frame, type GridSolid } from '../bsp/GridSolids.testutil';
import { meshRenderDeviation } from './RenderDeviation';

beforeAll(async () => { await loadDevelopedArcEvaluator(); });

function soup(mesh: HalfEdgeMesh): { open: number; volume: number; points: Vector3[] } {
    const s = halfEdgeToMeshGL(mesh, 1);
    const p = s.vertProperties, t = s.triVerts;
    const half = new Map<string, number>();
    let v6 = 0;
    for (let i = 0; i < t.length; i += 3) {
        const a = new Vector3().fromArray(p, 3 * t[i]), b = new Vector3().fromArray(p, 3 * t[i + 1]), c = new Vector3().fromArray(p, 3 * t[i + 2]);
        v6 += a.dot(b.cross(c));
        for (const [x, y] of [[t[i], t[i + 1]], [t[i + 1], t[i + 2]], [t[i + 2], t[i]]]) {
            const rev = `${y}>${x}`;
            if (half.has(rev)) { const n = half.get(rev)! - 1; if (n) half.set(rev, n); else half.delete(rev); }
            else half.set(`${x}>${y}`, (half.get(`${x}>${y}`) ?? 0) + 1);
        }
    }
    const points: Vector3[] = [];
    for (let i = 0; i < p.length; i += 3) points.push(new Vector3(p[i], p[i + 1], p[i + 2]));
    return { open: half.size, volume: v6 / 6, points };
}

const CASES: Array<[string, (f: Frame) => GridSolid]> = [
    ['bicubic patch', (f) => bicubicDomeBox(f)],
    ['rational bicubic patch', (f) => bicubicDomeBox(f, true)],
    ['NURBS surface', nurbsDomeBox],
    ['tangent developable', tangentDevelopableBox],
];

describe.each(FRAMES)('ADR-108 K4 — the compositor emits a grid-kind face on its cells — $name', (f) => {
    it.each(CASES)('%s: a closed watertight soup of the solid\'s volume', (_, make) => {
        const s = make(f);
        const r = soup(s.mesh);
        expect(r.open).toBe(0);
        // The soup's chords sag inside a convex top by up to the render
        // deviation of its surfaces (1e-3 of each one's own size), over
        // the top's 6 × 6 area.
        expect(Math.abs(r.volume - s.volume)).toBeLessThan(meshRenderDeviation(s.mesh) * 6 * 6 * f.k ** 2 + 1e-9 * s.volume);
    });

    it.each(CASES)('%s: the top\'s soup points are on the top', (_, make) => {
        const s = make(f);
        const top = s.grid[0];
        const ids = new Map([[top.id, 1]]);
        const out = halfEdgeToMeshGL(s.mesh, 1, new Set([top.id]), ids);
        const exact = 1e-9 * (s.scale + f.map(new Vector3()).length());
        for (let i = 0; i < out.vertProperties.length; i += 3) {
            const p = new Vector3(out.vertProperties[i], out.vertProperties[i + 1], out.vertProperties[i + 2]);
            // float32 positions: the rounding of a coordinate of this size
            // (it can put a rim point a rounding outside the footprint).
            const round = 4e-7 * (Math.abs(p.x) + Math.abs(p.y) + Math.abs(p.z));
            expect(offTop(s, p, round / f.k + 1e-9)).toBeLessThan(exact + round);
        }
    });
});
