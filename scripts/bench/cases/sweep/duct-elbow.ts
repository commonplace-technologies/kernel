import { draw, erase } from '@commonplace-technologies/kernel';
import { sweepAlong } from '../../kit';
import { ok } from '../../refuse';
import { computeMassProperties } from '../../../../packages/kernel/src/core/kernelApi';

/** The hollow square (18 outside, 14 inside) at x = 30 in the plane y = 0, swept a quarter turn along the arc of radius 30 about z. */
export default async function build() {
    return (await sweepAlong(
        async (m) => {
            ok('outer', await draw.line(m.ctx, { points: [[21, 0, -9], [39, 0, -9], [39, 0, 9], [21, 0, 9]], closed: true }));
            ok('inner', await draw.line(m.ctx, { points: [[23, 0, -7], [37, 0, -7], [37, 0, 7], [23, 0, 7]], closed: true }));
            // The inner square is drawn as its own face, 14 × 14: erase it to open the hole.
            const inner = [...m.mesh.faces.keys()].filter((id) => Math.abs(computeMassProperties(m.mesh, { faceIds: [id] }).area - 196) < 1e-6);
            ok('open the hole', await erase(m.ctx, { entityIds: inner }));
        },
        async (m) => ok('arc', await draw.arcCenterRadius(m.ctx, { center: [0, 0, 0], start: [30, 0, 0], sweepDegrees: 90, normal: [0, 0, 1] })),
    )).mesh;
}
