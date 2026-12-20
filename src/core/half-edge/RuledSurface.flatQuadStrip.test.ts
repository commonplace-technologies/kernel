/**
 * A flat face between two straight rails is drawn as one quad.
 *
 * ADR-003 gives every four-sided face rails, flat or not, so a box side or
 * a drawn rectangle is a `ruled` face. The strip tessellator took at least
 * eight samples a rail to capture twist, so a flat one came out as seven
 * bands (14 triangles a face, 84 for a box where 12 do). The ruled surface
 * between two straight rails whose ends lie on one plane is that plane:
 * it now takes the rails' two ends. A twisted quad keeps its bands, and the
 * curvature view still draws a flat face's grain as eight rulings.
 */
import { beforeAll, describe, expect, it } from 'vitest';
import { Vector3 } from '../math/linear';
import { draw, loadKernel } from '../../kernel/index';
import { tessellateRuledFace } from './RuledSurface';
import { FRAMES, twistedQuad } from '../math/CurveSurfaceIntersection.testutil';
import { kernelTessellation, meshVerbContext } from '../kernelApi';
import { HalfEdgeMesh } from './HalfEdgeMesh';

beforeAll(async () => {
    await loadKernel();
});

describe('flat quad strip', () => {
    for (const f of FRAMES) {
        it(`draws a box as 12 triangles and keeps its rails (${f.name})`, async () => {
            const mesh = new HalfEdgeMesh();
            const at = (x: number, y: number): [number, number, number] => {
                const p = f.map(new Vector3(x, y, 0));
                return [p.x, p.y, p.z];
            };
            await draw.cuboid(meshVerbContext(mesh), {
                base: { shape: 'rectangle', corners: [at(0, 0), at(2, 0), at(2, 1), at(0, 1)] },
                height: 1.5 * f.k,
            });
            const faces = [...mesh.faces.values()];
            expect(faces.map((face) => face.surface.kind)).toEqual(Array(6).fill('ruled'));
            const frame = kernelTessellation(mesh).frame({ curvature: false, faceDebug: false });
            expect(frame.faces.reduce((n, face) => n + face.triangleVertexCount / 3, 0)).toBe(12);
            // The curvature view still draws each face's grain.
            const curved = kernelTessellation(mesh).frame({ curvature: true, faceDebug: false });
            for (const face of curved.faces) {
                expect(face.rulingQuadCount).toBe(1);
                for (const k of face.rulingKFull ?? []) expect(Math.abs(k)).toBeLessThan(1e-20);
                expect(face.rulings?.length).toBe(8 * 2 * 3);
            }
        });

        it(`keeps the bands of a twisted quad (${f.name})`, () => {
            const { face } = twistedQuad(f);
            const strip = tessellateRuledFace(face);
            expect(strip).not.toBeNull();
            expect(strip!.positions.length / 9).toBeGreaterThanOrEqual(14);
        });
    }
});
