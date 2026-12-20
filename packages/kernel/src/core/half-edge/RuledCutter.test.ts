/**
 * Phase E — Cutter support for ruled faces.
 *
 * When the cutter splits an outline edge of a ruled face, the face's
 * rail references would go stale. A flat face is downgraded to planar;
 * a curved one (these half-cylinder walls) keeps its surface by value as
 * a `trimmed-rail` (2026-10-15; it used to go planar too). These tests
 * verify that behavior and confirm that non-affected ruled faces are
 * left intact.
 */
import { beforeAll, describe, it, expect } from 'vitest';
import { Vector3 } from '../math/linear';
import { HalfEdgeMesh, type Face } from './HalfEdgeMesh';
import type { ArcCurve } from './EdgeCurve';
import type { LineCutter } from './Cutter';
import { isRuledSurface } from './FaceSurface';
import { validateMesh } from './MeshValidator';
import { loadDevelopedArcEvaluator } from './DevelopedArcCore';
import { splitEdgesByCutter } from './MeshEdgeSplit';

// Validator rule 21 (`trimmed-rail`) is in the lazy chunk.
beforeAll(async () => { await loadDevelopedArcEvaluator(); });

/**
 * Build a half-disk digon in the XY plane: a chord from (-1,0,0) to
 * (1,0,0) and the upper semicircular arc between the same two
 * vertices.  Returns the mesh + the digon face + its vertices.
 */
function makeHalfDiskDigon() {
    const mesh = new HalfEdgeMesh();
    const v1 = mesh.addVertex(new Vector3(-1, 0, 0));
    const v2 = mesh.addVertex(new Vector3(1, 0, 0));
    mesh.makeFaceEdge(v1, v2);

    const arc: ArcCurve = {
        type: 'arc',
        center: new Vector3(0, 0, 0),
        normal: new Vector3(0, 0, 1),
        radius: 1,
        startAngle: Math.PI,
        sweepAngle: -Math.PI,
        refAxis: new Vector3(1, 0, 0),
    };
    mesh.makeArcEdge(v1, v2, arc, false, true);

    let digonFace: Face | null = null;
    for (const f of mesh.faces.values()) {
        if (mesh.getFaceHalfEdges(f).length === 2) {
            digonFace = f;
            break;
        }
    }
    if (!digonFace) throw new Error('test setup: digon face not formed');
    return { mesh, face: digonFace, v1, v2 };
}

/**
 * Extrude a half-disk digon and return the mesh plus the ruled side
 * face (the curved half-cylinder wall).
 */
function makeExtrudedHalfDisk(distance = 2.0) {
    const { mesh, face } = makeHalfDiskDigon();
    const out: { topFace?: Face } = {};
    mesh.extrudeFace(face, distance, out);

    const ruledFace = [...mesh.faces.values()].find(f => isRuledSurface(f.surface));
    if (!ruledFace) throw new Error('test setup: no ruled face after extrude');
    return { mesh, ruledFace, topFace: out.topFace! };
}

