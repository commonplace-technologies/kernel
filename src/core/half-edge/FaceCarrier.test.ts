/**
 * Plan 202 K1: every face kind and edge kind reads as a carrier, and
 * the geometry view returns the surface by value where the kind has one.
 */
import { describe, it, expect } from 'vitest';
import { Vector3 } from '../math/linear';
import { HalfEdgeMesh, type Face, type HalfEdge } from './HalfEdgeMesh';
import type { ArcCurve } from './EdgeCurve';
import { addCuboidShell } from './CuboidBuilder';
import { setEdgeCurve } from './RadialRingCore';
import { fillFrameWithPatch } from './PatchFill';
import {
    EDGE_KIND_CARRIER, FACE_KIND_CARRIER, carrierBinding, curveCarrierKind, surfaceCarrierKind, surfaceCarrierOf,
} from './FaceCarrier';
import type { FaceSurface } from './FaceSurface';
import { developabilityCertificate, isPaperCertificate } from '../analysis/DevelopabilityCertificate';

const UP = new Vector3(0, 0, 1);
const DEG = Math.PI / 180;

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

describe('carrier tables (K1)', () => {
    it('ten face kinds land on three carriers', () => {
        const carriers = new Set(Object.values(FACE_KIND_CARRIER).map((r) => r.carrier));
        expect(Object.keys(FACE_KIND_CARRIER)).toHaveLength(10);
        expect([...carriers].sort()).toEqual(['by-patch', 'nurbs', 'plane', 'rail-pair']);
    });

    it('eleven edge kinds land on five carriers', () => {
        expect(Object.keys(EDGE_KIND_CARRIER)).toHaveLength(11);
        expect(new Set(Object.values(EDGE_KIND_CARRIER)).size).toBe(5);
    });

    it('an absent surface is a plane bound to its boundary; an absent curve is a line', () => {
        expect(surfaceCarrierKind(undefined)).toBe('plane');
        expect(carrierBinding(undefined)).toBe('own-boundary');
        expect(curveCarrierKind(undefined)).toBe('line');
    });

    it('a trimmed patch takes its patch\'s carrier', () => {
        const td = { kind: 'trimmed-patch', reversed: false, patch: { kind: 'tangent-developable' } } as unknown as FaceSurface;
        const nurbs = { kind: 'trimmed-patch', reversed: false, patch: { kind: 'nurbs-surface' } } as unknown as FaceSurface;
        expect(surfaceCarrierKind(td)).toBe('rail-pair');
        expect(surfaceCarrierKind(nurbs)).toBe('nurbs');
        expect(carrierBinding(nurbs)).toBe('by-value');
    });
});

describe('surfaceCarrierOf and the certificate (K1)', () => {
    it('a flat lid: a plane, constructed', () => {
        const { mesh, face } = lid([0, 0, 0, 0]);
        expect(surfaceCarrierOf(face)).toEqual({ kind: 'plane' });
        expect(developabilityCertificate(mesh, face)).toBe('constructed');
    });

    it('a cylinder wall: a rail pair bound to its boundary, recognized', () => {
        const { mesh, face } = lid([60 * DEG, 0, 60 * DEG, 0]);
        expect(face.surface.kind).toBe('ruled');
        const c = surfaceCarrierOf(face);
        expect(c?.kind).toBe('rail-pair');
        expect(c && c.kind === 'rail-pair' ? c.binding : null).toBe('own-boundary');
        const cert = developabilityCertificate(mesh, face);
        expect(cert).toBe('recognized');
        expect(isPaperCertificate(cert)).toBe(true);
    });

    it('a twisted ruled face: a rail pair, no certificate', () => {
        const { mesh, face } = lid([60 * DEG, 0, 20 * DEG, 0]);
        expect(surfaceCarrierOf(face)?.kind).toBe('rail-pair');
        expect(developabilityCertificate(mesh, face)).toBe('none');
    });

    it('a Coons patch: a NURBS carrier by value, not paper', () => {
        const { mesh, face } = lid([60 * DEG, 40 * DEG, 30 * DEG, 50 * DEG]);
        const c = surfaceCarrierOf(face);
        expect(c?.kind).toBe('nurbs');
        expect(c && c.kind !== 'plane' ? c.binding : null).toBe('by-value');
        expect(isPaperCertificate(developabilityCertificate(mesh, face))).toBe(false);
    });

    it('a pane on a host has its host\'s certificate', () => {
        const { mesh, face } = lid([60 * DEG, 0, 60 * DEG, 0]);
        const pane = { ...face, id: 'pane', surface: { kind: 'host-patch' as const, hostFaceId: face.id, offset: 0 } };
        expect(surfaceCarrierKind(pane.surface)).toBe('rail-pair');
        expect(carrierBinding(pane.surface)).toBe('on-host');
        expect(developabilityCertificate(mesh, pane)).toBe('recognized');
    });
});

describe('rail-pair family: binding and certificate (K6)', () => {
    it('every kind the table calls constructed reads constructed', () => {
        const constructed = Object.entries(FACE_KIND_CARRIER).filter(([, r]) => r.certificate === 'constructed').map(([k]) => k);
        expect(constructed.sort()).toEqual(['developable-bezier', 'planar', 'tangent-developable']);
        const { mesh } = lid([0, 0, 0, 0]);
        const flat = [...mesh.faces.values()][0];
        expect(developabilityCertificate(mesh, flat)).toBe('constructed');
    });

    it('only the grid kinds are left to measurement', () => {
        const measured = Object.entries(FACE_KIND_CARRIER).filter(([, r]) => r.certificate === 'measured').map(([k]) => k);
        expect(measured.sort()).toEqual(['nurbs-surface-bicubic', 'rational-bezier-bicubic-patch']);
    });

    it('a pane at offset 0 is its host\'s rail pair, bound on the host', () => {
        const { mesh, face } = lid([60 * DEG, 0, 60 * DEG, 0]);
        const host = surfaceCarrierOf(face);
        const pane = { ...face, id: 'pane', surface: { kind: 'host-patch' as const, hostFaceId: face.id, offset: 0 } };
        const c = surfaceCarrierOf(pane, mesh);
        expect(c?.kind).toBe('rail-pair');
        expect(c && c.kind === 'rail-pair' ? c.binding : null).toBe('on-host');
        expect(c && c.kind === 'rail-pair' && host?.kind === 'rail-pair' ? c.rails : null).toEqual(host?.kind === 'rail-pair' ? host.rails : 'x');
    });

    it('a pane off its host, or with no mesh to find it, has no pair here', () => {
        const { mesh, face } = lid([60 * DEG, 0, 60 * DEG, 0]);
        const lifted = { ...face, id: 'pane', surface: { kind: 'host-patch' as const, hostFaceId: face.id, offset: 0.1 } };
        expect(surfaceCarrierOf(lifted, mesh)).toBeNull();
        const pane = { ...face, id: 'pane', surface: { kind: 'host-patch' as const, hostFaceId: face.id, offset: 0 } };
        expect(surfaceCarrierOf(pane)).toBeNull();
    });
});
