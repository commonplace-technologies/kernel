/**
 * The tessellation contract (`KernelTessellation.ts`) re-emits only what an
 * edit touched: a second frame with nothing changed re-emits nothing and
 * hands back the same records; an edit re-emits the faces and edges it
 * touched and no other, read off the journal or off the last frame. Its
 * records name the model's ids. That the viewport draws from the frames
 * exactly what the renderer drew before the contract is pinned beside the
 * renderer.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { KERNEL_SELF_CHECKS } from '../hostEnvironment';
import { readFileSync } from 'node:fs';
import { readStepBodies } from '../io/generated-import/stepBodies';
import { Vector3 } from '../math/linear';
import { HalfEdgeMesh, type HalfEdge } from './HalfEdgeMesh';
import { addCuboidShell } from './CuboidBuilder';
import { frameStateOf, kernelTessellation, loadTessellationDigest, type TessellationFrame, type TessellationOptions } from './KernelTessellation';
import { setKernelJournal } from './KernelJournal';
import { collectPointMarkPositions, resolveHostPatchViewportFill, selectedEdgeSegments } from './ViewportFill';
import { buildMonogonSolid, attachDecal } from './DevelopedArcTrim.testutil';
import { buildWindowedBox } from './InscribedThroughCut.testutil';
import { FRAMES as PRISM_FRAMES } from './ConcavePrismFixtures.testutil';
import { loadDevelopedArcEvaluator } from './DevelopedArcCore';
import { loadHostPatchImpl } from './HostPatchCore';
import { nurbsDomeBox, FRAMES } from '../bsp/GridSolids.testutil';
import { cylinderWall, surfaceAt } from '../bsp/TessellationGateway.hostPatch.testutil';
import { sketchDrawSegment } from '../arrangement/ArrangementFaceSync';
import { retagEdgeAsSurfaceTrim } from './MeshSurfaceTrimEdges';
import { meshOf } from './ModelTable';
import { forgetKeptDrawings } from './SamplerTape';
import { hasRails, isRuledChain } from './FaceSurface';

beforeAll(async () => {
    await loadTessellationDigest();
    await loadDevelopedArcEvaluator();
    await loadHostPatchImpl();
});

// ─── fixtures ────────────────────────────────────────────────────────

function boxes(n = 3): HalfEdgeMesh {
    const mesh = new HalfEdgeMesh();
    for (let i = 0; i < n; i++) addCuboidShell(mesh, { min: new Vector3(3 * i, 0, 0), max: new Vector3(3 * i + 2, 2, 1 + i) });
    return mesh;
}

/** A faceted column whose vertical edges are smoothed: the smoothed normals path. */
function softColumn(sides = 12): HalfEdgeMesh {
    const mesh = new HalfEdgeMesh();
    const first = mesh.addVertex(new Vector3(1, 0, 0));
    let prev = first;
    for (let i = 1; i < sides; i++) {
        const a = (2 * Math.PI * i) / sides;
        prev = mesh.makeEdgeVertex(prev, new Vector3(Math.cos(a), Math.sin(a), 0)).vertex;
    }
    mesh.makeFaceEdge(prev, first);
    const base = [...mesh.faces.values()][0];
    const before = new Set(mesh.halfEdges.keys());
    mesh.extrudeFace(base, 3);
    for (const h of mesh.halfEdges.values()) {
        if (before.has(h.id) || !h.twin) continue;
        const a = h.twin.vertex.position;
        const b = h.vertex.position;
        if (Math.abs(a.x - b.x) < 1e-9 && Math.abs(a.y - b.y) < 1e-9) { h.isSoft = true; h.twin.isSoft = true; }
    }
    return mesh;
}

/** A box with a free polyline beside it and a slit drawn into its top from a corner (detached wires). */
function boxWithWires(): HalfEdgeMesh {
    const mesh = boxes(1);
    let v = mesh.addVertex(new Vector3(-3, 0, 0));
    v = mesh.makeEdgeVertex(v, new Vector3(-3, 1, 0)).vertex;
    mesh.makeEdgeVertex(v, new Vector3(-2, 1, 0.5));
    const corner = [...mesh.vertices.values()].find((x) => x.position.equals(new Vector3(0, 0, 1)))!;
    mesh.makeEdgeVertex(corner, new Vector3(0.5, 0.5, 1));
    return mesh;
}

