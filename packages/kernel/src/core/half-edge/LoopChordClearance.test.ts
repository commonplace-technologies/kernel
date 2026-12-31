/**
 * A ring so narrow that the chords of its circle run past the corners of its
 * hole, cut open by a bar across it: one loop now runs that close to itself
 * (ABC 0007 00071830, a pulley's flange). The fill covered twice the face.
 */
import { beforeAll, expect, it } from 'vitest';
import { exactBoolean } from '../bsp/ExactBoolean';
import { loadExactCarve } from '../bsp/TrimmedRailDrill';
import { loadKernel } from '../kernelLoad';
import { Vector3 } from '../math/linear';
import { arcJSON } from '../scene/RoundPart';
import { addCurvedPolygonPrismShell } from './CuboidBuilder';
import { faceFillTriangles, fillMeasure } from './FaceFillTriangles';
import { flatFaceNormal } from './FaceRegion';
import { checkFacesMeet } from './FacesMeet';
import { HalfEdgeMesh } from './HalfEdgeMesh';

beforeAll(async () => { await loadKernel(); await loadExactCarve(); });

const RADIUS = 28.08, CORNER = 28.065, SIDES = 36, HALF = 0.5;

function prism(points: readonly (readonly [number, number])[], from: number, high: number, round = false): HalfEdgeMesh {
    const at = points.map(([x, y]) => new Vector3(x, y, from)), mesh = new HalfEdgeMesh();
    addCurvedPolygonPrismShell(mesh, at, at.map((p, i) => (round
        ? arcJSON(new Vector3(0, 0, from), new Vector3(0, 0, 1), p, at[(i + 1) % at.length], 1) : { type: 'line' })), high);
    return mesh;
}

function joined(a: HalfEdgeMesh, b: HalfEdgeMesh): HalfEdgeMesh {
    const sum = exactBoolean(a, b, 'union');
    if (sum.kind !== 'exact') throw new Error(`union: ${sum.stage} ${sum.reason}`);
    return sum.mesh;
}

it('fills a ring that a bar cuts open', () => {
    const corners = Array.from({ length: SIDES }, (_, i) => {
        const turn = (2 * Math.PI * (i + 0.5)) / SIDES;
        return [CORNER * Math.cos(turn), CORNER * Math.sin(turn)] as const;
    });
    const spool = joined(prism([[RADIUS * Math.cos(2), RADIUS * Math.sin(2)], [RADIUS * Math.cos(4), RADIUS * Math.sin(4)], [RADIUS * Math.cos(6), RADIUS * Math.sin(6)]], 0, 1, true), prism(corners, 1, 5));
    const mesh = joined(spool, prism([[20, -HALF], [40, -HALF], [40, HALF], [20, HALF]], 1, 3));
    const ring = [...mesh.faces.values()].find((f) => (flatFaceNormal(mesh, f)?.z ?? 0) > 0 && mesh.getFaceVertices(f, 'all').every((v) => Math.abs(v.position.z - 1) < 1e-9))!;
    expect(ring.innerLoops).toHaveLength(0);
    // The circle, less the polygon, less the bar's strip between them (the circle past x = the flat's own distance).
    const flat = CORNER * Math.cos(Math.PI / SIDES), polygon = (SIDES / 2) * CORNER ** 2 * Math.sin((2 * Math.PI) / SIDES);
    const strip = HALF * Math.sqrt(RADIUS ** 2 - HALF ** 2) + RADIUS ** 2 * Math.asin(HALF / RADIUS) - 2 * HALF * flat;
    const area = Math.PI * RADIUS ** 2 - polygon - strip;
    const fill = faceFillTriangles(mesh, ring)!;
    let covered = 0;
    for (let i = 0; i < fill.length; i += 9) covered += fillMeasure(fill.slice(i, i + 9), new Vector3()).vec.length();
    // Chords short of a circle leave some of so narrow a ring out; crossing ones covered it 35 times over.
    expect(Math.abs(covered - area) / area).toBeLessThan(0.2);
    expect(checkFacesMeet(mesh)).toEqual([]);
});
