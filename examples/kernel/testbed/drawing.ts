/**
 * A shown mesh as the page draws it (`MeshDrawing`): the kernel's own
 * tessellation and ids, copied into arrays the worker can transfer. No
 * DOM: the run worker calls it, and Node tests it.
 */
import { kernelQuery, kernelTessellation, type HalfEdgeMesh } from '@commonplace-technologies/kernel';
import { EDGE_KINDS, type MeshDrawing } from './protocol';
import { describe } from './run';

/** A mesh as the page draws it: the kernel's own tessellation, copied into arrays the page can own. */
export function drawing(mesh: HalfEdgeMesh, label: string): MeshDrawing {
    const frame = kernelTessellation(mesh).frame({ curvature: false, faceDebug: false });
    let floats = 0;
    for (const face of frame.faces) floats += face.positions.length;
    const positions = new Float32Array(floats);
    const normals = new Float32Array(floats);
    const faceStarts = new Uint32Array(frame.faces.length + 1);
    let at = 0;
    frame.faces.forEach((face, i) => {
        faceStarts[i] = at / 3;
        positions.set(face.positions, at);
        normals.set(face.normals, at);
        at += face.positions.length;
    });
    faceStarts[frame.faces.length] = at / 3;
    let points = 0;
    for (const edge of frame.edges) points += edge.points.length;
    const edgePoints = new Float32Array(points);
    const edgeStarts = new Uint32Array(frame.edges.length + 1);
    const edgeKinds = new Uint8Array(frame.edges.length);
    at = 0;
    frame.edges.forEach((edge, i) => {
        edgeStarts[i] = at / 3;
        edgeKinds[i] = EDGE_KINDS.indexOf(edge.crease ?? (edge.soft ? 'soft' : 'hard'));
        edgePoints.set(edge.points, at);
        at += edge.points.length;
    });
    edgeStarts[frame.edges.length] = at / 3;
    const q = kernelQuery(mesh);
    const vertexIds = q.vertexIds();
    const vertexPositions = new Float32Array(vertexIds.length * 3);
    vertexIds.forEach((id, i) => vertexPositions.set(q.position(id) ?? [0, 0, 0], i * 3));
    return {
        label, summary: describe(mesh), positions, normals,
        faceIds: frame.faces.map((f) => f.face.id), faceStarts,
        edgeIds: frame.edges.map((e) => e.id), edgeKinds, edgeStarts, edgePoints,
        vertexIds, vertexPositions,
    };
}