function windowedBox(): HalfEdgeMesh {
    const mesh = new HalfEdgeMesh();
    buildWindowedBox(mesh, PRISM_FRAMES[1]);
    return mesh;
}

function decalCylinder(): HalfEdgeMesh {
    const { mesh, wall } = buildMonogonSolid({ center: new Vector3(1, 2, 3), axis: new Vector3(0.3, -0.5, 0.8).normalize(), radius: 3, height: 5 });
    attachDecal(mesh, wall, { center: [0.3, 0.4], radius: 0.6 });
    return mesh;
}

function hostPatchPane(): HalfEdgeMesh {
    const { mesh, host } = cylinderWall('m', 5, 8);
    const corners = [[0.125, 0.2], [0.375, 0.2], [0.375, 0.55], [0.125, 0.55]].map(([u, v]) => mesh.addVertex(surfaceAt(host, u, v)));
    const drawn: HalfEdge[] = [];
    for (let i = 0; i < 4; i++) {
        const segs = sketchDrawSegment(mesh, corners[i], corners[(i + 1) % 4]);
        for (const seg of segs) retagEdgeAsSurfaceTrim(mesh, seg, mesh.faces.get(host.id)!);
        drawn.push(...segs);
    }
    const pane = [...mesh.faces.values()].find((f) => f.id !== host.id
        && mesh.getFaceHalfEdges(f).some((h) => drawn.includes(h) || drawn.includes(h.twin!)))!;
    pane.surface = { kind: 'host-patch', hostFaceId: host.id, offset: 0 };
    return mesh;
}

function withPointMark(): HalfEdgeMesh {
    const mesh = boxes(1);
    const v = mesh.addVertex(new Vector3(5, 5, 5));
    v.isPoint = true;
    return mesh;
}

// ─── options ─────────────────────────────────────────────────────────

const PLAIN: TessellationOptions = { curvature: false, faceDebug: false };

const xyz = (pts: readonly Vector3[]) => pts.flatMap((p) => [p.x, p.y, p.z]);

describe('the contract\'s frame', () => {

    it('the fixtures are what they say: a hole, a surface trim, a host patch, a NURBS face, soft edges', () => {
        const faces = (m: HalfEdgeMesh) => [...m.faces.values()];
        const holed = windowedBox();
        expect(faces(holed).some((f) => f.innerLoops.length > 0)).toBe(true);
        // The holed cap is earcut, so its corners are on the drag map.
        expect(kernelTessellation(holed)!.frame(PLAIN).faces.some((f) => f.cornerIds.length > 0)).toBe(true);
        expect([...decalCylinder().halfEdges.values()].some((h) => h.curve.type === 'surface-trim')).toBe(true);
        expect(faces(hostPatchPane()).some((f) => f.surface.kind === 'host-patch')).toBe(true);
        expect(faces(nurbsDomeBox(FRAMES[0]).mesh).some((f) => f.surface.kind === 'nurbs-surface-bicubic')).toBe(true);
        expect([...softColumn().halfEdges.values()].some((h) => h.isSoft)).toBe(true);
    });

    it('the wires carry their ids, and the pick ids are the model\'s', () => {
        const mesh = boxWithWires();
        const frame = kernelTessellation(mesh)!.frame(PLAIN);
        for (const e of frame.edges) {
            const h = mesh.halfEdges.get(e.id)!;
            expect(e.endId).toBe(h.vertex.id);
            expect(e.startId).toBe(h.twin!.vertex.id);
        }
        for (const f of frame.faces) {
            expect(mesh.faces.has(f.face.id)).toBe(true);
            for (const id of f.cornerIds) expect(mesh.vertices.has(id)).toBe(true);
        }
        const wires = frame.edges.filter((e) => {
            const h = mesh.halfEdges.get(e.id)!;
            return !h.face && !h.twin?.face;
        });
        expect(wires.length).toBe(3);
    });

    it('point marks, the selection outline and the selected vertices read as before', () => {
        const mesh = withPointMark();
        const t = kernelTessellation(mesh)!;
        expect(Array.from(t.pointMarks())).toEqual(collectPointMarkPositions(mesh));
        const someEdge = [...mesh.halfEdges.values()][3];
        const v = [...mesh.vertices.values()][2];
        const sel = new Set([someEdge.id, v.id]);
        expect(Array.from(t.selectedEdgeSegments(sel))).toEqual(xyz(selectedEdgeSegments(mesh, sel)));
        expect(Array.from(t.selectedVertexPositions(sel))).toEqual([v.position.x, v.position.y, v.position.z]);
    });
});

