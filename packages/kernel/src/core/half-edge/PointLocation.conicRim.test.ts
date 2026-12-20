/**
 * The planar branch of `pointInFaceTrimmed` reads a face's arcs and ellipses
 * exactly, not as the chords of its densified boundary (`ConicCaps.ts`). A
 * loop closed inside a disc with corners a hair inside the rim (1e-6 of the
 * radius, inside the densification's sag) but outside the chord polygon was
 * read as outside the disc: `detectFace` did not route it as a hole, and the
 * disc and the new face overlapped. A point a hair inside a circular HOLE
 * read as on the face, the same way. Same chord-sag class as validator rule
 * 8d (`MeshValidator.conicContainment.test.ts`).
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { meshVerbContext, type MeshHostContext } from '../commands/MeshHistory';
import { Vector3 } from '../math/linear';
import {
    _resetMeshPostconditionGate,
    setMeshPostconditionGate,
    setMeshPostconditionRefusalHandler,
} from '../commands/MeshPostconditionGate';
import { toleranceContext } from '../ToleranceContext';
import { drawCircle, drawEllipse } from '../verbs/circleVerb';
import { drawPolyline } from '../verbs/lineVerb';
import { activeMesh } from '../verbs/VerbCore';
import { HalfEdgeMesh, type Face } from './HalfEdgeMesh';
import { validateMesh } from './MeshValidator';
import { pointInFaceTrimmedTriState } from './PointLocation';

vi.setConfig({ testTimeout: 60_000 });

/** Angles that fall between the containment densification's samples. */
const ANGLES = [0.1, 2.2, 4.1];

const onCircle = (r: number, a: number) => new Vector3(r * Math.cos(a), r * Math.sin(a), 0);

describe('pointInFaceTrimmed reads a disc by its circle, not its chords', () => {
    for (const R of [1e-3, 1, 1000]) {
        it(`R = ${R}: 1e-6·R inside the rim is inside, 1e-6·R outside is outside`, () => {
            const mesh = new HalfEdgeMesh();
            const { face: disk } = mesh.makeCircleEdge(new Vector3(), R, new Vector3(0, 0, 1));
            for (const a of ANGLES) {
                expect(pointInFaceTrimmedTriState(mesh, onCircle(R * (1 - 1e-6), a), disk)).toBe('inside');
                expect(pointInFaceTrimmedTriState(mesh, onCircle(R * (1 + 1e-6), a), disk)).toBe('outside');
            }
        });
    }

    it('a triangle closed 1e-6·R inside a disc becomes its hole', () => {
        const mesh = new HalfEdgeMesh();
        const { face: disk } = mesh.makeCircleEdge(new Vector3(), 1, new Vector3(0, 0, 1));
        const pts = ANGLES.map((a) => onCircle(1 - 1e-6, a));
        const v0 = mesh.addVertex(pts[0]);
        let prev = v0;
        for (let i = 1; i < pts.length; i++) prev = mesh.makeEdgeVertex(prev, pts[i]).vertex;
        mesh.makeFaceEdge(prev, v0);
        expect(mesh.faces.size).toBe(2);
        expect(disk.innerLoops).toHaveLength(1);
        expect(validateMesh(mesh)).toEqual([]);
    });
});

describe('drawn circles, ellipses and circular holes', () => {
    beforeEach(() => {
        setMeshPostconditionGate(true);
        setMeshPostconditionRefusalHandler(() => {});
    });
    afterEach(() => {
        _resetMeshPostconditionGate();
        toleranceContext.resetLinear();
    });

    const doc = (): MeshHostContext => (meshVerbContext(new HalfEdgeMesh()));
    const facesOf = (mesh: HalfEdgeMesh, outer: number): Face[] => [...mesh.faces.values()].filter((f) => mesh.getFaceHalfEdges(f).length === outer);

    it('a point a hair inside a circular hole is in the hole', async () => {
        const ctx = doc();
        expect((await drawPolyline(ctx, { points: [[-2, -2, 0], [2, -2, 0], [2, 2, 0], [-2, 2, 0]], closed: true })).ok).toBe(true);
        expect((await drawCircle(ctx, { center: [0, 0, 0], radius: 1 })).ok).toBe(true);
        const mesh = activeMesh(ctx);
        const [square] = facesOf(mesh, 4);
        expect(square.innerLoops).toHaveLength(1);
        for (const a of ANGLES) {
            expect(pointInFaceTrimmedTriState(mesh, onCircle(1 - 1e-6, a), square)).toBe('outside');
            expect(pointInFaceTrimmedTriState(mesh, onCircle(1 + 1e-6, a), square)).toBe('inside');
        }
    });

    it('an ellipse is read exactly, and a triangle drawn a hair inside its rim cuts a hole', async () => {
        const ctx = doc();
        expect((await drawEllipse(ctx, { center: [0, 0, 0], axis: [3, 0, 0], secondRadius: 1 })).ok).toBe(true);
        const at = (s: number, a: number) => new Vector3(3 * s * Math.cos(a), s * Math.sin(a), 0);
        let mesh = activeMesh(ctx);
        const [disk] = facesOf(mesh, 1);
        for (const a of ANGLES) {
            expect(pointInFaceTrimmedTriState(mesh, at(1 - 1e-6, a), disk)).toBe('inside');
            expect(pointInFaceTrimmedTriState(mesh, at(1 + 1e-6, a), disk)).toBe('outside');
        }
        // A weld below the offset, as a model's own auto-scaled one is (1e-6 of its size).
        toleranceContext.update({ linearTolerance: 1e-7 });
        const r = await drawPolyline(ctx, { points: ANGLES.map((a) => at(1 - 1e-5, a).toArray() as [number, number, number]), closed: true });
        expect(r.ok).toBe(true);
        mesh = activeMesh(ctx);
        expect(facesOf(mesh, 1).map((f) => f.innerLoops.length)).toEqual([1]);
        expect(validateMesh(mesh)).toEqual([]);
    });
});
