/**
 * Triage of a report ("Create rectangle → Offset → bottom face missing,
 * 8V/24HE/5F"). Two layers, because they give DIFFERENT answers:
 *
 *  1. KERNEL primitive `extrudeFace` alone — open by DESIGN. It deletes the
 *     source face and reuses its loop as the side walls' bottom rails,
 *     leaving the base uncapped. This is correct for a face embedded in a
 *     closed solid (offset a face outward → no new cap). The cap is the
 *     TOOL's job, not the primitive's.
 *
 *  2. The TOOL path the offset tool actually runs for a 2D sketch:
 *     `extrudeFace` + `closeBottomFromNullFaceLoop` (the bottom-cap fix). It
 *     detects a free-boundary source ("every outer-loop edge's twin has
 *     face === null") and backfills the bottom cap. THIS is what the reported
 *     gesture invokes — so this layer decides whether the report is LIVE on
 *     current main.
 *
 * Verdict (2026-05-31): the kernel primitive is open by design; the
 * tool path closes correctly → the report is STALE on current main (the reported
 * build predates / lacks the close). No kernel fix needed.
 */
import { describe, it, expect } from 'vitest';
import { Vector3 } from '../math/linear';
import { HalfEdgeMesh } from './HalfEdgeMesh';
import { closeBottomFromNullFaceLoop } from './CuboidBuilder';
import { faceOnWireLoop } from './WireLoopFace';

/** The Rectangle tool's quad: four corners in order, one face on the wire loop. */
function addQuadFace(mesh: HalfEdgeMesh, rect: readonly Vector3[]): void {
    const first = mesh.addVertex(rect[0].clone());
    const { vertex: v2 } = mesh.makeEdgeVertex(first, rect[1].clone());
    const { vertex: v3 } = mesh.makeEdgeVertex(v2, rect[2].clone());
    const { vertex: v4 } = mesh.makeEdgeVertex(v3, rect[3].clone());
    mesh.makeFaceEdge(v4, first, /* skipFaceDetection */ true);
    faceOnWireLoop(mesh, [first, v2, v3, v4], 'addQuadFace');
}

const UNIT_RECT: [Vector3, Vector3, Vector3, Vector3] = [
    new Vector3(0, 0, 0),
    new Vector3(1, 0, 0),
    new Vector3(1, 1, 0),
    new Vector3(0, 1, 0),
];

function signature(mesh: HalfEdgeMesh) {
    let boundaryHE = 0;
    for (const he of mesh.halfEdges.values()) if (he.face === null) boundaryHE++;
    return {
        V: mesh.vertices.size,
        E: mesh.halfEdges.size / 2,
        F: mesh.faces.size,
        euler: mesh.vertices.size - mesh.halfEdges.size / 2 + mesh.faces.size,
        boundaryHE,
    };
}

describe('rectangle offset capping', () => {
    it('KERNEL extrudeFace alone leaves the base open (by design — cap is the tool layer)', () => {
        const mesh = new HalfEdgeMesh();
        addQuadFace(mesh, UNIT_RECT);
        mesh.extrudeFace([...mesh.faces.values()][0], 1);
        // Open shell: the primitive does not cap a free-boundary source.
        expect(signature(mesh)).toEqual({ V: 8, E: 12, F: 5, euler: 1, boundaryHE: 4 });
    });

    it('TOOL path (extrudeFace + closeBottomFromNullFaceLoop) closes into a 6-face cuboid', () => {
        const mesh = new HalfEdgeMesh();
        addQuadFace(mesh, UNIT_RECT);
        const face = [...mesh.faces.values()][0];

        // Mirror the offset tool's 2D-sketch commit exactly.
        const baseOuterTwin = face.outerLoop!.twin!;
        mesh.extrudeFace(face, 1, {});
        closeBottomFromNullFaceLoop(mesh, baseOuterTwin);

        const s = signature(mesh);
        console.log('[tool-path]', JSON.stringify(s));
        expect(s.F).toBe(6);
        expect(s.euler).toBe(2);
        expect(s.boundaryHE).toBe(0);
    });
});