// ─── incremental ─────────────────────────────────────────────────────

function incident(mesh: HalfEdgeMesh, vertexId: string): { faces: Set<string>; edges: Set<string> } {
    const faces = new Set<string>();
    const edges = new Set<string>();
    const frame = kernelTessellation(mesh)!.frame(PLAIN);
    for (const e of frame.edges) if (e.startId === vertexId || e.endId === vertexId) edges.add(e.id);
    for (const f of mesh.faces.values()) if (mesh.getFaceVertices(f, 'all').some((v) => v.id === vertexId)) faces.add(f.id);
    return { faces, edges };
}

/**
 * The faces and edges `after` draws differently from `before`. A moved
 * corner twists a face; the core samples its rails more densely, and the
 * faces across them take the same samples (no T-junction), so they are
 * drawn anew too.
 */
function redrawn(before: TessellationFrame, after: TessellationFrame): { faces: Set<string>; edges: Set<string> } {
    const same = (a: ArrayLike<number>, b: ArrayLike<number>) => a.length === b.length && Array.from(a).every((x, i) => x === b[i]);
    const facesBefore = new Map(before.faces.map((f) => [f.face.id, f.positions]));
    const edgesBefore = new Map(before.edges.map((e) => [e.id, e.points]));
    const faces = new Set(after.faces.filter((f) => !same(facesBefore.get(f.face.id) ?? [], f.positions)).map((f) => f.face.id));
    const edges = new Set(after.edges.filter((e) => !same(edgesBefore.get(e.id) ?? [], e.points)).map((e) => e.id));
    return { faces, edges };
}

/** The faces across an edge from one of `faces`. */
function neighbors(mesh: HalfEdgeMesh, faces: ReadonlySet<string>): Set<string> {
    const out = new Set(faces);
    for (const id of faces) {
        for (const he of mesh.getFaceHalfEdges(mesh.faces.get(id)!)) if (he.twin?.face) out.add(he.twin.face.id);
    }
    return out;
}

