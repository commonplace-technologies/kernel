/**
 * ADR-110 phase 4 — drawing makes a second use.
 *
 * A rectangle drawn standing on an edge of a box, with the Line tool's
 * commit (`resolveDrawVertex` + `sketchDrawSegment` in a `SnapshotCommand`)
 * and the W13 postcondition gate armed, closes as a face of its own JOINED
 * onto the box's edge: a second use of that edge (ADR-110 D1, D3), its
 * corners there the box's own vertices (a second fan at each, D4). In
 * three frames: axis-aligned; rotated, off the origin; building scale,
 * tilted, off the origin.
 *
 * - F + 1; the fin attached (rule 29: the ring is stored and well formed);
 *   the box still a closed shell (rule 10, with the sheet carried, D7);
 *   ADR-110 D5's complex count (rule 30).
 * - Moving a box corner on that edge moves the fin's base with it.
 * - Erasing the edge takes the box faces on it and the fin (Q2).
 * - Erasing the fin leaves the edge one-use, byte for byte the box before.
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { Vector3 } from '../math/linear';
import { HalfEdgeMesh } from './HalfEdgeMesh';
import { addOrientedCuboidShell } from './CuboidBuilder';
import { computeSignedVolume, isMeshClosed, validateMesh } from './MeshValidator';
import { collectRadialRing, collectVertexFans, edgeStoresRadialRing, radialEdgeOpsOrNull } from './RadialRingCore';
import { RADIAL_FRAMES, at, type RadialFrame } from './RadialFixtures.testutil';
import { MeshHistory } from '../commands/MeshHistory';
import { box, drawFin, drawLine, finCorners, newFaces, uprightHalf } from './DrawnFin.testutil';
import {
    _resetMeshPostconditionGate,
    setMeshPostconditionGate,
    setMeshPostconditionRefusalHandler,
    type MeshPostconditionRefusal,
} from '../commands/MeshPostconditionGate';
import { eraseEdges } from '../controller/EraseController';
import { MergeController } from '../controller/MergeController';
import { commitCircle } from '../controller/DrawCommit';
import { closeBottomFromNullFaceLoop } from './CuboidBuilder';
import { commitImprintImplOrNull, loadCommitImprint } from './CommitImprintCore';
import { computeFaceSurfaceArea } from './FaceArea';
import { resolveMoveBend } from './BendResolve';
import { healPassThrough } from './SheetOnSharedEdge';
import { calculateNewellVector } from './MeshNormals';

const EVERY_RULE = {
    checkRotationClosure: true,
    checkCoplanarFold: true,
    checkLoopMembership: true,
    checkFaceLiveness: true,
    checkRotationRing: true,
    checkRadialRing: true,
    checkComplexCounts: true,
} as const;

const ops = () => radialEdgeOpsOrNull()!;

describe('ADR-110 phase 4 — a rectangle drawn standing on a box edge is joined to it', () => {
    let refusals: MeshPostconditionRefusal[];
    beforeEach(() => {
        refusals = [];
        setMeshPostconditionGate(true);
        setMeshPostconditionRefusalHandler((r) => { refusals.push(r); });
    });
    afterEach(() => { _resetMeshPostconditionGate(); });

    for (const [name, f] of Object.entries(RADIAL_FRAMES)) {
        describe(name, () => {
            for (const sides of [[0, 1, 2, 3], [1, 2, 3]]) {
                it(`a fin on the whole upright (${sides.length} sides drawn): F + 1, the ring stored, the box closed, D5's counts`, () => {
                    const mesh = box(f);
                    const old = new Set(mesh.faces.keys());
                    const cm = new MeshHistory();
                    drawFin(mesh, cm, finCorners(f, 0, 2), sides);
                    expect(cm.lastRefusal()).toBeNull();
                    expect(refusals).toEqual([]);
                    expect(mesh.faces.size).toBe(7);
                    const [fin] = newFaces(mesh, old);
                    // Attached: the upright stores a ring of three, the fin in it.
                    const upright = uprightHalf(mesh, f, 0, 2);
                    expect(edgeStoresRadialRing(upright)).toBe(true);
                    const ring = collectRadialRing(upright, mesh.loopWalkBound(), 'test');
                    expect(ring.map((m) => m.face)).toContain(fin);
                    expect(ring).toHaveLength(3);
                    for (const v of [upright.vertex, upright.twin!.vertex]) {
                        expect(collectVertexFans(v, mesh.loopWalkBound(), 'test')).toHaveLength(2);
                    }
                    // No record is left: the fin is a use, not a sheet.
                    for (const h of mesh.halfEdges.values()) expect(h.attachedToEdgeId).toBeUndefined();
                    // Rules 1–30; the box a closed shell with the fin carried.
                    expect(validateMesh(mesh, '+1', { ...EVERY_RULE, expectClosed: true })).toEqual([]);
                    expect(isMeshClosed(mesh)).toBe(true);
                    expect(computeSignedVolume(mesh)).toBeCloseTo(8 * f.s ** 3, 6);
                    // ADR-110 D5: box with a fin on one edge.
                    const c = ops().radialCounts(mesh);
                    expect({ V: c.V, E: c.E, F: c.F, H: c.H, chi: c.chi, b0: c.b0, b1: c.b1, b2: c.b2 })
                        .toEqual({ V: 10, E: 15, F: 7, H: 0, chi: 2, b0: 1, b1: 0, b2: 1 });
                    expect({ coverV: c.coverV, coverE: c.coverE, extraFans: c.extraFans, extraUses: c.extraUses })
                        .toEqual({ coverV: 12, coverE: 16, extraFans: 2, extraUses: 1 });
                    // One undo step per segment; save / load round-trips the ring.
                    const text = JSON.stringify(mesh.toJSON());
                    const loaded = new HalfEdgeMesh();
                    loaded.fromJSON(JSON.parse(text));
                    expect(JSON.stringify(loaded.toJSON())).toBe(text);
                    cm.undo();
                    expect(mesh.faces.size).toBe(6);
                    expect(meshHasRing(mesh)).toBe(false);
                    cm.redo();
                    expect(JSON.stringify(mesh.toJSON())).toBe(text);
                });
            }

            it('a fin on part of the upright splits it there: F + 1, the upper piece carries the ring', () => {
                const mesh = box(f);
                const cm = new MeshHistory();
                drawFin(mesh, cm, finCorners(f, 0.5, 2), [0, 1, 2, 3]);
                expect(cm.lastRefusal()).toBeNull();
                expect(refusals).toEqual([]);
                expect(mesh.faces.size).toBe(7);
                expect(edgeStoresRadialRing(uprightHalf(mesh, f, 0.5, 2))).toBe(true);
                expect(edgeStoresRadialRing(uprightHalf(mesh, f, 0, 0.5))).toBe(false);
                expect(validateMesh(mesh, '+1', { ...EVERY_RULE, expectClosed: true })).toEqual([]);
                const c = ops().radialCounts(mesh);
                expect({ V: c.V, E: c.E, F: c.F, chi: c.chi, b0: c.b0, b2: c.b2 })
                    .toEqual({ V: 11, E: 16, F: 7, chi: 2, b0: 1, b2: 1 });
            });

            it('the point a fin stands on, in the middle of the upright, is not healed as a pass-through', () => {
                const mesh = box(f);
                drawFin(mesh, new MeshHistory(), finCorners(f, 0.5, 2), [0, 1, 2, 3]);
                const foot = mesh.findVertexAt(at(f, 2, 2, 0.5), 1e-9 * f.s)!;
                // Whichever fan anchors the vertex (the box's, two straight
                // halves of the upright, reads as a pass-through on its own):
                // `killVertex` will not rejoin the upright through a vertex
                // where another use's fan does not pass straight through.
                const anchors = [...mesh.halfEdges.values()].filter((h) => h.twin!.vertex === foot);
                expect(anchors.length).toBe(4);
                for (const a of anchors) {
                    foot.halfEdge = a;
                    const before = JSON.stringify(mesh.toJSON());
                    expect(healPassThrough(mesh, foot)).toBe(false);
                    expect(JSON.stringify(mesh.toJSON())).toBe(before);
                }
            });

            it('moving a box corner on the edge moves the fin\'s base with it', () => {
                const mesh = box(f);
                const cm = new MeshHistory();
                drawFin(mesh, cm, finCorners(f, 0, 2), [0, 1, 2, 3]);
                const old = new Set<string>();
                const fin = [...mesh.faces.values()].find((x) => collectRadialRing(uprightHalf(mesh, f, 0, 2), 64, 't').length === 3 && !old.has(x.id) && mesh.getFaceVertices(x).some((v) => v.position.distanceTo(finCorners(f, 0, 2)[2]) < 1e-9 * f.s))!;
                const top = mesh.findVertexAt(at(f, 2, 2, 2), 1e-9 * f.s)!;
                const lift = f.n.clone().multiplyScalar(0.5 * f.s);
                top.position.add(lift);
                expect(mesh.getFaceVertices(fin)).toContain(top);
                expect(mesh.getFaceVertices(fin).some((v) => v.position.distanceTo(at(f, 2, 2, 2.5)) < 1e-9 * f.s)).toBe(true);
            });

            it('the Move planner (ADR-100) sees the fin\'s fan at the corner: twisted with the box faces, ruled where they have five corners', () => {
                // A fin on the whole upright: every face that bends is a
                // quad, so the default Move twists them, the fin included.
                const mesh = box(f);
                const cm = new MeshHistory();
                drawFin(mesh, cm, finCorners(f, 0, 2), [0, 1, 2, 3]);
                const top = mesh.findVertexAt(at(f, 2, 2, 2), 1e-9 * f.s)!;
                const fin = [...mesh.faces.values()].find((x) => mesh.getFaceVertices(x).some((v) => v.position.distanceTo(finCorners(f, 0, 2)[2]) < 1e-9 * f.s))!;
                const d = f.u.clone().add(f.v).add(f.n).multiplyScalar(0.3 * f.s);
                const twist = resolveMoveBend(mesh, [top.id], d, { letItBend: true });
                expect(twist.kind).toBe('translate');
                if (twist.kind === 'translate') expect(twist.twistedFaceIds).toContain(fin.id);
                // On part of the upright the box faces there have five
                // corners: they twist as ruled surfaces (ADR-100 amendment
                // A5), the fin with them. Keep flat re-solves the
                // neighborhood, with four planes at the corner; ADR-100
                // Phase 1 refuses it, typed (its live limitation).
                const part = box(f);
                drawFin(part, new MeshHistory(), finCorners(f, 0.5, 2), [0, 1, 2, 3]);
                const top2 = part.findVertexAt(at(f, 2, 2, 2), 1e-9 * f.s)!;
                const r = resolveMoveBend(part, [top2.id], d, { letItBend: true });
                expect(r.kind).toBe('translate');
                if (r.kind === 'translate') expect(r.chains?.length).toBeGreaterThan(0);
                const flat = resolveMoveBend(part, [top2.id], d, { letItBend: false });
                expect(flat.kind).toBe('refused');
                if (flat.kind === 'refused') expect(['needs-new-edge', 'edge-collapses']).toContain(flat.rejection.reason);
            });

            it('erasing the edge takes the box faces on it and the fin (Q2)', () => {
                const mesh = box(f);
                const cm = new MeshHistory();
                drawFin(mesh, cm, finCorners(f, 0, 2), [0, 1, 2, 3]);
                expect(mesh.faces.size).toBe(7);
                const upright = uprightHalf(mesh, f, 0, 2);
                eraseEdges(mesh, new Set([upright.id]));
                expect(mesh.faces.size).toBe(4);
                expect(meshHasRing(mesh)).toBe(false);
                expect(validateMesh(mesh, undefined, EVERY_RULE)).toEqual([]);
            });

            it('erasing the fin leaves the edge one use: the box before, byte for byte but for the anchor a drawn line moves', () => {
                const mesh = box(f);
                const before = mesh.toJSON();
                const old = new Set(mesh.faces.keys());
                const cm = new MeshHistory();
                drawFin(mesh, cm, finCorners(f, 0, 2), [0, 1, 2, 3]);
                const [fin] = newFaces(mesh, old);
                const own = mesh.getFaceHalfEdges(fin).filter((h) => !edgeStoresRadialRing(h)).map((h) => h.id);
                eraseEdges(mesh, new Set(own));
                expect(meshHasRing(mesh)).toBe(false);
                expect(validateMesh(mesh, '+1', { ...EVERY_RULE, expectClosed: true })).toEqual([]);
                expect(withoutAnchors(mesh.toJSON())).toBe(withoutAnchors(before));
                // Control: a plain line drawn from the same corner and erased
                // moves that anchor too (the Rectangle tool, which draws the
                // fin from copies, gives the box back byte for byte:
                // a host test).
                const plain = box(f);
                const plainBefore = plain.toJSON();
                const pcm = new MeshHistory();
                drawLine(plain, pcm, at(f, 2, 2, 2), finCorners(f, 0, 2)[2]);
                const wire = [...plain.halfEdges.values()].find((h) => !h.face && !h.twin!.face)!;
                eraseEdges(plain, new Set([wire.id]));
                expect(withoutAnchors(plain.toJSON())).toBe(withoutAnchors(plainBefore));
            });

            it('a wall on the line between two coplanar floor faces: the line stays, the floor faces are not healed (Q3)', () => {
                // Two 2 × 2 floor faces side by side, sharing the line x = 2.
                const mesh = new HalfEdgeMesh();
                const cm = new MeshHistory();
                const floor = [[0, 0], [2, 0], [4, 0], [4, 2], [2, 2], [0, 2]].map(([x, y]) => at(f, x, y, 0));
                for (let i = 0; i < 6; i++) drawLine(mesh, cm, floor[i], floor[(i + 1) % 6]);
                drawLine(mesh, cm, at(f, 2, 0, 0), at(f, 2, 2, 0));
                expect(mesh.faces.size).toBe(2);
                const floors = new Set(mesh.faces.keys());
                // The wall: up from the line's ends and across the top.
                drawLine(mesh, cm, at(f, 2, 0, 0), at(f, 2, 0, 1.5));
                drawLine(mesh, cm, at(f, 2, 0, 1.5), at(f, 2, 2, 1.5));
                drawLine(mesh, cm, at(f, 2, 2, 1.5), at(f, 2, 2, 0));
                expect(mesh.faces.size).toBe(3);
                const line = mesh.findHalfEdge(mesh.findVertexAt(at(f, 2, 0, 0), 1e-9 * f.s)!, mesh.findVertexAt(at(f, 2, 2, 0), 1e-9 * f.s)!)!;
                const ring = collectRadialRing(line, mesh.loopWalkBound(), 'test');
                expect(ring).toHaveLength(3);
                expect(validateMesh(mesh, undefined, EVERY_RULE)).toEqual([]);
                const c = ops().radialCounts(mesh);
                expect({ V: c.V, E: c.E, F: c.F, chi: c.chi, b0: c.b0, b1: c.b1, b2: c.b2 })
                    .toEqual({ V: 8, E: 10, F: 3, chi: 1, b0: 1, b1: 0, b2: 0 });
                // The heal leaves the line: the floor faces stay two.
                new MergeController(mesh).mergeCoplanarFaces();
                for (const id of floors) expect(mesh.faces.has(id)).toBe(true);
                expect(mesh.faces.size).toBe(3);
                expect(edgeStoresRadialRing(line)).toBe(true);
            });

            it('a flange on a cylinder\'s rim: the Circle tool\'s circle round the cap, imprinted, is joined to the rim', async () => {
                await loadCommitImprint();
                const mesh = new HalfEdgeMesh();
                const { face: disk } = mesh.makeCircleEdge(at(f, 0, 0, 0), f.s, f.n, f.u);
                const bottom = disk.outerLoop!.twin!;
                mesh.extrudeFace(disk, 2 * f.s);
                closeBottomFromNullFaceLoop(mesh, bottom);
                const cap = [...mesh.faces.values()].find((x) => x.surface.kind === 'planar'
                    && mesh.getFaceVertices(x).every((v) => v.position.distanceTo(at(f, 1, 0, 2)) < 1e-9 * f.s))!;
                const capVolume = computeSignedVolume(mesh);
                const before = mesh.toJSON();
                // The Circle tool's commit: on the cap, radius 2, then the
                // imprint on commit (ADR-108 D8) in the same step.
                commitCircle(mesh, cap, at(f, 0, 0, 2), 2 * f.s, f.n.clone());
                const impl = commitImprintImplOrNull()!;
                const report = impl.imprintCommitted(mesh, impl.subjectSince(mesh, before));
                expect(report.joinedFaces).toBe(1);
                expect(report.notes).toEqual([]);
                expect(mesh.faces.size).toBe(4);
                const rim = [...mesh.halfEdges.values()].find((h) => h.face === cap)!;
                const ring = collectRadialRing(rim, mesh.loopWalkBound(), 'test');
                expect(ring).toHaveLength(3);
                const flange = ring.map((m) => m.face!).find((x) => x !== cap && x.surface.kind === 'planar')!;
                expect(flange.innerLoops).toHaveLength(1);
                expect(validateMesh(mesh, '+1', { ...EVERY_RULE, expectClosed: true })).toEqual([]);
                expect(computeSignedVolume(mesh)).toBeCloseTo(capVolume, 6);
                // The flange's area: the annulus π(2² − 1²), to the chords of its curves.
                expect(computeFaceSurfaceArea(mesh, flange)).toBeCloseTo(3 * Math.PI * f.s ** 2, 1);
                const c = ops().radialCounts(mesh);
                expect({ V: c.V, E: c.E, F: c.F, H: c.H, b0: c.b0, b1: c.b1, b2: c.b2, extraUses: c.extraUses })
                    .toEqual({ V: 5, E: 6, F: 4, H: 1, b0: 1, b1: 0, b2: 1, extraUses: 1 });
            });

            it('Skin (loftBetweenEdges) from an edge of the box takes a new use of it (decision 2026-10-15)', () => {
                const mesh = box(f);
                const upright = uprightHalf(mesh, f, 0, 2);
                const a = mesh.addVertex(at(f, 3, 3, 0));
                const b = mesh.addVertex(at(f, 3, 3, 2));
                const wire = mesh.makeFaceEdge(a, b);
                const face = mesh.loftBetweenEdges(upright, wire.twin!.vertex === a ? wire.twin! : wire);
                expect(face).not.toBeNull();
                expect(mesh.faces.size).toBe(7);
                const ring = collectRadialRing(upright, mesh.loopWalkBound(), 'test');
                expect(ring).toHaveLength(3);
                expect(ring.map((m) => m.face)).toContain(face);
                expect(validateMesh(mesh, '+1', { ...EVERY_RULE, expectClosed: true })).toEqual([]);
                expect(computeSignedVolume(mesh)).toBeCloseTo(8 * f.s ** 3, 6);
            });

            it('Skin between edges of two boxes (neither with a free side) takes a use of each: a wall joining them', () => {
                const mesh = box(f);
                addOrientedCuboidShell(mesh, [at(f, 4, 0, 0), at(f, 6, 0, 0), at(f, 6, 2, 0), at(f, 4, 2, 0)], 2 * f.s);
                const tol = 1e-9 * f.s;
                const a = uprightHalf(mesh, f, 0, 2);
                const b = mesh.findHalfEdge(mesh.findVertexAt(at(f, 4, 2, 2), tol)!, mesh.findVertexAt(at(f, 4, 2, 0), tol)!)!;
                const face = mesh.loftBetweenEdges(a, b);
                expect(face).not.toBeNull();
                expect(mesh.faces.size).toBe(13);
                for (const h of [a, b]) expect(collectRadialRing(h, mesh.loopWalkBound(), 'test')).toHaveLength(3);
                expect(validateMesh(mesh, '+1', { ...EVERY_RULE, expectClosed: true })).toEqual([]);
                const c = ops().radialCounts(mesh);
                expect({ V: c.V, E: c.E, F: c.F, b0: c.b0, b1: c.b1, b2: c.b2 }).toEqual({ V: 16, E: 26, F: 13, b0: 1, b1: 0, b2: 2 });
                expect(computeSignedVolume(mesh)).toBeCloseTo(16 * f.s ** 3, 6);
            });
        });
    }
});

/** A saved mesh with every vertex's anchor (`halfEdge`) left out. */
/**
 * The mesh's records without the vertex anchors, nor the carriers: a drawn
 * face's carrier outlives it as a ghost, so names made while it stood
 * still resolve (`CarrierTable.ts`).
 */
