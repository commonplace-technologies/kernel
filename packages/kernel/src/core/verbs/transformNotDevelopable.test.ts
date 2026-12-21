/**
 * Move, Rotate and Scale say when they twist a face out of paper
 * (carriers plan §6 rule 1), as Skin, Loft, Revolve, Sweep and Merge do:
 * the warning `transform.not-developable`, from `notPaperNotice` over the
 * faces beside the selection (`bentFaces`), read before and after.
 * `bend: 'flat'` and `bend: 'fold'` make no twisted face and stay silent,
 * and so does a transform that moves a solid whole.
 *
 * Regression for https://github.com/commonplace-technologies/kernel/issues/307
 * (the issue's repro, through the public entry).
 */
import { beforeAll, describe, expect, it } from 'vitest';
import { Matrix4 } from '../../kernel/math';
import { draw, loadKernel, transformEntities } from '../../kernel/index';
import { meshVerbContext } from '../kernelApi';
import { HalfEdgeMesh } from '../half-edge/HalfEdgeMesh';

beforeAll(async () => {
    await loadKernel();
});

async function cuboid(): Promise<HalfEdgeMesh> {
    const mesh = new HalfEdgeMesh();
    await draw.cuboid(meshVerbContext(mesh), { base: { kind: 'rectangle', corners: [[0, 0, 0], [2, 0, 0], [2, 2, 0], [0, 2, 0]] }, height: 1 });
    return mesh;
}

function cornerAt(mesh: HalfEdgeMesh, x: number, y: number, z: number): string {
    const v = [...mesh.vertices.values()].find((w) => w.position.x === x && w.position.y === y && w.position.z === z);
    if (!v) throw new Error(`no corner at ${x} ${y} ${z}`);
    return v.id;
}

const twisted = (r: { notices: readonly { code: string; message: string }[] }) => r.notices.filter((n) => n.code === 'transform.not-developable');

describe('transform.not-developable', () => {
    it('Move of one box corner off its face\'s plane warns once (the issue\'s repro)', async () => {
        const mesh = await cuboid();
        const r = await transformEntities(meshVerbContext(mesh), { entityIds: [cornerAt(mesh, 2, 2, 1)], matrix: new Matrix4().makeTranslation(0, 0, 0.6) });
        expect(r.ok).toBe(true);
        expect(twisted(r)).toEqual([{
            level: 'warning',
            code: 'transform.not-developable',
            message: 'One face is not developable: it will not unfold flat.',
        }]);
    });

    it('Rotate names itself', async () => {
        const mesh = await cuboid();
        const about = new Matrix4().makeTranslation(2, 2, 0)
            .multiply(new Matrix4().makeRotationX(0.3))
            .multiply(new Matrix4().makeTranslation(-2, -2, 0));
        const r = await transformEntities(meshVerbContext(mesh), { entityIds: [cornerAt(mesh, 2, 2, 1)], matrix: about });
        expect(r.ok).toBe(true);
        const notices = twisted(r);
        expect(notices).toHaveLength(1);
        expect(notices[0].message).toMatch(/^(One face is|\d+ faces are) not developable: (it|they) will not unfold flat\.$/);
    });

    it('bend: flat and bend: fold make no twisted face and stay silent', async () => {
        for (const bend of ['flat', 'fold'] as const) {
            const mesh = await cuboid();
            const r = await transformEntities(meshVerbContext(mesh), {
                entityIds: [cornerAt(mesh, 2, 2, 1)], matrix: new Matrix4().makeTranslation(0, 0, 0.6),
            }, { bend });
            expect(r.ok, bend).toBe(true);
            expect(twisted(r), bend).toEqual([]);
        }
    });

    it('a solid moved whole, and a top face pushed straight up, stay silent', async () => {
        const whole = await cuboid();
        const all = await transformEntities(meshVerbContext(whole), { entityIds: [...whole.faces.keys()], matrix: new Matrix4().makeTranslation(1, 2, 3) });
        expect(all.ok).toBe(true);
        expect(twisted(all)).toEqual([]);

        const box = await cuboid();
        const top = [...box.faces.values()].find((f) => box.getFaceVertices(f).every((v) => v.position.z === 1))!;
        const up = await transformEntities(meshVerbContext(box), { entityIds: [top.id], matrix: new Matrix4().makeTranslation(0, 0, 0.5) });
        expect(up.ok).toBe(true);
        expect(twisted(up)).toEqual([]);
    });
});
