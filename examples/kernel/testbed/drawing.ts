/**
 * A shown model as the page draws it (`MeshDrawing`): the kernel's own
 * tessellation and ids, copied into arrays the worker can transfer. No
 * DOM: the run worker calls it, and Node tests it.
 */
import { kernelQuery, kernelTessellation, type HalfEdgeMesh, type Model } from '@commonplace-technologies/kernel';
import { EDGE_KINDS, type MeshDrawing } from './protocol';
import { describe } from './run';

/** Points `x, y, z` in place through a column-major 4×4 (`w` 1), or as directions (`w` 0, made unit again). */
function place(xyz: Float32Array, m: readonly number[], w: 0 | 1): void {
    for (let i = 0; i < xyz.length; i += 3) {
        const x = xyz[i], y = xyz[i + 1], z = xyz[i + 2];
        let px = m[0] * x + m[4] * y + m[8] * z + w * m[12];
        let py = m[1] * x + m[5] * y + m[9] * z + w * m[13];
        let pz = m[2] * x + m[6] * y + m[10] * z + w * m[14];
        if (w === 0) { const l = Math.hypot(px, py, pz) || 1; px /= l; py /= l; pz /= l; }
        xyz[i] = px; xyz[i + 1] = py; xyz[i + 2] = pz;
    }
}

/**
 * A model as the page draws it: the kernel's own tessellation, copied into
 * arrays the page can own; placed by `matrix` (column-major 4×4, a
 * rotation, translation and uniform scale) when one is given.
 */
export function drawing(mesh: Model | HalfEdgeMesh, label: string, matrix?: readonly number[]): MeshDrawing {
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
    if (matrix) {
        place(positions, matrix, 1);
        place(normals, matrix, 0);
        place(edgePoints, matrix, 1);
        place(vertexPositions, matrix, 1);
    }
    return {
        label, summary: describe(mesh), positions, normals,
        faceIds: frame.faces.map((f) => f.face.id), faceStarts,
        edgeIds: frame.edges.map((e) => e.id), edgeKinds, edgeStarts, edgePoints,
        vertexIds, vertexPositions,
    };
}

