/**
 * A solid unfolded into a net, the net laid flat in the
 * model (Lay Out Net), then folded up and its seams joined (Fold Up Net):
 * the round trip gives a closed solid congruent to the original. Headless
 * history (`meshVerbContext`, package members only), the W13 gate on.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { Box3, Matrix4, Vector3 } from '../math/linear';
import { meshVerbContext } from '../commands/MeshHistory';
import {
    _resetMeshPostconditionGate,
    setMeshPostconditionGate,
    setMeshPostconditionRefusalHandler,
} from '../commands/MeshPostconditionGate';
import { HalfEdgeMesh } from '../half-edge/HalfEdgeMesh';
import { addCuboidShell, addPolygonPrismShell } from '../half-edge/CuboidBuilder';
import { computeMassProperties, type MassPropertiesRecord } from '../half-edge/MassProperties';
import { validateMesh } from '../half-edge/MeshValidator';
import { foldUpNet, layOutNet } from './netVerb';
import { drawCircle } from './circleVerb';
// (Loads the arrangement: a loop the edge closes is filled from it, ADR-080 W23.)
import '../arrangement/ArrangementFaceSync';

vi.setConfig({ testTimeout: 60_000 });

/** A mesh on its own headless history (the kernel package's host, no app). */
function newDoc(): { ctx: ReturnType<typeof meshVerbContext>; mesh: HalfEdgeMesh } {
    const mesh = new HalfEdgeMesh();
    return { ctx: meshVerbContext(mesh), mesh };
}

/** Move `mesh`'s vertices with z above `z` towards the axis through (cx, cy) by `k`. */
function taperTop(mesh: HalfEdgeMesh, z: number, cx: number, cy: number, k: number): void {
    for (const v of mesh.vertices.values()) {
        if (v.position.z <= z) continue;
        v.position.set(cx + (v.position.x - cx) * k, cy + (v.position.y - cy) * k, v.position.z);
        mesh.spatialIndex.update({ id: v.id, position: v.position, type: 'vertex' });
    }
}

const regular = (n: number, r: number, cx = 0, cy = 0) =>
    Array.from({ length: n }, (_, i) => new Vector3(cx + r * Math.cos((2 * Math.PI * i) / n), cy + r * Math.sin((2 * Math.PI * i) / n), 0));

const SOLIDS: Record<string, (mesh: HalfEdgeMesh) => void> = {
    box: (mesh) => { addCuboidShell(mesh, new Box3(new Vector3(0, 0, 0), new Vector3(2, 1, 0.5))); },
    'box turned 30° and tilted off the ground': (mesh) => {
        addCuboidShell(mesh, new Box3(new Vector3(0, 0, 0), new Vector3(1.5, 1, 0.75)));
        const m = new Matrix4().makeRotationZ(Math.PI / 6).premultiply(new Matrix4().makeRotationX(0.3)).setPosition(3, -2, 1);
        for (const v of mesh.vertices.values()) {
            v.position.applyMatrix4(m);
            mesh.spatialIndex.update({ id: v.id, position: v.position, type: 'vertex' });
        }
    },
    'triangular prism': (mesh) => { addPolygonPrismShell(mesh, [new Vector3(0, 0, 0), new Vector3(3, 0, 0), new Vector3(1, 2, 0)], 1.5); },
    'hexagonal prism': (mesh) => { addPolygonPrismShell(mesh, regular(6, 1), 0.8); },
    'square frustum': (mesh) => {
        addCuboidShell(mesh, new Box3(new Vector3(-1, -1, 0), new Vector3(1, 1, 1)));
        taperTop(mesh, 0.5, 0, 0, 0.5);
    },
    'octagonal frustum (a cone with straight-edged faces)': (mesh) => {
        addPolygonPrismShell(mesh, regular(8, 1.2), 1);
        taperTop(mesh, 0.5, 0, 0, 0.6);
    },
};

/** Volume, area and principal moments: equal for congruent solids wherever they lie. */
function shape(r: MassPropertiesRecord): number[] {
    return [r.volume ?? NaN, r.area, ...(r.principal?.moments ?? [NaN, NaN, NaN])];
}

beforeEach(() => {
    setMeshPostconditionGate(true);
    setMeshPostconditionRefusalHandler(() => {});
});
afterEach(() => {
    _resetMeshPostconditionGate();
});

