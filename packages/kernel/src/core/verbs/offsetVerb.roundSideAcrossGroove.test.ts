/**
 * The round side of a groove, longer than a half turn, pulled across the
 * groove into its far side (ABC 00068336, an engraved arrow). A straight
 * shift of such a wall folds over itself, so what it sweeps is the ring
 * about its own axis, as where it is pushed in (`concentricWallSector`),
 * joined to the solid. Volumes against closed forms.
 */
import { beforeAll, describe, expect, it } from 'vitest';
import { loadKernel, offset } from '../../kernel/index';
import { exactBoolean } from '../bsp/ExactBoolean';
import { addCuboidShell, addPolygonPrismShell, addCurvedPolygonPrismShell } from '../half-edge/CuboidBuilder';
import type { EdgeCurveJSON } from '../half-edge/EdgeCurve';
import { HalfEdgeMesh, type Face } from '../half-edge/HalfEdgeMesh';
import { computeMassProperties } from '../half-edge/MassProperties';
import { validateMesh } from '../half-edge/MeshValidator';
import { meshVerbContext } from '../kernelApi';
import { Vector3 } from '../math/linear';

beforeAll(async () => { await loadKernel(); }, 60_000);

const block = (): HalfEdgeMesh => {
    const mesh = new HalfEdgeMesh();
    addCuboidShell(mesh, { min: new Vector3(-12, -12, 0), max: new Vector3(12, 12, 3) });
    return mesh;
};
/** The part of a ring between radius `r0` and `r1` that runs `turn` from the angle `from` (its outside `turn1` from `from1`), from z = 2 to z = `top`. */
function ring(r0: number, r1: number, from: number, turn: number, top: number, from1 = from, turn1 = turn): HalfEdgeMesh {
    const at = (r: number, a: number): Vector3 => new Vector3(r * Math.cos(a), r * Math.sin(a), top);
    const arc = (radius: number, startAngle: number, sweepAngle: number): EdgeCurveJSON => ({ type: 'arc', center: [0, 0, top], normal: [0, 0, 1], radius, startAngle, sweepAngle, refAxis: [1, 0, 0] });
    const mesh = new HalfEdgeMesh();
    addCurvedPolygonPrismShell(mesh, [at(r1, from1), at(r1, from1 + turn1), at(r0, from + turn), at(r0, from)], [arc(r1, from1, turn1), { type: 'line' }, arc(r0, from + turn, -turn), { type: 'line' }], top - 2, { reverseWinding: true });
    return mesh;
}
function combined(a: HalfEdgeMesh, b: HalfEdgeMesh, op: 'union' | 'difference'): HalfEdgeMesh {
    const r = exactBoolean(a, b, op);
    if (r.kind !== 'exact') throw new Error(r.reason);
    return r.mesh;
}
const less = (a: HalfEdgeMesh, b: HalfEdgeMesh): HalfEdgeMesh => combined(a, b, 'difference');
const volume = (mesh: HalfEdgeMesh): number => computeMassProperties(mesh).volume ?? Number.NaN;
/** How far an end of the groove leans off the radius: its side runs through (0, 5.5) and (LEAN, 6.5). */
const LEAN = 0.05;
/** The groove 1 deep in the block's top, between radius 5 and 6, an arrowhead 2 wide at either end of it. */
function grooved(): HalfEdgeMesh {
    const outline = [[-LEAN, 4.5], [1, 4.5], [1, 6.5], [LEAN, 6.5]];
    const ends = [outline, outline.map(([x, y]) => [y, x]).reverse()].map((points) => {
        const end = new HalfEdgeMesh();
        addPolygonPrismShell(end, points.map(([x, y]) => new Vector3(x, y, 2)), 2);
        return end;
    });
    return [ring(5, 6, Math.PI / 2 - 0.1, 1.5 * Math.PI + 0.2, 4), ...ends].reduce(less, block());
}
const inner = (mesh: HalfEdgeMesh): Face => [...mesh.faces.values()].find((f) => {
    const arcs = mesh.getFaceHalfEdges(f).flatMap((h) => (h.curve.type === 'arc' ? [h.curve] : []));
    return arcs.length === 2 && arcs.every((c) => Math.abs(c.radius - 5) < 1e-9);
})!;
async function pulled(mesh: HalfEdgeMesh, distance: number): Promise<number> {
    const done = await offset(meshVerbContext(mesh), { mode: 'push', faceIds: [inner(mesh).id], distance });
    expect(done.ok ? null : done.error.message).toBeNull();
    expect(validateMesh(mesh, '+1', { expectClosed: true, checkFacesMeet: true })).toEqual([]);
    return volume(mesh);
}

describe('the inner side of a groove three quarters of a turn long, an arrowhead at either end', () => {
    /** Where the side ends once its radius is `r`: that circle and the arrowhead's line x = LEAN (y - 5.5). */
    const from = (r: number): number => {
        const m = LEAN, y = (5.5 * m * m + Math.sqrt((1 + m * m) * r * r - (5.5 * m) ** 2)) / (1 + m * m);
        return Math.atan2(y, m * (y - 5.5));
    };
    const turn = (r: number): number => 2.5 * Math.PI - 2 * from(r);
    /** The groove less what the side sweeps, out to `r`, its ends in the planes of the arrowheads. */
    const joined = (mesh: HalfEdgeMesh, r: number): number => volume(combined(mesh, ring(5, r, from(5), turn(5), 3, from(r), turn(r)), 'union'));

    it('pulled past the far side, the groove is filled between its ends', async () => {
        expect(await pulled(grooved(), 3)).toBeCloseTo(joined(grooved(), 8), 6);
    });

    it('pulled into a pocket past the far side, the pocket keeps what the side did not reach', async () => {
        const pocket = new HalfEdgeMesh();
        addCuboidShell(pocket, { min: new Vector3(-10, -1, 2), max: new Vector3(-5.5, 1, 4) });
        const mesh = less(grooved(), pocket);
        const kept = 20 - Math.sqrt(63) - 64 * Math.asin(1 / 8);
        const expected = joined(grooved(), 8) - kept;
        expect(await pulled(mesh, 3)).toBeCloseTo(expected, 6);
    });
});