// Each case runs on a plain mesh (the content digest) and on a journaled
// one (ADR-120 P4: kept on the journal's word, checked against the digest).
describe.each([false, true])('an edit re-emits only what it touched (journal %s)', (journal) => {
    let was = false;
    beforeAll(() => { was = setKernelJournal(journal); });
    afterAll(() => { setKernelJournal(was); });

    it('a frame with nothing changed re-emits nothing and keeps every record', () => {
        const mesh = boxes(3);
        const t = kernelTessellation(mesh)!;
        const first = t.frame(PLAIN);
        expect(first.reemittedFaces.length).toBe(18);
        const second = t.frame(PLAIN);
        expect(second.reemittedFaces).toEqual([]);
        expect(second.reemittedEdges).toEqual([]);
        second.faces.forEach((f, i) => expect(f).toBe(first.faces[i]));
        second.edges.forEach((e, i) => expect(e).toBe(first.edges[i]));
    });

    it('moving one corner re-emits its three faces and three edges, and what the face it twisted redrew', () => {
        const mesh = boxes(3);
        const t = kernelTessellation(mesh)!;
        const before = t.frame(PLAIN);
        const v = [...mesh.vertices.values()][9];
        const { faces, edges } = incident(mesh, v.id);
        expect(faces.size).toBe(3);
        expect(edges.size).toBe(3);
        v.position.z += 0.25;
        const frame = t.frame(PLAIN);
        const changed = redrawn(before, frame);
        expect(new Set(frame.reemittedFaces)).toEqual(new Set([...faces, ...changed.faces]));
        expect(new Set(frame.reemittedEdges)).toEqual(new Set([...edges, ...changed.edges]));
        // Only the faces at the corner, and across an edge from them.
        for (const id of frame.reemittedFaces) expect(neighbors(mesh, faces).has(id)).toBe(true);
        expect(changed.faces.size).toBeGreaterThan(faces.size);
    });

    it('a recolored face is the only face re-emitted', () => {
        const mesh = boxes(2);
        const t = kernelTessellation(mesh)!;
        t.frame(PLAIN);
        const face = [...mesh.faces.values()][4];
        face.color = '#ff0000';
        const frame = t.frame(PLAIN);
        expect(frame.reemittedFaces).toEqual([face.id]);
        expect(frame.reemittedEdges).toEqual([]);
        expect(frame.faces.find((f) => f.face.id === face.id)!.face.color).toBe('#ff0000');
    });

    it('on a smoothed column, a moved vertex re-emits the faces whose smoothed normals it changed', () => {
        const mesh = softColumn();
        const t = kernelTessellation(mesh)!;
        t.frame(PLAIN);
        const v = [...mesh.vertices.values()][3];
        v.position.x += 0.1;
        const frame = t.frame(PLAIN);
        expect(frame.reemittedFaces.length).toBeGreaterThan(0);
        expect(frame.reemittedFaces.length).toBeLessThan(mesh.faces.size);
    });

    it('a line splitting a face re-emits the two new faces, not the rest', () => {
        const mesh = boxes(2);
        const t = kernelTessellation(mesh)!;
        t.frame(PLAIN);
        const before = new Set(mesh.faces.keys());
        const top = [...mesh.faces.values()].find((f) => mesh.getFaceVertices(f).every((x) => x.position.z === 1))!;
        const [a, , c] = mesh.getFaceVertices(top);
        mesh.makeFaceEdge(a, c);
        const frame = t.frame(PLAIN);
        const fresh = [...mesh.faces.keys()].filter((id) => !before.has(id) || id === top.id);
        expect(new Set(frame.reemittedFaces)).toEqual(new Set(fresh.filter((id) => mesh.faces.has(id))));
        expect(frame.reemittedFaces.length).toBeLessThanOrEqual(2);
    });

    it('a restore into the same mesh (undo) re-emits every face', () => {
        const mesh = boxes(2);
        const json = mesh.toJSON();
        const t = kernelTessellation(mesh)!;
        t.frame(PLAIN);
        [...mesh.vertices.values()][0].position.x -= 0.5;
        t.frame(PLAIN);
        mesh.fromJSON(json);
        const frame = t.frame(PLAIN);
        expect(frame.reemittedFaces.length).toBe(mesh.faces.size);
    });

    it('turning curvature mode on re-emits everything', () => {
        const mesh = buildMonogonSolid({ radius: 1, height: 2 }).mesh;
        const t = kernelTessellation(mesh)!;
        t.frame(PLAIN);
        const frame = t.frame({ curvature: true, faceDebug: false });
        expect(frame.reemittedFaces.length).toBe(frame.faces.length);
    });
});

describe('the journal reader (ADR-120 P4)', () => {
    let was = false;
    beforeAll(() => { was = setKernelJournal(true); });
    afterAll(() => { setKernelJournal(was); });

    it('a drag frame is read off the last frame: only the moved corner\'s faces and edges, and what they redrew, are re-emitted', () => {
        const mesh = boxes(40);
        const t = kernelTessellation(mesh)!;
        const first = t.frame(PLAIN);
        t.frame(PLAIN);
        const v = [...mesh.vertices.values()][100];
        const { faces, edges } = incident(mesh, v.id);
        v.position.z += 0.1;
        const frame = t.frame(PLAIN);
        const changed = redrawn(first, frame);
        expect(new Set(frame.reemittedFaces)).toEqual(new Set([...faces, ...changed.faces]));
        expect(new Set(frame.reemittedEdges)).toEqual(new Set([...edges, ...changed.edges]));
        // Read by position: the index of the last frame was built.
        expect((frameStateOf(t) as { last: { index: unknown } }).last.index).not.toBeNull();
        frame.faces.forEach((f, i) => { if (!frame.reemittedFaces.includes(f.face.id)) expect(f).toBe(first.faces[i]); });
    });

    // The oracle is a self-check: a shipped kernel trusts the journal.
    it.skipIf(!KERNEL_SELF_CHECKS)('throws when a record changed behind the journal', () => {
        const mesh = boxes(2);
        const t = kernelTessellation(mesh)!;
        t.frame(PLAIN);
        t.frame(PLAIN);
        const v = [...mesh.vertices.values()][0];
        (v.position as unknown as { _z: number })._z += 1;
        expect(() => t.frame(PLAIN)).toThrow(/changed behind the journal/);
    });
});

