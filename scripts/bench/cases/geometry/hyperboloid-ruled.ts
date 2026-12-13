import { draw, loft } from '@commonplace-technologies/kernel';
import { model, newFace } from '../../kit';
import { ok } from '../../refuse';

/** Disks of radius 5 at z = ±5 joined by the lines from angle θ below to θ + 90° above: a ruled hyperboloid. */
export default async function build() {
    const m = model();
    let before = new Set(m.mesh.faces.keys());
    ok('lower', await draw.circle(m.ctx, { center: [0, 0, -5], radius: 5, normal: [0, 0, 1] }));
    const sourceFaceId = newFace(m, before);
    before = new Set(m.mesh.faces.keys());
    ok('upper', await draw.circle(m.ctx, { center: [0, 0, 5], radius: 5, normal: [0, 0, 1] }));
    const upper = newFace(m, before);
    const rail = ok<{ edgeIds: string[] }>('ruling', await draw.line(m.ctx, { points: [[5, 0, -5], [0, 5, 5]] }));
    ok('loft', await loft(m.ctx, { sourceFaceId, targetFaceIds: [upper], railEdgeIds: rail.edgeIds }));
    return m.mesh;
}