function withoutAnchors(json: ReturnType<HalfEdgeMesh['toJSON']>): string {
    const { carriers: _c, carrierOfFace: _f, carrierOfHalfEdge: _h, ...rest } = json as typeof json & Record<string, unknown>;
    void _c; void _f; void _h;
    return JSON.stringify({ ...rest, vertices: json.vertices.map((v: { halfEdge?: unknown }) => ({ ...v, halfEdge: undefined })) });
}

function meshHasRing(mesh: HalfEdgeMesh): boolean {
    for (const h of mesh.halfEdges.values()) if (h.radialNext) return true;
    return false;
}


/** Frames that keep the box on the ground (z = 0): the ADR-080 sketch plane. */
function aboutZ(o: Vector3, deg: number, s: number): RadialFrame {
    const a = (deg * Math.PI) / 180;
    return { o, u: new Vector3(Math.cos(a), Math.sin(a), 0), v: new Vector3(-Math.sin(a), Math.cos(a), 0), n: new Vector3(0, 0, 1), s };
}
const GROUND_FRAMES: Record<string, RadialFrame> = {
    'axis-aligned': RADIAL_FRAMES['axis-aligned'],
    'turned 35° about Z, off the origin': aboutZ(new Vector3(-6, 3.5, 0), 35, 1),
    'building scale, turned 110° about Z, off the origin': aboutZ(new Vector3(1375, -622.5, 0), 110, 30),
};

