/**
 * A user's program: the kernel driven only through its package names, as
 * an application drives it, verb by verb through the tour in
 * docs/kernel/VERBS.md and a save and load. It imports nothing else of this
 * repository, so the same file runs against the TypeScript source (the
 * test beside it) and against the built packages, bundled for Node and for
 * Chromium, Firefox and WebKit (scripts/kernel/clean-install.mjs).
 *
 * `runUserProgram()` returns a fingerprint: each stage's measures, every
 * number to the last bit. Each run checks its own answers against closed
 * forms to a tolerance; the nightly where-users-run workflow then compares
 * the fingerprints of every runtime with each other
 * (scripts/where-users-run/compare-fingerprints.mjs), so a runtime whose
 * arithmetic differs shows by how much and where.
 */
import {
    Model, draw, loadKernel, loadModel, offset, query, redo, revolve, saveModel,
    subtract, undo, unite, validate,
} from '@commonplace-technologies/kernel';

/** What one stage left: whether it was done, and the model's measures. */
export interface StageFingerprint {
    stage: string;
    volume: number;
    area: number;
    faces: number;
    triangles: number;
    problems: number;
}

export interface UserProgramResult {
    stages: StageFingerprint[];
    /** Each stage's answer checked against its closed form: the stages that were off. */
    wrong: string[];
}

const near = (a: number, b: number, rel: number) => Math.abs(a - b) <= rel * Math.max(1, Math.abs(b));

/** The program. Every call goes through a public name. */
export async function runUserProgram(): Promise<UserProgramResult> {
    await loadKernel();
    const stages: StageFingerprint[] = [];
    const wrong: string[] = [];

    const measure = (stage: string, model: Model): StageFingerprint => {
        const q = query(model);
        const mass = q.massProperties();
        let triangles = 0;
        for (const id of q.faceIds()) triangles += (q.faceTriangles(id)?.length ?? 0) / 9;
        const fp = {
            stage,
            volume: mass?.volume ?? Number.NaN,
            area: mass?.area ?? Number.NaN,
            faces: q.faceIds().length,
            triangles,
            problems: validate(model).problems.length,
        };
        stages.push(fp);
        return fp;
    };
    const expectVolume = (fp: StageFingerprint, volume: number, rel = 1e-9) => {
        if (!near(fp.volume, volume, rel)) wrong.push(`${fp.stage}: volume ${fp.volume}, not ${volume}`);
        if (fp.problems !== 0) wrong.push(`${fp.stage}: ${fp.problems} validation problems`);
    };
    const mustBeOk = (stage: string, r: { ok: boolean; error?: { code: string; message: string } }) => {
        if (!r.ok) wrong.push(`${stage}: refused ${r.error?.code}: ${r.error?.message}`);
        return r.ok;
    };

    // A box, 4 by 3 by 1.
    const model = new Model();
    const box = await draw.cuboid(model, { base: { kind: 'rectangle', corners: [[0, 0, 0], [4, 0, 0], [4, 3, 0], [0, 3, 0]] }, height: 1 });
    mustBeOk('box', box);
    expectVolume(measure('box', model), 12);

    // A circle on its top, pushed down through it: a hole of radius 0.4.
    const top = query(model).pickFace([2, 1.5, 10], [0, 0, -1])?.faceId;
    const disc = await draw.circle(model, { center: [3, 1.5, 1], radius: 0.4, hostFaceId: top });
    if (mustBeOk('circle', disc)) mustBeOk('hole', await offset(model, { mode: 'push', faceIds: [disc.created.faces[0]], distance: -1 }));
    expectVolume(measure('hole', model), 12 - Math.PI * 0.16, 1e-6);

    // A square in the top's plane, pulled up 0.5: a block on the box.
    const square = await draw.rectangle(model, { corners: [[0.5, 0.5, 1], [1.5, 0.5, 1], [1.5, 1.5, 1], [0.5, 1.5, 1]] });
    if (mustBeOk('square', square)) mustBeOk('block', await offset(model, { mode: 'push', faceIds: [square.created.faces[0]], distance: 0.5 }));
    expectVolume(measure('block', model), 12 - Math.PI * 0.16 + 0.5, 1e-6);

    // Undo and redo the block.
    undo(model);
    expectVolume(measure('undo', model), 12 - Math.PI * 0.16, 1e-6);
    redo(model);
    expectVolume(measure('redo', model), 12 - Math.PI * 0.16 + 0.5, 1e-6);

    // A cylinder of its own, radius 1, height 3, united with the box where they overlap.
    const tower = new Model();
    mustBeOk('tower', await draw.cuboid(tower, { base: { kind: 'sector', center: [4, 3, 0], rim: [5, 3, 0], normal: [0, 0, 1], sweepDegrees: 360 }, height: 3 }));
    expectVolume(measure('tower', tower), 3 * Math.PI, 1e-6);
    mustBeOk('unite', await unite(model, { other: tower }));
    // The quarter of the tower inside the box's corner, 1 high, is counted once.
    expectVolume(measure('unite', model), 12 - Math.PI * 0.16 + 0.5 + 3 * Math.PI - Math.PI / 4, 1e-6);

    // A bar through the box along x, subtracted: a slot 0.2 by 0.2 through the 4 long box.
    const bar = new Model();
    mustBeOk('bar', await draw.cuboid(bar, { base: { kind: 'rectangle', corners: [[-1, 2.4, 0.4], [6, 2.4, 0.4], [6, 2.6, 0.4], [-1, 2.6, 0.4]] }, height: 0.2 }));
    const beforeSlot = measure('beforeSlot', model).volume;
    mustBeOk('subtract', await subtract(model, { other: bar }));
    const slot = measure('subtract', model);
    // The bar crosses the box (4 long, less its hole-free length) and the tower's 2 wide rim.
    if (!(slot.volume < beforeSlot && slot.volume > beforeSlot - 7 * 0.04)) wrong.push(`subtract: volume ${slot.volume} from ${beforeSlot}`);
    if (slot.problems !== 0) wrong.push(`subtract: ${slot.problems} validation problems`);

    // A ring revolved from a 1 by 2 profile at radius 2 to 3, away from the rest.
    const ringModel = new Model();
    const profile = await draw.line(ringModel, { points: [[12, 0, 0], [13, 0, 0], [13, 0, 2], [12, 0, 2]], closed: true });
    if (mustBeOk('profile', profile)) {
        mustBeOk('revolve', await revolve(ringModel, { profile: { kind: 'face', faceId: profile.created.faces[0] }, axis: { from: [10, 0, 0], to: [10, 0, 1] }, degrees: 360 }));
    }
    expectVolume(measure('revolve', ringModel), Math.PI * (9 - 4) * 2, 1e-6);

    // Saved as text and loaded again: the same solid.
    const saved = JSON.stringify(saveModel(model));
    const loaded = loadModel(JSON.parse(saved));
    if (!loaded.ok) wrong.push(`load: ${loaded.error.code}: ${loaded.error.message}`);
    else {
        const again = measure('load', loaded.model);
        if (again.volume !== slot.volume || again.faces !== slot.faces) wrong.push(`load: volume ${again.volume} and ${again.faces} faces, saved ${slot.volume} and ${slot.faces}`);
    }
    return { stages, wrong };
}
