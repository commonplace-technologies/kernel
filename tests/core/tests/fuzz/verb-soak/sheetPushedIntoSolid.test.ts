/**
 * A sheet joined to a solid's edge, pushed into the solid: the pocket's new
 * wall is where the sheet's face was (`bsp/SheetFaceOnResult.ts`). The sheet
 * stays joined to the solid, with no face of it stacked on the wall (fuzz
 * hunt e371f566fe: the push gave the sheet its own corners and left its
 * face lying on the wall, so a later Skin over it was refused).
 */
import { describe, expect, it } from 'vitest';
import { setMeshPostconditionGate, setMeshPostconditionRefusalHandler } from '../../../../../packages/kernel/src/core/commands/MeshPostconditionGate';
import { runVerbSequence, type VerbStep } from './VerbFuzzer';
import type { HalfEdgeMesh } from '../../../../../packages/kernel/src/core/half-edge/HalfEdgeMesh';
import { validateMesh } from '../../../../../packages/kernel/src/core/half-edge/MeshValidator';

const STEPS = [
    { op: 'box', root: true, at: [0, 1, 0], size: [1, 1, 1], turn: 0, jitter: 0 },
    { op: 'box', root: false, at: [0, 0, 0], size: [1, 1, 1], turn: 0, jitter: 0 },
    { op: 'cylinder', root: true, at: [1, 0, 1], radius: 1, height: 1, axis: 0, wedge: 2, jitter: 0 },
    { op: 'loft', size: [1, 0, 0], top: [1, 0, 2], turn: 0, circle: true },
    // A sheet from the quarter cylinder's edge to the box's upright: joined there, through the box.
    { op: 'skin', a: 174, b: 967 },
    // The sheet's face inside the box, pushed in: it carves a notch whose wall it is.
    { op: 'push', face: 89, steps: -1, reach: 0 },
] as unknown as VerbStep[];

const key = (m: HalfEdgeMesh, id: string): string => m.getFaceVertices(m.faces.get(id)!, 'outer')
    .map((v) => v.position.toArray().map((x) => x.toFixed(6)).join(',')).sort().join('|');

describe('a sheet joined to a solid, pushed into it', () => {
    it('stays joined, with no face stacked on the notch wall', async () => {
        setMeshPostconditionGate(true);
        setMeshPostconditionRefusalHandler(() => {});
        try {
            let root: HalfEdgeMesh | null = null;
            const run = await runVerbSequence(STEPS, { afterStep: (meshes, i) => { if (i === STEPS.length - 1) root = meshes.get('root')!; } });
            expect(run.failure).toBeNull();
            const m = root as unknown as HalfEdgeMesh;
            expect(validateMesh(m, '+1')).toEqual([]);
            const keys = [...m.faces.keys()].map((id) => key(m, id));
            expect(new Set(keys).size).toBe(keys.length);
            // The sheet (the face reaching the quarter cylinder's top edge) is joined to the box along the box's top edge.
            const inWall = (p: { x: number; y: number }) => Math.abs(2 * p.x + p.y - 1) < 1e-9;
            const sheet = [...m.faces.values()].find((f) => {
                const vs = m.getFaceVertices(f, 'outer').map((v) => v.position);
                return vs.every(inWall) && vs.some((p) => p.z === 1);
            })!;
            const onTop = m.getFaceHalfEdges(sheet, 'outer').find((h) => h.twin && [h.vertex, h.twin.vertex]
                .every((v) => Math.abs(v.position.z - 0.5) < 1e-9 && inWall(v.position)));
            expect(onTop?.radialNext ?? onTop?.twin?.radialNext).toBeTruthy();
        } finally {
            setMeshPostconditionGate(false);
        }
    }, 120_000);
});
