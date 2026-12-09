/**
 * ADR-043 — the developability guard on `ruled` faces. A translate that takes a developable `ruled` face
 * (a cylinder or cone wall, or another torsal face) to a twisted one is
 * `confirm`ed, never permitted silently; headless, the Move verb refuses
 * it (`face-kind-invariant`). A translate that keeps the wall developable
 * (the whole rim slid: an oblique cylinder), a face already twisted and a
 * flat face (ADR-100 (bend) D6) are permitted as before.
 */
import { describe, expect, it } from 'vitest';
import { Vector3 } from '../../math/linear';
import type { Face, HalfEdgeMesh, Vertex } from '../HalfEdgeMesh';
import { analyzeEditOnFace } from '../FaceKindInvariantPolicy';
import { analyzeVertexMoveInvariants } from '../analyzeVertexMoveInvariants';
import { readRuledDevelopability, ruledTorsalResidual } from '../RuledDevelopability';
import { predictVertexTranslate } from '../../verbs/predictVertexTranslate';
import { addCuboidShell } from '../CuboidBuilder';
import { isRuledSurface } from '../FaceSurface';
import { HalfEdgeMesh as Mesh } from '../HalfEdgeMesh';
import { FRAMES, curvedWalls, round } from '../PlaneResolve.testutil';

const F = FRAMES[0];

/** The rim vertices at height `z` (the unit cylinder runs z 0 → 1). */
function rimAt(mesh: HalfEdgeMesh, z: number): Vertex[] {
    return [...mesh.vertices.values()].filter((v) => Math.abs(v.position.z - z) < 1e-9);
}

function wallsAt(mesh: HalfEdgeMesh, vertex: Vertex): Face[] {
    return curvedWalls(mesh).filter((f) => mesh.getFaceVertices(f, 'outer').includes(vertex));
}

describe('readRuledDevelopability', () => {
    it('reads a cylinder wall as parallel and a tapered wall as converging', () => {
        const cyl = round(F, false);
        for (const wall of curvedWalls(cyl)) expect(readRuledDevelopability(cyl, wall)).toMatchObject({ developable: true, by: 'parallel' });
        const cone = round(F, false, 0.5);
        for (const wall of curvedWalls(cone)) expect(readRuledDevelopability(cone, wall)).toMatchObject({ developable: true, by: 'converging' });
    });

    it('reads a flat cuboid side as flat', () => {
        const mesh = new Mesh();
        addCuboidShell(mesh, { min: new Vector3(0, 0, 0), max: new Vector3(1, 1, 1) });
        for (const face of mesh.faces.values()) expect(readRuledDevelopability(mesh, face)).toMatchObject({ developable: true, by: 'flat' });
    });

    it('a cylinder wall has no torsal residual; one corner pulled out gives it one', () => {
        const mesh = round(F, false);
        for (const wall of curvedWalls(mesh)) expect(ruledTorsalResidual(wall)).toBeLessThan(1e-12);
        const corner = rimAt(mesh, 1)[0];
        const after = predictVertexTranslate(mesh, new Set([corner.id]), new Vector3(0.3, 0.2, 0))!;
        for (const wall of wallsAt(mesh, corner)) {
            const moved = after.faces.get(wall.id)!;
            const reading = readRuledDevelopability(after, moved)!;
            expect(reading.by).toBe('torsal');
            expect(reading.developable).toBe(false);
            expect(reading.residual).toBeGreaterThan(1e-3);
        }
    });
});

