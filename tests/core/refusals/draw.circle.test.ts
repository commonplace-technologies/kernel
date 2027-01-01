/**
 * draw.circle and draw.ellipse refusals no other test produced (testing
 * audit 2027-01-01, lane F), through the public API.
 */
import { beforeAll, describe, expect, it } from 'vitest';
import { Model, draw, loadKernel, offset, query, revolve } from '@commonplace-technologies/kernel';
import { refuses } from './refusal';

beforeAll(async () => { await loadKernel(); });

/** A cylinder of radius 2 from z = 0 to 4, and its top face. */
async function cylinder(): Promise<{ model: Model; top: string }> {
    const model = new Model();
    await draw.circle(model, { center: [0, 0, 0], radius: 2, normal: [0, 0, 1] });
    expect((await offset(model, { mode: 'push', faceIds: [query(model).faceIds()[0]], distance: 4 })).ok).toBe(true);
    const top = query(model).faceIds().find((f) => (query(model).face(f)!.normal?.[2] ?? 0) > 0.9)!;
    return { model, top };
}

describe('draw.circle', () => {
    it('normal-off-host: a normal that is not the host face\'s', async () => {
        const { model, top } = await cylinder();
        await refuses(model, 'normal-off-host', (m) => draw.circle(m, { center: [0, 0, 4], radius: 0.5, normal: [1, 0, 0], hostFaceId: top }));
    });

    it('unsupported-host: a sphere, a curved face a circle is not drawn on', async () => {
        const model = new Model();
        const arc = await draw.arc(model, { start: [0, 0, -1], through: [1, 0, 0], end: [0, 0, 1] });
        expect((await revolve(model, { profile: { kind: 'wire', edgeIds: arc.value!.edgeIds }, axis: { from: [0, 0, 0], to: [0, 0, 1] }, degrees: 360 })).ok).toBe(true);
        const sphere = query(model).faceIds()[0];
        await refuses(model, 'unsupported-host', (m) => draw.circle(m, { center: [1, 0, 0], radius: 0.2, hostFaceId: sphere }));
    });
});

describe('draw.ellipse', () => {
    it('normal-off-host: a normal that is not the host face\'s', async () => {
        const { model, top } = await cylinder();
        await refuses(model, 'normal-off-host', (m) => draw.ellipse(m, { center: [0, 0, 4], axis: [0.5, 0, 0], secondRadius: 0.3, normal: [1, 0, 0], hostFaceId: top }));
    });
});
