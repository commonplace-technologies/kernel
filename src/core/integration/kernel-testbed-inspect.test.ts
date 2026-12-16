// The testbed's Inspector and drawing read through the public API only,
// and answer what the page asks of a run's shown meshes.
import { describe, expect, it } from 'vitest';
import { drawing } from '../../../examples/kernel/testbed/drawing';
import { inspect } from '../../../examples/kernel/testbed/inspect';
import { runScript } from '../../../examples/kernel/testbed/run';

const BOX = [
    'const { HalfEdgeMesh, draw, meshVerbContext } = kernel;',
    'const box = new HalfEdgeMesh();',
    "await draw.cuboid(meshVerbContext(box), { base: { shape: 'rectangle', corners: [[0, 0, 0], [2, 0, 0], [2, 1, 0], [0, 1, 0]] }, height: 1 });",
    "show(box, 'the box');",
].join('\n');

describe('kernel testbed drawing and Inspector', () => {
    it('draws a mesh with the kernel\'s ids: faces, edges by kind, corners', async () => {
        const { shown, labels } = await runScript(BOX);
        const d = drawing(shown[0], labels[0]);
        expect(d.faceIds).toHaveLength(6);
        expect(d.faceStarts).toHaveLength(7);
        expect(d.faceStarts[6] * 3).toBe(d.positions.length);
        expect(d.edgeIds).toHaveLength(12);
        expect([...d.edgeKinds].every((k) => k === 0)).toBe(true);
        expect(d.edgeStarts[12] * 3).toBe(d.edgePoints.length);
        expect(d.vertexIds).toHaveLength(8);
        expect(d.summary).toMatch(/validator clean/);
    });

    it('reads the mesh, a face, an edge and a vertex, each under the call that reads it', async () => {
        const { shown, labels } = await runScript(BOX);
        const d = drawing(shown[0], labels[0]);
        const mesh = inspect(shown, labels, { kind: 'mesh', mesh: 0 })!;
        expect(mesh.blocks[0]).toEqual({ call: 'kernelQuery(theBox).counts()', value: { faceCount: 6, edgeCount: 12, vertexCount: 8 } });
        const face = inspect(shown, labels, { kind: 'face', mesh: 0, id: d.faceIds[0] })!;
        expect(face.blocks[0].call).toBe(`kernelQuery(theBox).face('${d.faceIds[0]}')`);
        expect((face.blocks[1].value as string[]).length).toBe(4);
        const edge = inspect(shown, labels, { kind: 'edge', mesh: 0, id: d.edgeIds[0] })!;
        expect(edge.entity).toEqual({ kind: 'edge', id: d.edgeIds[0] });
        const vertex = inspect(shown, labels, { kind: 'vertex', mesh: 0, id: d.vertexIds[0] })!;
        expect(vertex.title).toBe(`Vertex ${d.vertexIds[0]}`);
        expect(inspect(shown, labels, { kind: 'face', mesh: 0, id: 'retired' })).toBeNull();
    });

    it('picks the face under a ray, the edge within reach, and the corner at a corner', async () => {
        const { shown, labels } = await runScript(BOX);
        const down = [0, 0, -1] as const;
        const top = inspect(shown, labels, { kind: 'pick', origin: [1, 0.5, 5], direction: down, gap: 0.02, gapPerDepth: 0 })!;
        expect(top.entity.kind).toBe('face');
        expect((top.blocks[0].value as { normal: number[] }).normal[2]).toBeCloseTo(1);
        const edge = inspect(shown, labels, { kind: 'pick', origin: [1, 0.01, 5], direction: down, gap: 0.02, gapPerDepth: 0 })!;
        expect(edge.entity.kind).toBe('edge');
        const corner = inspect(shown, labels, { kind: 'pick', origin: [2, 1.005, 5], direction: down, gap: 0.02, gapPerDepth: 0 })!;
        expect(corner.entity.kind).toBe('vertex');
        expect(inspect(shown, labels, { kind: 'pick', origin: [9, 9, 5], direction: down, gap: 0.02, gapPerDepth: 0 })).toBeNull();
    });
});
