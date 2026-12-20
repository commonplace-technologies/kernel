/**
 * Revolve-push soak, 2026-12-13: a circle drawn in the plane y = 2, beside
 * a box whose back face is turned 1e-7 rad off that plane. The circle meets
 * the face's bottom edge, so it is drawn as three arcs (`circleArcs`); its
 * first point resolves onto that edge within the weld, 5e-8 off the
 * circle. The arcs ended at the circle's own points, so both arcs at that
 * vertex missed it by more than validator rule 31's band and the draw was
 * refused. The vertex now takes the gap as its tolerance (ADR-126 D4), as
 * a crossing off the arc already did (`toleranceForCrossingOffArc`).
 */
import { afterAll, beforeAll, expect, it } from 'vitest';
import {
    _resetMeshPostconditionGate,
    setMeshPostconditionGate,
    setMeshPostconditionRefusalHandler,
} from '../commands/MeshPostconditionGate';
import { HalfEdgeMesh } from '../half-edge/HalfEdgeMesh';
import { Vector3 } from '../math/linear';
import { validateMesh } from '../half-edge/MeshValidator';
import { draw, MeshHistory } from '../../kernel';
import { meshVerbContext } from '../kernelApi';

beforeAll(() => {
    setMeshPostconditionGate(true);
    setMeshPostconditionRefusalHandler(() => {});
});
afterAll(() => { _resetMeshPostconditionGate(); });

it('a circle whose point resolves onto a hair-turned edge near it is drawn', async () => {
    const mesh = new HalfEdgeMesh();
    const ctx = meshVerbContext(mesh, new MeshHistory());
    const turn = 1e-7;
    const o: [number, number, number] = [1.5, 1, 1];
    const ax = [3 * Math.cos(turn), 3 * Math.sin(turn), 0];
    const ay = [-Math.sin(turn), Math.cos(turn), 0];
    const at = (a: number, b: number): [number, number, number] =>
        [o[0] + a * ax[0] + b * ay[0], o[1] + a * ax[1] + b * ay[1], o[2]];
    const box = await draw.cuboid(ctx, { base: { shape: 'rectangle', corners: [at(0, 0), at(1, 0), at(1, 1), at(0, 1)] }, height: 1.5 });
    expect(box.ok).toBe(true);
    const circle = await draw.circle(ctx, { center: [3, 2, 1], radius: 1, normal: [0, 1, 0] });
    expect(circle.ok, JSON.stringify(circle.notices)).toBe(true);
    expect(validateMesh(mesh)).toEqual([]);
    // The circle's first point, (2, 2, 1), lies on the turned edge's vertex
    // 5e-8 off the circle, and that vertex holds the gap.
    const v = [...mesh.vertices.values()].find((u) => u.position.distanceTo(new Vector3(2, 2, 1)) < 1e-6);
    expect(v?.tol).toBeGreaterThan(4e-8);
});