describe('Lay Out Net then Fold Up Net', () => {
    for (const [name, build] of Object.entries(SOLIDS)) {
        it(`round-trips a ${name} to a congruent closed solid`, async () => {
            const { ctx, mesh } = newDoc();
            build(mesh);
            const solidFaceIds = [...mesh.faces.keys()];
            const original = computeMassProperties(mesh, { faceIds: solidFaceIds });
            expect(original.closed).toBe(true);

            const laid = await layOutNet(ctx, { faceIds: solidFaceIds });
            expect(laid.ok, JSON.stringify(laid.error)).toBe(true);
            if (!laid.ok) return;
            const net = laid.value!;
            expect(net.faceIds).toHaveLength(solidFaceIds.length);
            // The net lies flat and open, beside the solid.
            const flat = computeMassProperties(mesh, { faceIds: net.faceIds });
            expect(flat.closed).toBe(false);
            expect(flat.area).toBeCloseTo(original.area, 9);
            expect(net.creases.length).toBe(solidFaceIds.length - 1);

            const folded = await foldUpNet(ctx, { faceIds: net.faceIds });
            expect(folded.ok, JSON.stringify(folded.error)).toBe(true);
            if (!folded.ok || !folded.value) return;
            expect(folded.value.outcome).toBe('reached');
            expect(folded.value.closed).toBe(true);
            expect(folded.value.joinedEdgeCount).toBeGreaterThan(0);

            const live = folded.value.faceIds;
            const result = computeMassProperties(mesh, { faceIds: live });
            expect(result.closed).toBe(true);
            const want = shape(original);
            const got = shape(result);
            for (let i = 0; i < want.length; i++) expect(got[i]).toBeCloseTo(want[i], 7);
            expect(validateMesh(mesh)).toEqual([]);
        });
    }

    it('is one undo step each, and undo puts the flat net back exactly', async () => {
        const { ctx, mesh } = newDoc();
        SOLIDS.box(mesh);
        const laid = await layOutNet(ctx, { faceIds: [...mesh.faces.keys()] });
        if (!laid.ok || !laid.value) throw new Error(laid.error?.message);
        const flat = JSON.stringify(mesh.toJSON());
        const folded = await foldUpNet(ctx, { faceIds: laid.value.faceIds });
        expect(folded.ok).toBe(true);
        ctx.commandManager.undo();
        expect(JSON.stringify(mesh.toJSON())).toBe(flat);
    });

    it('folds a net to angles it is given instead of its marks', async () => {
        const { ctx, mesh } = newDoc();
        SOLIDS.box(mesh);
        const laid = await layOutNet(ctx, { faceIds: [...mesh.faces.keys()], mark: false });
        if (!laid.ok || !laid.value) throw new Error(laid.error?.message);
        const folded = await foldUpNet(ctx, { faceIds: laid.value.faceIds, angles: laid.value.creases });
        expect(folded.ok && folded.value?.closed).toBe(true);
    });
});

describe('Fold Up Net refusals (model unchanged)', () => {
    it('refuses a seam whose two edges do not meet, naming it', async () => {
        const { ctx, mesh } = newDoc();
        SOLIDS.box(mesh);
        const laid = await layOutNet(ctx, { faceIds: [...mesh.faces.keys()] });
        if (!laid.ok || !laid.value) throw new Error(laid.error?.message);
        const before = JSON.stringify(mesh.toJSON());
        // Every crease 5° short of the box: the flaps stand apart.
        const angles = laid.value.creases.map((c) => ({ edgeId: c.edgeId, degrees: c.degrees - Math.sign(c.degrees) * 5 }));
        const folded = await foldUpNet(ctx, { faceIds: laid.value.faceIds, angles });
        expect(folded.ok).toBe(false);
        expect(folded.error?.code).toBe('seam-gap');
        expect(folded.error?.message).toMatch(/apart/);
        expect(JSON.stringify(mesh.toJSON())).toBe(before);
    });

    it('refuses a sheet that folds but does not close', async () => {
        const { ctx, mesh } = newDoc();
        SOLIDS.box(mesh);
        const top = [...mesh.faces.values()].filter((f) => mesh.getFaceVertices(f).every((v) => v.position.z > 0.25));
        // Every face but the top: an open box's net.
        const open = [...mesh.faces.keys()].filter((id) => id !== top[0].id);
        const laid = await layOutNet(ctx, { faceIds: open });
        if (!laid.ok || !laid.value) throw new Error(laid.error?.message);
        const before = JSON.stringify(mesh.toJSON());
        const folded = await foldUpNet(ctx, { faceIds: laid.value.faceIds });
        expect(folded.ok).toBe(false);
        expect(folded.error?.code).toBe('not-closed');
        expect(JSON.stringify(mesh.toJSON())).toBe(before);
    });

    it('folds an open net when a closed solid is not required', async () => {
        const { ctx, mesh } = newDoc();
        SOLIDS.box(mesh);
        const top = [...mesh.faces.values()].find((f) => mesh.getFaceVertices(f).every((v) => v.position.z > 0.25))!;
        const laid = await layOutNet(ctx, { faceIds: [...mesh.faces.keys()].filter((id) => id !== top.id) });
        if (!laid.ok || !laid.value) throw new Error(laid.error?.message);
        const folded = await foldUpNet(ctx, { faceIds: laid.value.faceIds, requireClosed: false });
        expect(folded.ok).toBe(true);
        if (!folded.ok || !folded.value) return;
        expect(folded.value.closed).toBe(false);
        // The four walls joined at the four upright corners.
        expect(folded.value.joinedEdgeCount).toBe(4);
        expect(validateMesh(mesh)).toEqual([]);
    });
});

describe('Lay Out Net refusals', () => {
    it('refuses faces that unfold into more than one net', async () => {
        const { ctx, mesh } = newDoc();
        SOLIDS.box(mesh);
        const faces = [...mesh.faces.values()];
        const bottom = faces.find((f) => mesh.getFaceVertices(f).every((v) => v.position.z < 0.25))!;
        const top = faces.find((f) => mesh.getFaceVertices(f).every((v) => v.position.z > 0.25))!;
        const laid = await layOutNet(ctx, { faceIds: [bottom.id, top.id] });
        expect(laid.ok).toBe(false);
        expect(laid.error?.code).toBe('not-one-net');
    });

    it('refuses a face with a curved edge, the model unchanged', async () => {
        const { ctx, mesh } = newDoc();
        const disc = await drawCircle(ctx, { center: [0, 0, 0], radius: 1 });
        expect(disc.ok).toBe(true);
        const before = JSON.stringify(mesh.toJSON());
        const laid = await layOutNet(ctx, { faceIds: [...mesh.faces.keys()] });
        expect(laid.error?.code).toBe('curved-edge');
        expect(JSON.stringify(mesh.toJSON())).toBe(before);
    });
});
