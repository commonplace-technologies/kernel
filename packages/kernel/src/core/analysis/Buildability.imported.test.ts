/**
 * An imported cylinder or cone is developable.
 *
 * A STEP cylinder or cone that does not come in as the kernel's own ruled
 * face (a wall with holes in it, a fillet whose circles a corner shares, a
 * NURBS-only file) is a NURBS surface, bare or under a trimmed patch. Every
 * such face read `doubly-curved` (Buildability) and not developable
 * (Developability) by its kind alone. Now its curvature is read off the
 * surface: cylinders, cones and extruded splines are developable; the
 * spherical corners of a filleted box are not. (ADR-134 S1: the box's fillets
 * now come in as cut ruled faces on their own rails, developable by kind.)
 */
import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import type { Face, HalfEdgeMesh } from '../half-edge/HalfEdgeMesh';
import { readStep } from '../../../../kernel-step/src/stepApi';
import { buildClassOf } from './Buildability';
import { analyzeDevelopability } from './Developability';
import { meshOf } from '../half-edge/ModelTable';

async function curvedFaces(name: string): Promise<{ mesh: HalfEdgeMesh; faces: Face[] }> {
    const r = await readStep(new Uint8Array(readFileSync(`test-models/import/step/occt/${name}.step`)));
    if (!r.ok) throw new Error(`${name}: ${r.error.message}`);
    const mesh = meshOf(r.bodies[0].model);
    return { mesh, faces: [...mesh.faces.values()].filter((f) => f.surface.kind === 'trimmed-patch' || f.surface.kind === 'nurbs-surface-bicubic' || f.surface.kind === 'trimmed-rail') };
}

describe('imported curved faces by their curvature', () => {
    for (const name of ['box-cross-holes', 'box-cross-holes-nurbs', 'cylinder-nurbs', 'cone-point-nurbs', 'extrude-spline']) {
        it(`${name}: every NURBS face is a developable (one bent sheet)`, async () => {
            const { mesh, faces } = await curvedFaces(name);
            expect(faces.length).toBeGreaterThan(0);
            for (const f of faces) {
                expect(buildClassOf(mesh, f)).toBe('developable');
                expect(analyzeDevelopability(f).isDevelopable).toBe(true);
            }
        }, 60_000);
    }

    it('box-filleted: the fillets are developable, the spherical corners are not', async () => {
        const { mesh, faces } = await curvedFaces('box-filleted');
        const classes = faces.map((f) => buildClassOf(mesh, f));
        expect(classes.filter((c) => c === 'developable')).toHaveLength(12);
        expect(classes.filter((c) => c === 'doubly-curved')).toHaveLength(8);
    }, 60_000);
});