describe('ADR-110 phase 4 — flanges and lines from the joined edge', () => {
    for (const [name, f] of Object.entries(GROUND_FRAMES)) {
        it(`${name}: a flange on the ground beside the box is joined to the bottom edge, faces up, and a line across it divides it`, () => {
            const mesh = box(f);
            const old = new Set(mesh.faces.keys());
            const cm = new MeshHistory();
            const r = [at(f, 2, 0.5, 0), at(f, 2, 1.5, 0), at(f, 3, 1.5, 0), at(f, 3, 0.5, 0)];
            drawFin(mesh, cm, r, [0, 1, 2, 3]);
            const [flange] = newFaces(mesh, old);
            expect(mesh.faces.size).toBe(7);
            const n = calculateNewellVector(mesh, mesh.getFaceVertices(flange)).normalize();
            expect(n.z).toBeGreaterThan(1 - 1e-9);
            const foot = mesh.findHalfEdge(mesh.findVertexAt(r[0], 1e-9 * f.s)!, mesh.findVertexAt(r[1], 1e-9 * f.s)!)!;
            expect(collectRadialRing(foot, mesh.loopWalkBound(), 'test')).toHaveLength(3);
            expect(validateMesh(mesh, '+1', { ...EVERY_RULE, expectClosed: true })).toEqual([]);
            // The coplanar merge does not take the flange into the bottom.
            new MergeController(mesh).mergeCoplanarFaces();
            expect(mesh.faces.size).toBe(7);
            drawLine(mesh, cm, r[0].clone().lerp(r[3], 0.5), r[1].clone().lerp(r[2], 0.5));
            expect(mesh.faces.size).toBe(8);
            expect(validateMesh(mesh, '+1', { ...EVERY_RULE, expectClosed: true })).toEqual([]);
            expect(computeSignedVolume(mesh)).toBeCloseTo(8 * f.s ** 3, 6);
        });
    }

    for (const [name, f] of Object.entries(RADIAL_FRAMES)) {
        it(`${name}: from a point on the joined edge, a line goes across the box's face or across the fin`, () => {
            const onEdge = at(f, 2, 2, 1.25);
            for (const [to, which] of [[at(f, 2, 0, 1.25), 'box'], [null, 'fin']] as const) {
                const mesh = box(f);
                const old = new Set(mesh.faces.keys());
                const cm = new MeshHistory();
                const c = finCorners(f, 0.5, 2);
                drawFin(mesh, cm, c, [0, 1, 2, 3]);
                const [fin] = newFaces(mesh, old);
                const end = to ?? c[2].clone().lerp(c[3], 0.5);
                drawLine(mesh, cm, onEdge, end);
                expect(mesh.faces.size).toBe(8);
                // The point clicked is on every use of the edge: split once.
                const v = mesh.findVertexAt(onEdge, 1e-9 * f.s)!;
                expect(collectVertexFans(v, mesh.loopWalkBound(), 'test')).toHaveLength(2);
                if (which === 'fin') expect(mesh.faces.has(fin.id)).toBe(true);
                expect(validateMesh(mesh, '+1', { ...EVERY_RULE, expectClosed: true })).toEqual([]);
            }
        });
    }
});