// A mesh drawn from the tessellation core (an imported part, NIST FTC 11)
// keeps the core's fill while its journal reads no write, and builds it
// afresh after one (plan 2026-11-24, slices T5–T8: the fill once ran the
// core over the whole mesh on every frame). Without the journal it is
// built every frame, keeping each face it would draw the same.
describe.each([false, true])('the core fill is kept while the mesh is unchanged (journal %s)', (journal) => {
    let was = false;
    beforeAll(() => { was = setKernelJournal(journal); });
    afterAll(() => { setKernelJournal(was); });

    it('a second frame keeps every record; a moved corner redraws the faces at it', async () => {
        const read = await readStepBodies(new Uint8Array(readFileSync('test-models/cases/files/public/nist/nist_ftc_11_asme1_rb.stp')));
        if (!read.ok) throw new Error(read.error.message);
        const mesh = meshOf(read.bodies[0].model);
        const t = kernelTessellation(mesh)!;
        const first = t.frame(PLAIN);
        expect(first.reemittedFaces.length).toBe(mesh.faces.size);
        // Without the journal the fill is built again, but every face of it
        // is kept from the last (`SamplerTape`), so no record changes.
        const second = t.frame(PLAIN);
        expect(second.reemittedFaces).toEqual([]);
        second.faces.forEach((f, i) => expect(f).toBe(first.faces[i]));
        const he = [...mesh.halfEdges.values()].find((h) => h.face)!;
        const v = he.vertex;
        const faces = new Set([...mesh.halfEdges.values()].filter((h) => h.vertex === v && h.face).map((h) => h.face!.id));
        v.position.z += 1e-3;
        const third = t.frame(PLAIN);
        for (const id of faces) expect(third.reemittedFaces).toContain(id);
        const at = (fr: typeof first, id: string) => Array.from(fr.faces.find((f) => f.face.id === id)!.positions);
        expect([...faces].some((id) => at(third, id).join() !== at(first, id).join())).toBe(true);
    }, 120_000);

    it('after an edit, redraws only the faces it reached, and draws them as a fresh fill would', async () => {
        const read = await readStepBodies(new Uint8Array(readFileSync('test-models/cases/files/public/nist/nist_ftc_11_asme1_rb.stp')));
        if (!read.ok) throw new Error(read.message);
        const mesh = meshOf(read.bodies[0].model);
        const t = kernelTessellation(mesh)!;
        t.frame(PLAIN);
        // A color: the one face's record, no other.
        const painted = [...mesh.faces.values()][0];
        painted.color = '#c04020';
        const colored = t.frame(PLAIN);
        if (journal) expect(colored.reemittedFaces).toEqual([painted.id]);
        // A moved corner on a curved face: the faces at it and across its
        // rims, drawn point for point as a fill built from nothing draws them.
        const he = [...mesh.halfEdges.values()].find((h) => h.face && h.face.surface.kind !== 'planar' && h.curve.type !== 'line')!;
        he.vertex.position.z += 1e-3;
        const moved = t.frame(PLAIN);
        if (journal) expect(moved.reemittedFaces.length).toBeLessThan(mesh.faces.size);
        forgetKeptDrawings();
        const fresh = kernelTessellation(mesh)!.frame(PLAIN);
        const byId = (fr: typeof fresh) => new Map(fr.faces.map((f) => [f.face.id, Array.from(f.positions).join()]));
        expect(byId(moved)).toEqual(byId(fresh));
    }, 120_000);
});

