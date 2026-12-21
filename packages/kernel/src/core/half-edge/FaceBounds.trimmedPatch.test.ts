/**
 * https://github.com/commonplace-technologies/kernel/issues/665: a face's bounds hold its whole surface, not only its
 * boundary. A trimmed patch (what a Boolean or a file leaves of a NURBS
 * surface) can bulge past its edges' hull: the cap of a sphere bounded by
 * one ring of edges. Its bounding sphere and its containment box were
 * grown by the edges alone, and missed up to 38% of the model's size on
 * these files, so a pick on the dome, or the face lookup of a point on
 * it, skipped the face. Every point the viewport draws of a face must lie
 * in each of its bounds.
 */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import '../kernel';
import { readStep } from '../../../../kernel-step/src/stepApi';
import { kernelTessellation } from './KernelTessellation';
import { computeFaceBoundingSphere, type FaceBoundingSphere } from './FaceBounds';
import { faceContainmentBox } from './FacePrefilter';
import { faceBounds } from './CommitImprintFaceGrid';
import { meshOf } from './ModelTable';

const OCCT = join(__dirname, '../../../../../test-models/import/step/occt');

describe('face bounds hold a trimmed patch\'s dome', () => {
    for (const file of ['sphere-nurbs.step', 'revolve-spline.step']) {
        it(file, async () => {
            const r = await readStep(new Uint8Array(readFileSync(join(OCCT, file))));
            if (!r.ok) throw new Error(r.error.message);
            const misses: string[] = [];
            let patches = 0;
            for (const { model } of r.bodies) {
                const mesh = meshOf(model);
                const frame = kernelTessellation(mesh).frame({ curvature: false, faceDebug: false });
                for (const ft of frame.faces) {
                    const face = mesh.faces.get(ft.face.id)!;
                    if (face.surface.kind === 'trimmed-patch') patches++;
                    const s: FaceBoundingSphere = { cx: 0, cy: 0, cz: 0, maxRsq: 0 };
                    computeFaceBoundingSphere(face, null, s);
                    const box = new Float64Array(6);
                    const hasBox = faceContainmentBox(face, box);
                    const grid = faceBounds(mesh, face);
                    const p = ft.positions;
                    // Float32 positions: a slack of their rounding.
                    const slack = 1e-6;
                    for (let i = 0; i < p.length; i += 3) {
                        const [x, y, z] = [p[i], p[i + 1], p[i + 2]];
                        if (Math.hypot(x - s.cx, y - s.cy, z - s.cz) > Math.sqrt(s.maxRsq) + slack) misses.push(`${face.id} sphere`);
                        const xs = [x, y, z];
                        for (let k = 0; k < 3; k++) {
                            if (hasBox && (xs[k] < box[k] - slack || xs[k] > box[k + 3] + slack)) misses.push(`${face.id} containment box`);
                            if (grid && (xs[k] < grid.lo[k] - slack || xs[k] > grid.hi[k] + slack)) misses.push(`${face.id} imprint grid box`);
                        }
                    }
                }
            }
            expect(patches).toBeGreaterThan(0);
            expect([...new Set(misses)]).toEqual([]);
        });
    }
});
