import { describe, expect, it } from 'vitest';
import { Vector3 } from '../math/linear';
import { HalfEdgeMesh, type Face } from './HalfEdgeMesh';
import { addCuboidShell } from './CuboidBuilder';
import { dropPiecesAlongBoundary } from './ImprintAlongBoundary';
import type { ImprintCurve } from './Imprint';
import { sketchDrawSegment } from '../arrangement/ArrangementFaceSync';
import { buildMonogonSolid } from './DevelopedArcTrim.testutil';

const line = (a: Vector3, b: Vector3): ImprintCurve => ({ curve: { type: 'line' }, start: a, end: b } as ImprintCurve);

describe('dropPiecesAlongBoundary', () => {
    it('drops a piece along an edge of its face, keeps one inside or beside it, whatever the edge boxes skip', () => {
        const mesh = new HalfEdgeMesh();
        const faces = addCuboidShell(mesh, { min: new Vector3(0, 0, 0), max: new Vector3(4, 2, 1) });
        const top = faces.find((f) => mesh.getFaceVertices(f, 'outer').every((v) => v.position.z === 1)) as Face;
        const tol = 1e-6;
        const along = line(new Vector3(0, 0, 1), new Vector3(4, 0, 1));
        // On the edge's line to within tol: still along it.
        const hair = line(new Vector3(0.5, 0.5 * tol, 1), new Vector3(3.5, 0.5 * tol, 1));
        const inside = line(new Vector3(1, 1, 1), new Vector3(3, 1, 1));
        // Ends on two edges, middle across the face: every edge box but the ends' excludes it.
        const across = line(new Vector3(0, 1, 1), new Vector3(4, 1, 1));
        // Just off the edge, by more than tol.
        const off = line(new Vector3(0.5, 3 * tol, 1), new Vector3(3.5, 3 * tol, 1));
        const onFace = new Map<Face, ImprintCurve[]>([[top, [along, hair, inside, across, off]]]);
        expect(dropPiecesAlongBoundary(mesh, onFace, tol)).toBe(2);
        expect(onFace.get(top)).toEqual([inside, across, off]);
    });
    it('reads an imported edge as holding what lies in its tube (ABC 0007 00070148)', () => {
        const mesh = new HalfEdgeMesh();
        const faces = addCuboidShell(mesh, { min: new Vector3(0, 0, 0), max: new Vector3(4, 2, 1) });
        const top = faces.find((f) => mesh.getFaceVertices(f, 'outer').every((v) => v.position.z === 1)) as Face;
        const tol = 1e-9;
        // The edge along y = 0 on the top, imported with a tolerance of 1e-6 (on both halves).
        const edge = mesh.getFaceHalfEdges(top, 'outer').find((h) => h.vertex.position.y === 0 && h.twin!.vertex.position.y === 0)!;
        edge.tol = 1e-6;
        edge.twin!.tol = 1e-6;
        // A marched curve along the edge, inside its tube but off it by more than the band.
        const inTube = line(new Vector3(0.5, 3e-7, 1), new Vector3(3.5, 5e-7, 1));
        // Beside the edge, past its tube.
        const pastTube = line(new Vector3(0.5, 3e-6, 1), new Vector3(3.5, 3e-6, 1));
        const onFace = new Map<Face, ImprintCurve[]>([[top, [inTube, pastTube]]]);
        expect(dropPiecesAlongBoundary(mesh, onFace, tol)).toBe(1);
        expect(onFace.get(top)).toEqual([pastTube]);
    });
    it('keeps a piece that leaves the outline for a hole\'s edge across the face (ABC 0007 00072291)', () => {
        const mesh = new HalfEdgeMesh();
        addCuboidShell(mesh, { min: new Vector3(0, 0, 0), max: new Vector3(4, 2, 1) });
        // A hole 0.01 in from the outline's edge x = 0: closer than the pieces' samples are apart.
        const corners = [[0.01, 0.5], [3, 0.5], [3, 1.5], [0.01, 1.5]].map(([x, y]) => mesh.addVertex(new Vector3(x, y, 1)));
        for (let i = 0; i < 4; i++) sketchDrawSegment(mesh, corners[i], corners[(i + 1) % 4]);
        const top = [...mesh.faces.values()].find((f) => f.innerLoops.length === 1)!;
        expect(top).toBeDefined();
        const tol = 1e-6;
        // From the outline across the 0.01 gap, then along the hole's edge.
        const leaves = line(new Vector3(0, 0.5, 1), new Vector3(3, 0.5, 1));
        // Along the hole's edge only.
        const along = line(new Vector3(0.01, 0.5, 1), new Vector3(3, 0.5, 1));
        const onFace = new Map<Face, ImprintCurve[]>([[top, [leaves, along]]]);
        expect(dropPiecesAlongBoundary(mesh, onFace, tol)).toBe(1);
        expect(onFace.get(top)).toEqual([leaves]);
    });
    it('keeps a piece along a closed band\'s seam: the imprint moves the seam off it', () => {
        // A box cut by a cylinder whose seam lies where the box's floor
        // meets its wall: the stretch of that line inside the box is an
        // edge of the cut box only. Dropped here, it was lost once the
        // seam moved off the box's other curves (`imprint:unpartnered`).
        const { mesh, wall } = buildMonogonSolid({ radius: 0.5, height: 0.5 });
        const seam = mesh.getFaceHalfEdges(wall, 'outer').find((h) => h.twin?.face === wall)!;
        expect(seam).toBeDefined();
        const [p0, p1] = [seam.twin!.vertex.position, seam.vertex.position];
        const part = line(p0.clone().lerp(p1, 0.25), p0.clone().lerp(p1, 0.75));
        const onFace = new Map<Face, ImprintCurve[]>([[wall, [part]]]);
        expect(dropPiecesAlongBoundary(mesh, onFace, 1e-6)).toBe(0);
        expect(onFace.get(wall)).toEqual([part]);
    });
});