describe('Cutter + ruled face descriptor repair (Phase E)', () => {
    it('cutter crossing a rail arc gives up the rail pair and keeps the surface by value', () => {
        const { mesh, ruledFace } = makeExtrudedHalfDisk(2.0);

        // Sanity: the ruled face starts with a ruled descriptor and 4 edges.
        expect(isRuledSurface(ruledFace.surface)).toBe(true);
        expect(mesh.getFaceHalfEdges(ruledFace).length).toBe(4);

        // A horizontal line cutter at z=1 that crosses the arc bulge.
        // The arc rail sits in the XY plane (z=0) with center (0,0,0),
        // but we need to cut a rail edge.  The bottom rail arc goes from
        // (-1,0,0) to (1,0,0) through (0,1,0).  A cutter in the XY
        // plane that crosses through the arc will split it.
        const cutter: LineCutter = {
            type: 'line',
            start: new Vector3(0, -2, 0),
            end: new Vector3(0, 2, 0),
        };

        const hits = splitEdgesByCutter(mesh, cutter);
        // The cutter should have hit the bottom arc rail.
        expect(hits.length).toBeGreaterThanOrEqual(1);

        // After the split the wall no longer has its rail pair as edges; it
        // keeps its surface by value.
        expect(isRuledSurface(ruledFace.surface)).toBe(false);
        expect(ruledFace.surface.kind).toBe('trimmed-rail');

        // Mesh topology must remain valid.
        expect(validateMesh(mesh)).toEqual([]);
    });

    it('cutter crossing only straight ruling edges keeps the surface by value', () => {
        const { mesh, ruledFace } = makeExtrudedHalfDisk(2.0);

        expect(isRuledSurface(ruledFace.surface)).toBe(true);

        // The two straight pillar edges run vertically from z=0 to z=2
        // at x=-1 and x=1 (both at y=0).  A horizontal cutter at z=1
        // crossing through both pillars will split those edges but NOT
        // the arc rails (which are at z=0 and z=2).
        const cutter: LineCutter = {
            type: 'line',
            start: new Vector3(-2, 0, 1),
            end: new Vector3(2, 0, 1),
        };

        const hits = splitEdgesByCutter(mesh, cutter);
        // Should hit both straight pillar edges.
        expect(hits.length).toBe(2);

        // The ruled face boundary now has 6 edges (2 arcs + 4 straight
        // segments from the split pillars): no longer two rails and two
        // rulings. The wall is curved, so it keeps its surface by value.
        expect(ruledFace.surface.kind).toBe('trimmed-rail');

        expect(validateMesh(mesh)).toEqual([]);
    });

    it('cutter missing the ruled face entirely preserves the ruled descriptor', () => {
        const { mesh, ruledFace } = makeExtrudedHalfDisk(2.0);

        expect(isRuledSurface(ruledFace.surface)).toBe(true);

        // A cutter far away from the geometry — no intersections.
        const cutter: LineCutter = {
            type: 'line',
            start: new Vector3(10, 10, 10),
            end: new Vector3(11, 11, 11),
        };

        const hits = splitEdgesByCutter(mesh, cutter);
        expect(hits.length).toBe(0);

        // Descriptor preserved — no edges were split.
        expect(isRuledSurface(ruledFace.surface)).toBe(true);
        expect(ruledFace.surface.kind).toBe('ruled');

        expect(validateMesh(mesh)).toEqual([]);
    });

    it('only affected ruled faces are downgraded when multiple exist', () => {
        // Build a shape with two arc edges: a full circle approximated
        // by two semicircular arcs joined at (-1,0,0) and (1,0,0).
        const mesh = new HalfEdgeMesh();
        const v1 = mesh.addVertex(new Vector3(-1, 0, 0));
        const v2 = mesh.addVertex(new Vector3(1, 0, 0));
        mesh.makeFaceEdge(v1, v2);

        // Upper semicircular arc (positive Y).
        const arcUpper: ArcCurve = {
            type: 'arc',
            center: new Vector3(0, 0, 0),
            normal: new Vector3(0, 0, 1),
            radius: 1,
            startAngle: Math.PI,
            sweepAngle: -Math.PI,
            refAxis: new Vector3(1, 0, 0),
        };
        mesh.makeArcEdge(v1, v2, arcUpper, false, true);

        // Find the digon face (the upper half-disk).
        let upperFace: Face | null = null;
        for (const f of mesh.faces.values()) {
            if (mesh.getFaceHalfEdges(f).length === 2) {
                upperFace = f;
                break;
            }
        }
        if (!upperFace) throw new Error('test setup: upper digon not formed');

        // Extrude the upper half-disk to create a half-cylinder.
        const out: { topFace?: Face } = {};
        mesh.extrudeFace(upperFace, 2.0, out);

        // Count ruled faces before cut.
        const ruledFacesBefore = [...mesh.faces.values()].filter(f =>
            isRuledSurface(f.surface),
        );
        expect(ruledFacesBefore.length).toBe(2); // ADR-003: arc side + chord side
        const theRuledFace = ruledFacesBefore[0];

        // Now add a second ruled face by extruding another face that has
        // an arc edge.  We'll use the top face which has an arc.
        // Actually the top face of the extruded half-disk has the arc
        // too — let's extrude it further.
        const topFace = out.topFace!;
        const out2: { topFace?: Face } = {};
        mesh.extrudeFace(topFace, 2.0, out2);

        const ruledFacesAfterSecondExtrude = [...mesh.faces.values()].filter(f =>
            isRuledSurface(f.surface),
        );
        // ADR-003: 2 ruled per extrusion (arc side + chord side) = 4 total.
        expect(ruledFacesAfterSecondExtrude.length).toBe(4);

        // Cut only through the FIRST ruled face's rail.  The first
        // ruled face's bottom arc rail is at z=0.  A cutter in the z=0
        // plane through the arc will split it but won't reach the
        // second ruled face's rails at z=2 and z=4.
        const cutter: LineCutter = {
            type: 'line',
            start: new Vector3(0, -2, 0),
            end: new Vector3(0, 2, 0),
        };

        splitEdgesByCutter(mesh, cutter);

        // First ruled face: its rail was split, so it keeps its surface by value.
        expect(isRuledSurface(theRuledFace.surface)).toBe(false);
        expect(theRuledFace.surface.kind).toBe('trimmed-rail');

        // Second ruled face: preserved (its rails at z=2 and z=4 were untouched).
        const remainingRuled = [...mesh.faces.values()].filter(f =>
            isRuledSurface(f.surface),
        );
        // ADR-003: second extrusion's 2 ruled faces at z=2..4 survive.
        expect(remainingRuled.length).toBe(2);

        expect(validateMesh(mesh)).toEqual([]);
    });
});
