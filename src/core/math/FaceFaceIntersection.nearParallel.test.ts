/**
 * Two rail-pair walls whose rulings are nearly parallel (ABC 00068452: the
 * part's cylinder and a push cutter's wall swept from an arc, rulings 3°
 * apart). ADR-106's grid trace sees no sign change, since the rulings meet
 * over a sliver of its `(u, s)` square narrower than a cell, and it reported
 * no curve. The march solves the pair instead.
 */
import { beforeAll, describe, expect, it } from 'vitest';
import { Vector3 } from './linear';
import { HalfEdgeMesh, type Face } from '../half-edge/HalfEdgeMesh';
import type { ArcCurve } from '../half-edge/EdgeCurve';
import { LINE_CURVE } from '../half-edge/EdgeCurve';
import { loadHostPatchImpl } from '../half-edge/HostPatchCore';
import { railPairPoint, type RailPairValue } from './RailPairSurface';
import { FRAMES, handFace } from './CurveSurfaceIntersection.testutil';
import { faceFaceCurvesNow } from './FaceFaceIntersection';

beforeAll(async () => { await loadHostPatchImpl(); });

/** A trimmed-rail wall between two arcs about the z axis through `c` (local), radii `r0` at z = 0 and `r1` at z = `h`. */
function wall(map: (p: Vector3) => Vector3, dir: (v: Vector3) => Vector3, k: number, c: Vector3, r0: number, r1: number, h: number, start: number, sweep: number): Face {
    const axis = dir(new Vector3(0, 0, 1)), ref = dir(new Vector3(1, 0, 0));
    const arc = (z: number, r: number, from: number, to: number): ArcCurve => ({
        type: 'arc', center: map(c.clone().setZ(z)), normal: axis.clone(), refAxis: ref.clone(), radius: r * k, startAngle: start + from * sweep, sweepAngle: (to - from) * sweep,
    });
    const rails: RailPairValue = { railA: arc(0, r0, 0, 1), railB: arc(h, r1, 0, 1) };
    const S = (u: number, v: number) => railPairPoint(rails, u, v);
    return handFace(
        new HalfEdgeMesh(), [S(0, 0), S(1, 0), S(1, 1), S(0, 1)],
        () => ({ kind: 'trimmed-rail', rails, sourceKind: 'ruled' }),
        { curves: [arc(0, r0, 0, 1), LINE_CURVE, arc(h, r1, 1, 0), LINE_CURVE] },
    );
}

describe('rail-pair walls with nearly parallel rulings', () => {
    for (const f of FRAMES) {
        it(`a short cylinder and a wall 2.9° off it meet along a curve (${f.name})`, () => {
            const map = (p: Vector3) => f.map(p), dir = (v: Vector3) => f.dir(v);
            // A band of the cylinder r = 2 about the origin, 0.1 high, and a wall
            // about (3, 0) widening from 2.2 to 2.205 over it: they cross near
            // angle 47° of the first, along a curve 0.1 long.
            const a = wall(map, dir, f.k, new Vector3(0, 0, 0), 2, 2, 0.1, 0, 1.5 * Math.PI);
            const b = wall(map, dir, f.k, new Vector3(3, 0, 0), 2.2, 2.205, 0.1, (2 / 3) * Math.PI, (2 / 3) * Math.PI);
            const res = faceFaceCurvesNow(a, b);
            if (res.kind !== 'intersection') throw new Error(res.kind);
            expect(res.curves.length).toBe(1);
            // Every point is on the cylinder.
            const c = res.curves[0];
            for (let i = 0; i <= 8; i++) {
                const p = c.point(i / 8);
                const q = p.clone().sub(f.map(new Vector3()));
                const axis = f.dir(new Vector3(0, 0, 1));
                expect(Math.abs(q.addScaledVector(axis, -q.dot(axis)).length() - 2 * f.k)).toBeLessThan(1e-6 * f.k);
            }
        });
    }
});
