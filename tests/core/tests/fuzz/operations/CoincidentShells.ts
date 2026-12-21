/**
 * ADR-108 K9 row 4 — fuzz ops for shells that share corners.
 *
 * The kernel once refused a shell whose every base corner coincided with an
 * existing vertex. With the refusal lifted, a box placed exactly on a face
 * of another box is a second closed shell whose vertices lie on the first
 * one's, and a line drawn from such a corner has to land on the shell it is
 * drawn on (`CoincidentVertices.ts`). The random alphabets keep shells
 * apart (their L1 follow-ups pick vertices by position), so these two ops
 * place shells on each other on purpose and draw from the shared corners.
 * Not shipped (fuzz harness only).
 */
import * as fc from 'fast-check';
import { NonManifoldRejection } from '../../../../../packages/kernel/src/core/half-edge/NonManifoldSanitizer';
import type { Face, HalfEdgeMesh } from '../../../../../packages/kernel/src/core/half-edge/HalfEdgeMesh';
import { addPolygonPrismShell } from '../../../../../packages/kernel/src/core/half-edge/CuboidBuilder';
import { LegacyDrawRejection, sketchDrawSegment } from '../../../../../packages/kernel/src/core/arrangement/ArrangementFaceSync';
import type { FuzzOp } from '../FuzzOp';

/** Flat, straight-edged faces with 3–8 corners and no holes: what a box can stand on. */
function standableFaces(mesh: HalfEdgeMesh): Face[] {
    return [...mesh.faces.values()].filter((f) => {
        if (f.innerLoops.length > 0) return false;
        if (f.surface.kind !== 'planar' && f.surface.kind !== 'ruled') return false;
        const edges = mesh.getFaceEdges(f, 'outer');
        return edges.length >= 3 && edges.length <= 8 && edges.every((e) => !e.curve || e.curve.type === 'line');
    });
}

/**
 * Author a prism whose base is exactly an existing face's outline, extruded
 * out of the solid (`height > 0`), into it, or past its far side.
 * @internal
 */
export const addPrismOnFaceOp: FuzzOp<{ faceIdx: number; height: number }> = {
    name: 'addPrismOnFace',
    layer: 3,
    weight: 2,
    canApply: (mesh) => standableFaces(mesh).length > 0,
    arbArgs: fc.record({
        faceIdx: fc.integer({ min: 0, max: 1024 }),
        height: fc.oneof(
            fc.float({ min: Math.fround(0.25), max: Math.fround(8), noNaN: true, noDefaultInfinity: true }),
            fc.float({ min: Math.fround(-8), max: Math.fround(-0.25), noNaN: true, noDefaultInfinity: true }),
        ),
    }),
    apply: (mesh, { faceIdx, height }) => {
        const faces = standableFaces(mesh);
        const face = faces[faceIdx % faces.length];
        const corners = mesh.getFaceVertices(face, 'outer').map((v) => v.position.clone());
        addPolygonPrismShell(mesh, corners, height);
    },
};

/**
 * Draw a line, as the Line tool does (`sketchDrawSegment`), between two
 * corners of a face, starting from whichever of the vertices at the first
 * corner `pick` names: the face's own or another shell's.
 * @internal
 */
export const drawFromSharedCornerOp: FuzzOp<{ faceIdx: number; i: number; j: number; pick: number }> = {
    name: 'drawFromSharedCorner',
    layer: 1,
    weight: 3,
    canApply: (mesh) => standableFaces(mesh).length > 0,
    arbArgs: fc.record({
        faceIdx: fc.integer({ min: 0, max: 1024 }),
        i: fc.integer({ min: 0, max: 7 }),
        j: fc.integer({ min: 0, max: 7 }),
        pick: fc.integer({ min: 0, max: 3 }),
    }),
    apply: (mesh, { faceIdx, i, j, pick }) => {
        const faces = standableFaces(mesh);
        const face = faces[faceIdx % faces.length];
        const corners = mesh.getFaceVertices(face, 'outer');
        const a = corners[i % corners.length];
        const b = corners[j % corners.length];
        if (a === b) return;
        const atA = [...mesh.vertices.values()].filter((v) => v.position.distanceToSquared(a.position) < 1e-18);
        // A draw runs as a command: one refused partway (a typed ADR-034
        // refusal, e.g. `manifold-vertex-fan`, after the edges it crosses
        // were split) is rolled back by it, and the refusal is an answer,
        // as for `makeFaceEdge`'s op. The op rolls back the same way.
        const before = mesh.toJSON();
        try {
            sketchDrawSegment(mesh, atA[pick % atA.length], b);
        } catch (err) {
            if (!(err instanceof NonManifoldRejection) && !(err instanceof LegacyDrawRejection)) throw err;
            mesh.fromJSON(before);
        }
    },
};