describe('RuledPolicy — developability guard', () => {
    it.each([
        ['cylinder', 1, 'cylindrical'],
        ['cone', 0.5, 'conical'],
    ] as const)('a %s wall twisted by one corner asks first (translate-vertex)', (_label, scale, shape) => {
        const mesh = round(F, false, scale);
        const corner = rimAt(mesh, 1)[0];
        const walls = wallsAt(mesh, corner);
        expect(walls.length).toBe(2);
        for (const wall of walls) {
            const delta = new Vector3(0.3, 0.2, 0);
            const after = () => predictVertexTranslate(mesh, new Set([corner.id]), delta);
            const result = analyzeEditOnFace(wall, { kind: 'translate-vertex', vertex: corner, delta, after }, mesh);
            expect(result.permitted).toBe('confirm');
            expect(result.resultKind).toBe('ruled');
            expect(result.brokenInvariants).toHaveLength(1);
            expect(result.brokenInvariants[0]).toMatchObject({ invariant: 'ruled-developable', severity: 'warning' });
            expect(result.brokenInvariants[0].magnitude).toBeGreaterThan(1e-3);
            expect(result.userExplanation).toContain(shape);
        }
    });

    it('a translate-edge that slides the whole top rail keeps the wall a cylinder: permitted', () => {
        const mesh = round(F, false);
        const [wall] = curvedWalls(mesh);
        if (!isRuledSurface(wall.surface)) throw new Error('not ruled');
        const { railA, railB } = wall.surface;
        const top = [railA, railB].find((h) => Math.abs(h.vertex.position.z - 1) < 1e-9)!;
        const delta = new Vector3(0.3, 0, 0);
        const ends = new Set([top.vertex.id, top.twin!.vertex.id]);
        const result = analyzeEditOnFace(wall, { kind: 'translate-edge', edge: top, delta, after: () => predictVertexTranslate(mesh, ends, delta) }, mesh);
        expect(result.permitted).toBe('permit');
    });

    it('an edit handed in without its result is judged as before the guard', () => {
        const mesh = round(F, false);
        const corner = rimAt(mesh, 1)[0];
        for (const wall of wallsAt(mesh, corner)) {
            const result = analyzeEditOnFace(wall, { kind: 'translate-vertex', vertex: corner, delta: new Vector3(0.3, 0.2, 0) }, mesh);
            expect(result.permitted).toBe('permit');
        }
    });

    it('the gesture is read whole: the top rim slid together makes an oblique cylinder, no confirmation', () => {
        const mesh = round(F, false);
        const rim = rimAt(mesh, 1).map((v) => v.id);
        const delta = new Vector3(0.3, -0.1, 0);
        let built = 0;
        const after = () => { built++; return predictVertexTranslate(mesh, new Set(rim), delta); };
        expect(analyzeVertexMoveInvariants(mesh, rim, delta, { after })).toBeNull();
        // One copy for the whole gesture, however many (face, vertex) pairs read it.
        expect(built).toBe(1);
    });

    it('one rim corner moved alone through the gate asks first, naming the invariant', () => {
        const mesh = round(F, false);
        const corner = rimAt(mesh, 1)[0];
        const delta = new Vector3(0.3, 0.2, 0);
        const outcome = analyzeVertexMoveInvariants(mesh, [corner.id], delta, {
            after: () => predictVertexTranslate(mesh, new Set([corner.id]), delta),
        });
        expect(outcome).not.toBeNull();
        expect(outcome!.hasHardReject).toBe(false);
        expect(outcome!.faces.length).toBe(2);
        for (const row of outcome!.faces) {
            expect(row.verdict).toBe('confirm');
            expect(row.brokenInvariants.map((b) => b.invariant)).toEqual(['ruled-developable']);
        }
    });

    it('a wall already twisted is not guarded: a further move is permitted', () => {
        const mesh = round(F, false);
        const corner = rimAt(mesh, 1)[0];
        const twisted = predictVertexTranslate(mesh, new Set([corner.id]), new Vector3(0.3, 0.2, 0))!;
        const moved = twisted.vertices.get(corner.id)!;
        for (const wall of wallsAt(twisted, moved)) {
            expect(readRuledDevelopability(twisted, wall)!.developable).toBe(false);
            const delta = new Vector3(0, 0.1, 0);
            const after = () => predictVertexTranslate(twisted, new Set([moved.id]), delta);
            const result = analyzeEditOnFace(wall, { kind: 'translate-vertex', vertex: moved, delta, after }, twisted);
            expect(result.permitted).toBe('permit');
        }
    });

    it('a flat face twisted out of plane is not this guard\'s (ADR-100 (bend) D6)', () => {
        const mesh = new Mesh();
        addCuboidShell(mesh, { min: new Vector3(0, 0, 0), max: new Vector3(1, 1, 1) });
        const face = [...mesh.faces.values()][0];
        const corner = mesh.getFaceVertices(face, 'outer')[0];
        const delta = new Vector3(0.2, 0.3, 0.4);
        const after = () => predictVertexTranslate(mesh, new Set([corner.id]), delta);
        const result = analyzeEditOnFace(face, { kind: 'translate-vertex', vertex: corner, delta, after }, mesh);
        expect(result.brokenInvariants.some((b) => b.invariant === 'ruled-developable')).toBe(false);
    });
});

// The Move verb's typed refusal of this guard: a host test.
