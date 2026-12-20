/**
 * ADR-113 B0 — every face falls in one of the four D3 classes, read off
 * its surface: planar, developable (one bent sheet), twisted ruled
 * (strips), doubly curved (gores or ribs).
 */
import { describe, it, expect } from 'vitest';
import { Vector3 } from '../math/linear';
import { HalfEdgeMesh, type Face, type HalfEdge } from '../half-edge/HalfEdgeMesh';
import type { ArcCurve } from '../half-edge/EdgeCurve';
import { addCuboidShell } from '../half-edge/CuboidBuilder';
import { setEdgeCurve } from '../half-edge/RadialRingCore';
import { fillFrameWithPatch } from '../half-edge/PatchFill';
import { buildClassOf } from './Buildability';

const UP = new Vector3(0, 0, 1);
const DEG = Math.PI / 180;

/** The arc of `sweep` from `a` to `b` in their vertical plane, bowed up. */
function bowedArc(a: Vector3, b: Vector3, sweep: number): ArcCurve {
    const half = sweep / 2;
    const r = a.distanceTo(b) / (2 * Math.sin(half));
    const center = a.clone().add(b).multiplyScalar(0.5).addScaledVector(UP, -r * Math.cos(half));
    const ref = a.clone().sub(center).divideScalar(r);
    const toB = b.clone().sub(center).divideScalar(r);
    const bin = toB.addScaledVector(ref, -Math.cos(sweep)).divideScalar(Math.sin(sweep));
    return { type: 'arc', center, normal: ref.clone().cross(bin).normalize(), radius: r, startAngle: 0, sweepAngle: sweep, refAxis: ref };
}

/** A unit box whose lid is refilled by the Patch fill over a frame bowed by `sweeps`. */
function lid(sweeps: readonly number[]): { mesh: HalfEdgeMesh; face: Face } {
    const mesh = new HalfEdgeMesh();
    addCuboidShell(mesh, { min: new Vector3(0, 0, 0), max: new Vector3(1, 1, 1) });
    const top = [...mesh.faces.values()].find((f) => mesh.getFaceVertices(f).every((v) => v.position.z > 0.5))!;
    const frame: HalfEdge[] = mesh.getFaceHalfEdges(top, 'outer');
    frame.forEach((h, k) => {
        if (sweeps[k] > 0) setEdgeCurve(h, bowedArc(h.twin!.vertex.position, h.vertex.position, sweeps[k]));
    });
    for (const h of frame) h.twin!.face!.surface = { kind: 'planar' };
    for (const h of frame) h.face = null;
    mesh.faces.delete(top.id);
    mesh.spatialIndex.remove(top.id);
    const r = fillFrameWithPatch(mesh, frame[0]);
    if (typeof r === 'string') throw new Error(r);
    return { mesh, face: r.face };
}

describe('buildClassOf (ADR-113 D3)', () => {
    it('a flat face: a flat sheet', () => {
        const { mesh, face } = lid([0, 0, 0, 0]);
        expect(buildClassOf(mesh, face)).toBe('planar');
    });

    it('a box side stored as a ruled quad between straight rails: a flat sheet, not a bent one', () => {
        const mesh = new HalfEdgeMesh();
        addCuboidShell(mesh, { min: new Vector3(0, 0, 0), max: new Vector3(1, 1, 1) });
        const sides = [...mesh.faces.values()].filter((f) => f.surface.kind === 'ruled');
        expect(sides.length).toBeGreaterThan(0);
        for (const f of sides) expect(buildClassOf(mesh, f)).toBe('planar');
    });

    it('ruled between two equal arcs (a cylinder): one bent sheet', () => {
        const { mesh, face } = lid([60 * DEG, 0, 60 * DEG, 0]);
        expect(face.surface.kind).toBe('ruled');
        expect(buildClassOf(mesh, face)).toBe('developable');
    });

    it('ruled between two different arcs: twisted, built in strips', () => {
        const { mesh, face } = lid([60 * DEG, 0, 20 * DEG, 0]);
        expect(face.surface.kind).toBe('ruled');
        expect(buildClassOf(mesh, face)).toBe('twisted-ruled');
    });

    it('a Coons patch: doubly curved', () => {
        const { mesh, face } = lid([60 * DEG, 40 * DEG, 30 * DEG, 50 * DEG]);
        expect(buildClassOf(mesh, face)).toBe('doubly-curved');
    });

    it('a patch on a host face reads its host', () => {
        const { mesh, face } = lid([60 * DEG, 0, 60 * DEG, 0]);
        const pane = { ...face, id: 'pane', surface: { kind: 'host-patch' as const, hostFaceId: face.id, offset: 0 } };
        expect(buildClassOf(mesh, pane)).toBe('developable');
    });
});
