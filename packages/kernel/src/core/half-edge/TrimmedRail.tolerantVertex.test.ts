/**
 * Validator rule 21(b) and ADR-126 D8: a tolerant vertex of a
 * `trimmed-rail` face lies within its tolerance of the face's surface, as
 * rule 27(b) already reads a `trimmed-patch` face's. An imported fillet's
 * rim imprinted onto a push's curved prism wall ended on the part's own
 * vertices, 2.3e-10 off the wall, with edges tolerant to 1.7e-10 to 8e-10;
 * the flat band (4e-12 there) refused the imprint `invalid`. A seam
 * vertex also takes the tube its partner on the other solid lent it.
 *
 * A vertex is as wide as the widest trim tube at it (ADR-041(b), amended
 * 2026-11-13; `vertexTubes`), whatever face the trimmed edge borders, as
 * rule 27(b) reads it. The push grow fallback's exact union (ABC 00067783,
 * 0007-00078866) sewed the part's vertices, ends of imported edges with a
 * 1.7e-10 tube, onto the prism's trimmed-rail wall 3e-11 to 5e-11 off it:
 * the imprint's own check passed on the tube it lent, and the result's
 * check, without it, refused `validate:invalid`.
 */
import { describe, expect, it } from 'vitest';
import { Vector3 } from '../math/linear';
import { HalfEdgeMesh, type Face } from './HalfEdgeMesh';
import { addCuboidShell } from './CuboidBuilder';
import { validateTrimmedRailFaces, TRIMMED_RAIL_ON_SURFACE_REL } from './TrimmedRail';
import type { ParametricTrimCurve } from './ParametricTrim';

describe.each([1e-3, 1, 100])('rule 21(b) at a tolerant vertex (scale %s)', (s) => {
    function fixture(): { mesh: HalfEdgeMesh; face: Face } {
        const mesh = new HalfEdgeMesh();
        addCuboidShell(mesh, { min: new Vector3(0, 0, 0), max: new Vector3(2 * s, 2 * s, 2 * s) });
        const face = [...mesh.faces.values()].find((f) => mesh.getFaceVertices(f).every((v) => v.position.z === 0))!;
        face.surface = {
            kind: 'trimmed-rail',
            sourceKind: 'ruled',
            rails: {
                railA: { type: 'segment', a: new Vector3(0, 0, 0), b: new Vector3(2 * s, 0, 0) },
                railB: { type: 'segment', a: new Vector3(0, 2 * s, 0), b: new Vector3(2 * s, 2 * s, 0) },
            },
        };
        // One corner lifted off the plane by 30 times the flat band.
        mesh.getFaceVertices(face)[0].position.z = 30 * TRIMMED_RAIL_ON_SURFACE_REL * 2 * s;
        return { mesh, face };
    }
    const offVertex = /trimmed-rail boundary vertex .* off the face's surface/;

    it('refuses the lifted corner when nothing there is tolerant', () => {
        const { mesh, face } = fixture();
        expect(validateTrimmedRailFaces(mesh, face).join('\n')).toMatch(offVertex);
    });

    it('accepts it within the tolerance of an edge at it', () => {
        const { mesh, face } = fixture();
        const v = mesh.getFaceVertices(face)[0];
        const h = [...mesh.halfEdges.values()].find((x) => x.vertex === v)!;
        h.tol = h.twin!.tol = 50 * TRIMMED_RAIL_ON_SURFACE_REL * 2 * s;
        expect(validateTrimmedRailFaces(mesh, face).join('\n')).not.toMatch(offVertex);
    });

    it('accepts it within the tube its seam partner lent it (lendSeamTubes)', () => {
        const { mesh, face } = fixture();
        const v = mesh.getFaceVertices(face)[0];
        const lent = new Map([[v, 25 * TRIMMED_RAIL_ON_SURFACE_REL * 2 * s]]);
        expect(validateTrimmedRailFaces(mesh, face, lent).join('\n')).not.toMatch(offVertex);
        expect(validateTrimmedRailFaces(mesh, face).join('\n')).toMatch(offVertex);
    });

    it('accepts it within the trim tube of an edge at it, on any face', () => {
        const { mesh, face } = fixture();
        const v = mesh.getFaceVertices(face)[0];
        // An edge at the corner bordering two other faces, trimmed with a tube 20× the flat band.
        const h = [...mesh.halfEdges.values()].find((x) => x.vertex === v && x.face !== face && x.twin!.face !== face)!;
        const trim: ParametricTrimCurve = {
            type: 'parametric-rational-bezier-cubic',
            pieces: [{ controls: [[0, 0], [1 / 3, 0], [2 / 3, 0], [1, 0]], weights: [1, 1, 1, 1] }],
            tolerance: 20 * TRIMMED_RAIL_ON_SURFACE_REL * 2 * s,
        };
        h.paramTrim = trim;
        expect(validateTrimmedRailFaces(mesh, face).join('\n')).not.toMatch(offVertex);
        h.paramTrim = { ...trim, tolerance: 10 * TRIMMED_RAIL_ON_SURFACE_REL * 2 * s };
        expect(validateTrimmedRailFaces(mesh, face).join('\n')).toMatch(offVertex);
    });

    it('still refuses it past that tolerance', () => {
        const { mesh, face } = fixture();
        const v = mesh.getFaceVertices(face)[0];
        v.tol = 10 * TRIMMED_RAIL_ON_SURFACE_REL * 2 * s;
        expect(validateTrimmedRailFaces(mesh, face).join('\n')).toMatch(offVertex);
    });
});
