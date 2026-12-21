/**
 * Offset as a core verb: Node, no store, the
 * W13 gate on. Push out and in, a face set moved, a wall, a frame
 * inset, an edge-chain offset (lines and an arc), a group and a ladder
 * rung — each one undo step that undo takes back whole — and the typed
 * refusals (a single curved face, a zero distance, a chain that is not
 * one) leaving the model unchanged. A through-cut on a −1 void instance:
 * a host test.
 */
import { afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { Vector3 } from '../math/linear';
import { MeshHistory, meshVerbContext, type MeshHostContext } from '../commands/MeshHistory';
import {
    _resetMeshPostconditionGate,
    setMeshPostconditionGate,
    setMeshPostconditionRefusalHandler,
} from '../commands/MeshPostconditionGate';
import { addCuboidShell } from '../half-edge/CuboidBuilder';
import { findSolidShells } from '../half-edge/DisjointShells';
import type { ArcCurve } from '../half-edge/EdgeCurve';
import { HalfEdgeMesh, type Face } from '../half-edge/HalfEdgeMesh';
import { computeSignedVolume, validateMesh } from '../half-edge/MeshValidator';
import { loadKernel } from '../kernelLoad';
import { buildTrimmedBump } from '../half-edge/TrimmedNurbsFace.testutil';
import { offsetParams, offsetVerb, pushFaceParams, pushFaceVerb, type OffsetParams } from './offsetVerb';
import { drawRectangle } from './rectangleVerb';
import { revolveVerb } from './revolveVerb';

beforeAll(async () => {
    await loadKernel();
}, 60_000);

function doc(): { ctx: MeshHostContext; mesh: HalfEdgeMesh; cm: MeshHistory } {
    const mesh = new HalfEdgeMesh();
    const cm = new MeshHistory();
    return { ctx: meshVerbContext(mesh, cm), mesh, cm };
}

const json = (mesh: HalfEdgeMesh) => JSON.stringify(mesh.toJSON());

/** The face whose corners all have `axis` = `value`. */
function faceAt(mesh: HalfEdgeMesh, axis: 'x' | 'y' | 'z', value: number): Face {
    const face = [...mesh.faces.values()].find((f) =>
        mesh.getFaceVertices(f).every((v) => Math.abs(v.position[axis] - value) < 1e-9));
    if (!face) throw new Error(`no face at ${axis} = ${value}`);
    return face;
}

const params = (p: Partial<OffsetParams> & { mode: OffsetParams['mode'] }): OffsetParams => offsetParams.parse(p);

let refusals = 0;
beforeEach(() => {
    refusals = 0;
    setMeshPostconditionGate(true);
    setMeshPostconditionRefusalHandler(() => { refusals++; });
});
afterEach(() => { _resetMeshPostconditionGate(); });

/** Run `op`; expect one undo step named `name`, a valid mesh, and undo back to the start. */
async function oneStep(
    d: ReturnType<typeof doc>,
    name: string,
    op: () => Promise<{ ok: boolean; error?: { code: string; message: string } }>,
    check: () => void,
): Promise<void> {
    const before = json(d.mesh);
    const depth = d.cm.undoCount();
    const r = await op();
    expect(r.error).toBeUndefined();
    expect(r.ok).toBe(true);
    expect(d.cm.undoCount()).toBe(depth + 1);
    expect(d.cm.lastStep()?.name).toBe(name);
    expect(validateMesh(d.mesh)).toEqual([]);
    check();
    d.cm.undo();
    expect(json(d.mesh)).toBe(before);
    expect(refusals).toBe(0);
}

async function refused(
    d: ReturnType<typeof doc>,
    op: () => Promise<{ ok: boolean; error?: { code: string } }>,
    code: string,
): Promise<void> {
    const before = json(d.mesh);
    const depth = d.cm.undoCount();
    const r = await op();
    expect(r.ok).toBe(false);
    expect(r.error?.code).toBe(code);
    expect(d.cm.undoCount()).toBe(depth);
    expect(json(d.mesh)).toBe(before);
}

describe('offsetVerb — push', () => {
    it('pulls a box\'s top face out in place: one step named Offset, undo restores it', async () => {
        const d = doc();
        addCuboidShell(d.mesh, { min: new Vector3(0, 0, 0), max: new Vector3(1, 1, 1) });
        const top = faceAt(d.mesh, 'z', 1);
        await oneStep(d, 'Offset', async () => {
            const r = await offsetVerb(d.ctx, params({ mode: 'push', faceIds: [top.id], distance: 0.5 }));
            // The face moved in place keeps its id, and stays selected.
            expect(r.value?.ids).toEqual([top.id]);
            return r;
        }, () => {
            expect(d.mesh.faces.size).toBe(6);
            expect(faceAt(d.mesh, 'z', 1.5).id).toBe(top.id);
            expect(computeSignedVolume(d.mesh)).toBeCloseTo(1.5, 9);
        });
    });

    it('pushes it in, and the P chord (`tool.offset.face`) pushes the same way', async () => {
        const d = doc();
        addCuboidShell(d.mesh, { min: new Vector3(0, 0, 0), max: new Vector3(1, 1, 1) });
        const top = faceAt(d.mesh, 'z', 1);
        await oneStep(d, 'Offset', () => offsetVerb(d.ctx, params({ mode: 'push', faceIds: [top.id], distance: -0.25 })), () => {
            expect(computeSignedVolume(d.mesh)).toBeCloseTo(0.75, 9);
            expect(faceAt(d.mesh, 'z', 0.75)).toBeDefined();
        });
        await oneStep(d, 'Offset', () => pushFaceVerb(d.ctx, pushFaceParams.parse({ faceId: top.id, distance: -0.25 })), () => {
            expect(computeSignedVolume(d.mesh)).toBeCloseTo(0.75, 9);
        });
    });

    it('slants a box\'s top face with a shear in its plane; the walls lean', async () => {
        const d = doc();
        addCuboidShell(d.mesh, { min: new Vector3(0, 0, 0), max: new Vector3(1, 1, 1) });
        const top = faceAt(d.mesh, 'z', 1);
        await oneStep(d, 'Offset', () => offsetVerb(d.ctx, params({
            mode: 'push', faceIds: [top.id], distance: 1, shear: [0.25, 0, 0.7],
        })), () => {
            // The shear's normal part is dropped: the top is at z = 2, moved 0.25 along x.
            const raised = faceAt(d.mesh, 'z', 2);
            const xs = d.mesh.getFaceVertices(raised).map((v) => v.position.x).sort((a, b) => a - b);
            expect(xs[0]).toBeCloseTo(0.25, 9);
            expect(xs[3]).toBeCloseTo(1.25, 9);
            expect(computeSignedVolume(d.mesh)).toBeCloseTo(2, 9);
        });
    });

    it('pulls a sheet into a solid (the sketch cap)', async () => {
        const d = doc();
        await drawRectangle(d.ctx, { corners: [[0, 0, 0], [2, 0, 0], [2, 1, 0], [0, 1, 0]] });
        const sheet = [...d.mesh.faces.values()][0];
        await oneStep(d, 'Offset', () => offsetVerb(d.ctx, params({ mode: 'push', faceIds: [sheet.id], distance: 0.5 })), () => {
            expect(d.mesh.faces.size).toBe(6);
            expect(Math.abs(computeSignedVolume(d.mesh))).toBeCloseTo(1, 9);
        });
    });

    it('refuses a zero distance, the tool\'s own reason, and changes nothing', async () => {
        const d = doc();
        addCuboidShell(d.mesh, { min: new Vector3(0, 0, 0), max: new Vector3(1, 1, 1) });
        const top = faceAt(d.mesh, 'z', 1);
        await refused(d, () => offsetVerb(d.ctx, params({ mode: 'push', faceIds: [top.id], distance: 0 })), 'offset.rejected');
    });

    it('pushes a loose trimmed freeform sheet into a slab, in one step', async () => {
        const d = doc();
        buildTrimmedBump(d.mesh);
        const patch = [...d.mesh.faces.values()].find((f) => f.surface.kind === 'trimmed-patch')!;
        await oneStep(d, 'Offset', () => offsetVerb(d.ctx, params({ mode: 'push', faceIds: [patch.id], distance: 0.2 })), () => {
            expect(findSolidShells(d.mesh).solids).toHaveLength(1);
            expect(computeSignedVolume(d.mesh)).toBeGreaterThan(0);
        });
    });

    it('refuses a slant on a face that can only be pushed square (a disc)', async () => {
        const d = doc();
        const { face: half } = d.mesh.makeCircleEdge(new Vector3(), 2, new Vector3(0, 0, 1));
        await refused(
            d,
            () => offsetVerb(d.ctx, params({ mode: 'push', faceIds: [half.id], distance: 1, shear: [0.5, 0, 0] })),
            'offset.cannot-slant',
        );
    });
});

describe('offsetVerb — face sets', () => {
    it('moves two faces of a box in place (Offset faces): the box grows', async () => {
        const d = doc();
        addCuboidShell(d.mesh, { min: new Vector3(0, 0, 0), max: new Vector3(1, 1, 1) });
        const top = faceAt(d.mesh, 'z', 1);
        const side = faceAt(d.mesh, 'x', 1);
        await oneStep(d, 'Offset Faces', async () => {
            const r = await offsetVerb(d.ctx, params({ mode: 'move', faceIds: [top.id, side.id], distance: 0.25 }));
            expect(r.value?.ids).toEqual([top.id, side.id]);
            return r;
        }, () => {
            expect(d.mesh.faces.size).toBe(6);
            expect(computeSignedVolume(d.mesh)).toBeCloseTo(1.25 * 1.25, 9);
        });
    });

    it('gives a sheet a wall (Offset wall): a slab', async () => {
        const d = doc();
        await drawRectangle(d.ctx, { corners: [[0, 0, 0], [2, 0, 0], [2, 1, 0], [0, 1, 0]] });
        const sheet = [...d.mesh.faces.values()][0];
        await oneStep(d, 'Offset Wall', () => offsetVerb(d.ctx, params({ mode: 'wall', faceIds: [sheet.id], distance: 0.1 })), () => {
            expect(d.mesh.faces.size).toBe(6);
            expect(Math.abs(computeSignedVolume(d.mesh))).toBeCloseTo(0.2, 9);
        });
    });

    it('gives part of a sheet a wall: a slab, the rest of the sheet joined at its edge (decision 2026-12-21)', async () => {
        const d = doc();
        await drawRectangle(d.ctx, { corners: [[0, 0, 0], [2, 0, 0], [2, 1, 0], [0, 1, 0]] });
        await drawRectangle(d.ctx, { corners: [[2, 0, 0], [3, 0, 0], [3, 1, 0], [2, 1, 0]] });
        expect(d.mesh.faces.size).toBe(2);
        const part = [...d.mesh.faces.values()].find((f) => d.mesh.getFaceVertices(f).every((v) => v.position.x <= 2 + 1e-9))!;
        const rest = [...d.mesh.faces.values()].find((f) => f !== part)!;
        await oneStep(d, 'Offset Wall', () => offsetVerb(d.ctx, params({ mode: 'wall', faceIds: [part.id], distance: 0.1 })), () => {
            expect(d.mesh.faces.size).toBe(7);
            expect(d.mesh.faces.has(rest.id)).toBe(true);
            expect(Math.abs(computeSignedVolume(d.mesh))).toBeCloseTo(0.2, 9);
        });
    });

    it('joins a box the moved face runs into, as a push does (fuzz hunt ed0be730ed)', async () => {
        // Before, the two boxes were left overlapping in one mesh: it then
        // bounded the overlap twice, and a later Subtract lost volume.
        const d = doc();
        addCuboidShell(d.mesh, { min: new Vector3(0, 0, 0), max: new Vector3(1, 1, 1) });
        addCuboidShell(d.mesh, { min: new Vector3(0, 0, 2), max: new Vector3(1, 1, 3) });
        const top = faceAt(d.mesh, 'z', 1);
        await oneStep(d, 'Offset Faces', () => offsetVerb(d.ctx, params({ mode: 'move', faceIds: [top.id], distance: 1.5 })), () => {
            expect(findSolidShells(d.mesh).solids).toHaveLength(1);
            expect(computeSignedVolume(d.mesh)).toBeCloseTo(3, 9);
        });
    });

    it('joins a box the wall runs into, as a push does (fuzz hunt 2af00a2824)', async () => {
        // Before, the wall's slab and the box were left overlapping in one
        // mesh: it then bounded the overlap twice, and a later Unite with it seemed to lose volume.
        const d = doc();
        addCuboidShell(d.mesh, { min: new Vector3(0, 0, 0), max: new Vector3(1, 1, 1) });
        addCuboidShell(d.mesh, { min: new Vector3(0, 0, 2), max: new Vector3(1, 1, 3) });
        const top = faceAt(d.mesh, 'z', 1);
        await oneStep(d, 'Offset Wall', () => offsetVerb(d.ctx, params({ mode: 'wall', faceIds: [top.id], distance: 1.5 })), () => {
            expect(findSolidShells(d.mesh).solids).toHaveLength(1);
            expect(computeSignedVolume(d.mesh)).toBeCloseTo(2, 9);
        });
    });

    it('refuses a move past where an edge beside the faces would vanish, naming the limit', async () => {
        const d = doc();
        addCuboidShell(d.mesh, { min: new Vector3(0, 0, 0), max: new Vector3(1, 1, 1) });
        const top = faceAt(d.mesh, 'z', 1);
        const bottom = faceAt(d.mesh, 'z', 0);
        await refused(
            d,
            () => offsetVerb(d.ctx, params({ mode: 'move', faceIds: [top.id, bottom.id], distance: -0.6 })),
            'offset-wall-refused',
        );
    });
});

describe('offsetVerb — move a revolve\'s end face', () => {
    it('moves the end face along its normal; the arcs follow its corners and the rest stays (a fuzz find)', async () => {
        // The Revolve's record read the moved end face as an edited
        // profile and turned it round the axis, leaving four arcs 0.25 from their vertices.
        const d = doc();
        const drawn = await drawRectangle(d.ctx, { corners: [[1.5, 0, 0], [4, 0, 0], [4, 0, 3], [1.5, 0, 3]] });
        expect((await revolveVerb(d.ctx, { profile: { kind: 'face', faceId: drawn.created.faces[0] }, axis: { from: [0, 0, 0], to: [0, 0, 1] }, degrees: 90 })).ok).toBe(true);
        const end = faceAt(d.mesh, 'y', 0);
        const far = faceAt(d.mesh, 'x', 0);
        const farCorners = d.mesh.getFaceVertices(far).map((v) => v.position.clone());
        const before = computeSignedVolume(d.mesh);
        await oneStep(d, 'Offset Faces', () => offsetVerb(d.ctx, params({ mode: 'move', faceIds: [end.id], distance: 0.25 })), () => {
            expect(computeSignedVolume(d.mesh)).toBeGreaterThan(before);
            d.mesh.getFaceVertices(far).forEach((v, i) => expect(v.position.distanceTo(farCorners[i])).toBe(0));
        });
    });
});

describe('offsetVerb — frame inset', () => {
    it('insets a box\'s top face: N + 1 new faces, the inner face returned', async () => {
        const d = doc();
        addCuboidShell(d.mesh, { min: new Vector3(0, 0, 0), max: new Vector3(1, 1, 1) });
        const top = faceAt(d.mesh, 'z', 1);
        await oneStep(d, 'Frame Inset', async () => {
            const r = await offsetVerb(d.ctx, params({ mode: 'inset', faceIds: [top.id], distance: 0.2 }));
            const inner = d.mesh.faces.get(r.value!.ids[0])!;
            const xs = d.mesh.getFaceVertices(inner).map((v) => v.position.x).sort((a, b) => a - b);
            expect(xs[0]).toBeCloseTo(0.2, 9);
            expect(xs[3]).toBeCloseTo(0.8, 9);
            return r;
        }, () => {
            expect(d.mesh.faces.size).toBe(6 + 4);
        });
    });

    it('refuses an inset past the safe limit, naming it', async () => {
        const d = doc();
        addCuboidShell(d.mesh, { min: new Vector3(0, 0, 0), max: new Vector3(1, 1, 1) });
        const top = faceAt(d.mesh, 'z', 1);
        await refused(d, () => offsetVerb(d.ctx, params({ mode: 'inset', faceIds: [top.id], distance: 0.7 })), 'offset.frame-inset-too-far');
    });

    it('refuses an outset of a solid\'s face: the ring would be a flange of no thickness outside the solid', async () => {
        // Found by fuzzing: a 3 × 0.5 × 0.5 box turned 45°, its bottom face outset by 1.5,
        // committed a ring folded onto itself outside the solid; the gate passed it (rule 36c is opt-in).
        const d = doc();
        addCuboidShell(d.mesh, { min: new Vector3(0, 0, 0), max: new Vector3(1, 1, 1) });
        const top = faceAt(d.mesh, 'z', 1);
        await refused(d, () => offsetVerb(d.ctx, params({ mode: 'inset', faceIds: [top.id], distance: -0.3 })), 'offset.frame-outset-off-face');
    });

    it('still outsets a face inside a larger flat face, and a loose sheet', async () => {
        // The ring is built outside the face, in the face around it, which
        // gives the strip up: the face keeps its outline, and nothing is
        // covered twice (rule 20, 2026-11-26; the old outset laid a face on
        // the moved-out outline over a ring wound against it).
        const d = doc();
        addCuboidShell(d.mesh, { min: new Vector3(0, 0, 0), max: new Vector3(1, 1, 1) });
        const top = faceAt(d.mesh, 'z', 1);
        const first = await offsetVerb(d.ctx, params({ mode: 'inset', faceIds: [top.id], distance: 0.3 }));
        const inner = d.mesh.faces.get(first.value!.ids[0])!;
        // Bordered by the four quads of the first frame: no one face to build in, refused with the reason.
        await refused(d, () => offsetVerb(d.ctx, params({ mode: 'inset', faceIds: [inner.id], distance: -0.1 })), 'offset.frame-outset-off-face');
        // A rectangle drawn on a box's top: its ring is cut from the top around it.
        const e = doc();
        addCuboidShell(e.mesh, { min: new Vector3(0, 0, 0), max: new Vector3(4, 4, 1) });
        await drawRectangle(e.ctx, { corners: [[1, 1, 1], [3, 1, 1], [3, 2, 1], [1, 2, 1]] });
        const drawn = [...e.mesh.faces.values()].find((f) => e.mesh.getFaceVertices(f).every((v) => v.position.z === 1 && v.position.x >= 1 && v.position.x <= 3 && v.position.y >= 1 && v.position.y <= 2))!;
        const faces = e.mesh.faces.size;
        await oneStep(e, 'Frame Inset', () => offsetVerb(e.ctx, params({ mode: 'inset', faceIds: [drawn.id], distance: -0.25 })), () => {
            expect(computeSignedVolume(e.mesh)).toBeCloseTo(16, 9);
            expect(e.mesh.faces.size).toBe(faces + 4);
            expect(e.mesh.faces.get(drawn.id)).toBeDefined();
            expect(validateMesh(e.mesh, '+1', { expectClosed: true })).toEqual([]);
        });
        await drawRectangle(d.ctx, { corners: [[3, 0, 0], [5, 0, 0], [5, 1, 0], [3, 1, 0]] });
        const sheet = [...d.mesh.faces.values()].find((f) => d.mesh.getFaceVertices(f).every((v) => v.position.x >= 3))!;
        await oneStep(d, 'Frame Inset', () => offsetVerb(d.ctx, params({ mode: 'inset', faceIds: [sheet.id], distance: -0.2 })), () => {
            expect(validateMesh(d.mesh)).toEqual([]);
        });
    });
});

describe('offsetVerb — edge chains, groups and rungs', () => {
    /** A free L: (0,0) → (2,0) → (2,2), in z = 0. Returns its edge ids. */
    function freeL(mesh: HalfEdgeMesh): string[] {
        const a = mesh.addVertex(new Vector3(0, 0, 0));
        const { edge: e1, vertex: b } = mesh.makeEdgeVertex(a, new Vector3(2, 0, 0));
        const { edge: e2 } = mesh.makeEdgeVertex(b, new Vector3(2, 2, 0));
        return [e1.id, e2.id];
    }

    it('offsets an open chain of lines (Offset edges): the copy and the band between', async () => {
        const d = doc();
        const edges = freeL(d.mesh);
        await oneStep(d, 'Offset Edges', async () => {
            const r = await offsetVerb(d.ctx, params({ mode: 'chain', edgeIds: edges, distance: 0.5, toward: [1, 1, 0] }));
            expect(r.value?.ids).toEqual(edges);
            return r;
        }, () => {
            // The copy runs inside the L: (0, 0.5) → (1.5, 0.5) → (1.5, 2).
            for (const p of [[0, 0.5], [1.5, 0.5], [1.5, 2]]) {
                expect(d.mesh.findVertexAt(new Vector3(p[0], p[1], 0))).toBeTruthy();
            }
            expect(d.mesh.faces.size).toBe(1);
        });
    });

    it('offsets an arc as a chain: the concentric arc', async () => {
        const d = doc();
        const a = d.mesh.addVertex(new Vector3(2, 0, 0));
        const b = d.mesh.addVertex(new Vector3(-2, 0, 0));
        const arc: ArcCurve = {
            type: 'arc', center: new Vector3(), normal: new Vector3(0, 0, 1), refAxis: new Vector3(1, 0, 0),
            radius: 2, startAngle: 0, sweepAngle: Math.PI,
        };
        const he = d.mesh.makeArcEdge(a, b, arc);
        await oneStep(d, 'Offset Edges', () => offsetVerb(d.ctx, params({
            mode: 'chain', edgeIds: [he.id], distance: 0.5, toward: [0, 3, 0],
        })), () => {
            const radii = [...d.mesh.halfEdges.values()]
                .filter((h) => h.curve.type === 'arc')
                .map((h) => (h.curve as ArcCurve).radius);
            expect(radii.some((r) => Math.abs(r - 2.5) < 1e-9)).toBe(true);
            expect(d.mesh.faces.size).toBe(1);
        });
    });

    it('refuses edges that are not one open planar chain', async () => {
        const d = doc();
        addCuboidShell(d.mesh, { min: new Vector3(0, 0, 0), max: new Vector3(1, 1, 1) });
        const top = faceAt(d.mesh, 'z', 1);
        const loop = d.mesh.getFaceHalfEdges(top, 'outer').map((h) => h.id);
        await refused(d, () => offsetVerb(d.ctx, params({ mode: 'chain', edgeIds: loop, distance: 0.1 })), 'offset.not-a-chain');
    });

    it('refuses a zero chain distance with the tool\'s code', async () => {
        const d = doc();
        const edges = freeL(d.mesh);
        await refused(d, () => offsetVerb(d.ctx, params({ mode: 'chain', edgeIds: edges, distance: 0 })), 'offset-chain-refused');
    });

    it('moves loose vertices as a group (Offset selection): each draws its edge', async () => {
        const d = doc();
        const p = d.mesh.addVertex(new Vector3(0, 0, 0));
        const q = d.mesh.addVertex(new Vector3(3, 0, 0));
        await oneStep(d, 'Offset Selection', async () => {
            const r = await offsetVerb(d.ctx, params({ mode: 'group', vertexIds: [p.id, q.id], vector: [0, 0, 1] }));
            expect(r.value?.ids).toHaveLength(2);
            return r;
        }, () => {
            expect(d.mesh.findVertexAt(new Vector3(0, 0, 1))).toBeTruthy();
            expect(d.mesh.findVertexAt(new Vector3(3, 0, 1))).toBeTruthy();
        });
    });

    it('sweeps one free edge into a fin (Offset edge to face), and a vertex into an edge', async () => {
        const d = doc();
        const a = d.mesh.addVertex(new Vector3(0, 0, 0));
        const { edge } = d.mesh.makeEdgeVertex(a, new Vector3(2, 0, 0));
        await oneStep(d, 'Offset Edge to Face', async () => {
            const r = await offsetVerb(d.ctx, params({ mode: 'ladder', edgeIds: [edge.id], vector: [0, 0, 1] }));
            expect(r.value?.ids).toHaveLength(1);
            return r;
        }, () => {
            expect(d.mesh.faces.size).toBe(1);
        });
        await oneStep(d, 'Offset Point to Edge', () => offsetVerb(d.ctx, params({
            mode: 'ladder', vertexIds: [a.id], vector: [0, 1, 0],
        })), () => {
            expect(d.mesh.findVertexAt(new Vector3(0, 1, 0))).toBeTruthy();
        });
    });

    it('refuses a group of edges and vertices together, and a zero group vector', async () => {
        const d = doc();
        const edges = freeL(d.mesh);
        const p = d.mesh.addVertex(new Vector3(5, 5, 0));
        await refused(d, () => offsetVerb(d.ctx, params({
            mode: 'group', edgeIds: edges, vertexIds: [p.id], vector: [0, 0, 1],
        })), 'offset.mixed-selection');
        await refused(d, () => offsetVerb(d.ctx, params({ mode: 'group', vertexIds: [p.id], vector: [0, 0, 0] })), 'offset-group-zero');
    });
});

describe('offsetParams', () => {
    it('checks each mode\'s operands and amount', () => {
        expect(offsetParams.safeParse({ mode: 'push', faceIds: ['f'] }).success).toBe(false);
        expect(offsetParams.safeParse({ mode: 'push', faceIds: ['f', 'g'], distance: 1 }).success).toBe(false);
        expect(offsetParams.safeParse({ mode: 'wall', faceIds: ['f', 'g'], distance: 1 }).success).toBe(true);
        expect(offsetParams.safeParse({ mode: 'chain', distance: 1 }).success).toBe(false);
        expect(offsetParams.safeParse({ mode: 'ladder', vertexIds: ['v'], edgeIds: ['e'], vector: [0, 0, 1] }).success).toBe(false);
        expect(offsetParams.safeParse({ mode: 'group', edgeIds: ['e'], vector: [0, 0, 1] }).success).toBe(true);
    });

    it('a face that is not in the edited Context is refused', async () => {
        const d = doc();
        await refused(d, () => offsetVerb(d.ctx, params({ mode: 'push', faceIds: ['nope'], distance: 1 })), 'unknown-face');
    });
});