// Plan 2026-11-24 T5: on a mesh drawn from the tessellation core (an
// imported part), its ruled strips are drawn as the ruled-strip layout
// (rails × rows of cells, two triangles each) with the surface's own
// normal at each point, and keep their curvature ramp.
describe('ruled strips drawn from the core', () => {
    it('keep the strip layout, smooth normals and curvature layout', async () => {
        const read = await readStepBodies(new Uint8Array(readFileSync('test-models/cases/files/public/nist/nist_ctc_01_asme1_rd.stp')));
        if (!read.ok) throw new Error(read.message);
        let strips = 0;
        for (const { model } of read.bodies) {
            const mesh = meshOf(model);
            const fill = resolveHostPatchViewportFill(mesh).fill;
            const frame = kernelTessellation(mesh)!.frame({ ...PLAIN, curvature: true });
            for (const rec of frame.faces) {
                const face = mesh.faces.get(rec.face.id)!;
                if (face.innerLoops.length > 0 || !hasRails(face.surface) || isRuledChain(face.surface)) continue;
                const ruling = fill?.faces.get(face.id)?.ruling;
                expect(ruling).toBeDefined();
                if (ruling!.rows === 1 && ruling!.columns === 1) continue;
                strips++;
                expect(rec.triangleVertexCount).toBe(6 * ruling!.columns * ruling!.rows);
                expect(rec.rulingKFull).toBeDefined();
                expect((rec as { rulingQuadCount?: number }).rulingQuadCount).toBe(ruling!.columns);
                // One normal per point: unit, and the same wherever the
                // strip's cells share a point (smooth across the cells).
                const at = new Map<string, Vector3>();
                for (let i = 0; i < rec.positions.length; i += 3) {
                    const n = new Vector3(rec.normals[i], rec.normals[i + 1], rec.normals[i + 2]);
                    expect(n.length()).toBeCloseTo(1, 5);
                    const key = `${rec.positions[i]},${rec.positions[i + 1]},${rec.positions[i + 2]}`;
                    const seen = at.get(key);
                    if (seen) expect(seen.distanceTo(n)).toBeLessThan(1e-5);
                    else at.set(key, n);
                }
            }
        }
        expect(strips).toBeGreaterThan(40);
    }, 120_000);
});


// Plan 2026-11-24 T8 (slice 7): every mesh is drawn from the tessellation
// core, a flat one too. After an edit only the faces it reached are drawn
// again; every other face keeps its drawing, the same object.
describe('every mesh drawn from the core', () => {
    let was = false;
    beforeAll(() => { was = setKernelJournal(true); });
    afterAll(() => { setKernelJournal(was); });

    it('a box of flat faces: every face from the core, two triangles each', () => {
        const mesh = boxes(2);
        const fill = resolveHostPatchViewportFill(mesh).fill!;
        expect(fill.faces.size).toBe(12);
        const frame = kernelTessellation(mesh)!.frame(PLAIN);
        expect(frame.faces.reduce((n, f) => n + f.triangleVertexCount / 3, 0)).toBe(24);
    });

    it('a moved corner redraws the faces it reached, as a fresh fill draws them, and keeps the rest', () => {
        const mesh = boxes(20);
        const t = kernelTessellation(mesh)!;
        const first = t.frame(PLAIN);
        const v = [...mesh.vertices.values()][41];
        const { faces } = incident(mesh, v.id);
        v.position.z += 0.25;
        const moved = t.frame(PLAIN);
        const reached = neighbors(mesh, faces);
        for (const id of moved.reemittedFaces) expect(reached.has(id)).toBe(true);
        moved.faces.forEach((f, i) => { if (!reached.has(f.face.id)) expect(f).toBe(first.faces[i]); });
        forgetKeptDrawings();
        const fresh = kernelTessellation(boxesLike(mesh))!.frame(PLAIN);
        const byId = (fr: TessellationFrame) => new Map(fr.faces.map((f) => [f.face.id, Array.from(f.positions).join()]));
        expect(byId(moved)).toEqual(byId(fresh));
    });
});

/** A copy of `mesh` (same ids), drawn by a tessellation of its own. */
function boxesLike(mesh: HalfEdgeMesh): HalfEdgeMesh {
    const copy = new HalfEdgeMesh();
    copy.fromJSON(mesh.toJSON());
    return copy;
}
