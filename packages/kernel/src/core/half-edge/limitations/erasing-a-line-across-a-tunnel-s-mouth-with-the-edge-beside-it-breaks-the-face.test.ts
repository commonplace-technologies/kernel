// Regression for docs/limitations/retired/erasing-a-line-across-a-tunnel-s-mouth-with-the-edge-beside-it-breaks-the-face.md
import { describe, it, expect, beforeAll, afterEach } from 'vitest';
import { Vector3 } from '../../math/linear';
import { HalfEdgeMesh } from '../HalfEdgeMesh';
import { validateMesh } from '../MeshValidator';
import { computeFaceSurfaceArea } from '../FaceArea';
import { addCuboidShell } from '../CuboidBuilder';
import { loadKernel } from '../../kernelLoad';
import { loadRailSweep } from '../../scene/railSweepLoader';
import { subRegionOffset } from '../SubRegionExtrude';
import { disableEdgeConstructionValidation, enableEdgeConstructionValidation } from '../DevEdgeConstructionValidation';
import { eraseEdges } from '../../controller/EraseController';
import { sketchDrawSegment } from '../../arrangement/ArrangementFaceSync';

// The box [1, 5] × [1, 6] × [0, 1] with a tunnel cut down through the
// rectangle [2, 3] × [3, 5] of its top. A line from the top's corner
// (1, 6) runs through the mouth's corner-free rim point (2.5, 5) and on
// across the mouth to (3, 14/3); a line from (5, 6) to the mouth's corner
// (2, 5) crosses it, so the first line's piece from the crossing to (2.5,
// 5) divides the top. One more line from (3, 5) into the top makes the
// plane re-derive the top. Every draw takes a route (ADR-080 R3 3D corpus,
// seed 63971448, reduced). Erasing the first line takes, in one gesture,
// the piece dividing the top and the line across the mouth: the erase
// merges the two faces beside the piece first, and the merged face's
// boundary passes the crossing twice with the edge to (2, 5) between the
// two passes, so the kill leaves a boundary that is not simple.
describe('erasing a line across a tunnel’s mouth with the edge beside it breaks the face', () => {
    const P = (x: number, y: number, z: number) => new Vector3(x, y, z);
    const at = (m: HalfEdgeMesh, p: Vector3) => m.findVertexAt(p, 1e-6) ?? m.addVertex(p);
    const line = (m: HalfEdgeMesh, a: Vector3, b: Vector3) => sketchDrawSegment(m, at(m, a), at(m, b));
    const edgesOn = (m: HalfEdgeMesh, a: Vector3, b: Vector3): Set<string> => {
        const ab = b.clone().sub(a);
        const on = (p: Vector3) => {
            const t = p.clone().sub(a).dot(ab) / ab.lengthSq();
            return t > -1e-9 && t < 1 + 1e-9 && p.distanceTo(a.clone().addScaledVector(ab, t)) < 1e-6;
        };
        const ids = new Set<string>();
        for (const h of m.halfEdges.values()) {
            if (h.twin && !ids.has(h.twin.id) && on(h.vertex.position) && on(h.twin.vertex.position)) ids.add(h.id);
        }
        return ids;
    };
    const tunneledBox = () => {
        const m = new HalfEdgeMesh();
        addCuboidShell(m, { min: P(1, 1, 0), max: P(5, 6, 1) });
        const mouth = [P(2, 3, 1), P(3, 3, 1), P(3, 5, 1), P(2, 5, 1)];
        for (let i = 0; i < 4; i++) line(m, mouth[i], mouth[(i + 1) % 4]);
        const top = [...m.faces.values()].find((f) => f.innerLoops.length === 1)!;
        subRegionOffset(m, top, top.innerLoops[0], -1.5);
        return m;
    };
    const drawn = () => {
        const m = tunneledBox();
        line(m, P(1, 6, 1), P(3, 14 / 3, 1));
        line(m, P(5, 6, 1), P(2, 5, 1));
        line(m, P(3, 5, 1), P(4, 3, 1));
        return m;
    };

    beforeAll(async () => {
        await loadKernel();
        await loadRailSweep(); // the kernel's Boolean composes a committed push
    }, 30_000);
    afterEach(() => disableEdgeConstructionValidation());

    it('the drawing is valid and every line in it is drawn', () => {
        const m = drawn();
        expect(validateMesh(m)).toEqual([]);
        expect(edgesOn(m, P(1, 6, 1), P(3, 14 / 3, 1)).size).toBeGreaterThanOrEqual(3);
    });

    it('erasing the line across the mouth leaves a valid face', () => {
        const m = drawn();
        enableEdgeConstructionValidation();
        eraseEdges(m, edgesOn(m, P(1, 6, 1), P(3, 14 / 3, 1)));
        disableEdgeConstructionValidation();
        expect(validateMesh(m)).toEqual([]);
        expect(edgesOn(m, P(1, 6, 1), P(3, 14 / 3, 1)).size).toBe(0);
        // The top (4 × 5) is whole again, whatever the other two lines
        // still divide: with the mouth shared by two faces of it, the parts
        // of the mouth filled (ruled 2026-12-24), and stay filled.
        const top = [...m.faces.values()].filter((f) => m.getFaceVertices(f).every((v) => v.position.z === 1));
        const area = top.reduce((s, f) => s + computeFaceSurfaceArea(m, f), 0);
        expect(area).toBeCloseTo(20, 9);
    });
});
