/**
 * ADR-034 — two `makeFaceEdge` inputs the sanitizer now refuses (found
 * 2026-10-04 with the Rectangle-on-a-solid-edge defect).
 *
 * 1. `face-split-chord` (`manifold-edge`): a chord whose ends share a
 *    flat face only through a wire threaded into it from a closed corner,
 *    with the wire's tip off the face. Splitting along it used to bend the
 *    face (a `planar` face a wire's length off flat) or fold it over itself.
 * 2. The closed-fan bridge (`manifold-vertex-fan`): a wire between two
 *    vertices whose fans have no gap and share no face. Linked into a
 *    face's loop at both ends, it used to join two faces' loops through
 *    space (13 validator errors for a line between edge midpoints of two
 *    boxes). Since the ADR-108 §8 follow-through after ADR-109
 *    (2026-10-26) such a line that leaves each end on no face is a
 *    detached wire, at an edge's middle as at a corner; one lying on a
 *    face at an end is still refused.
 *
 * Both are checked before anything changes, so a refusal leaves the mesh
 * as it was. Pinned in an axis-aligned and a rotated, off-origin frame at
 * building scale, each with its control.
 */
import { beforeAll, describe, expect, it } from 'vitest';
import { Vector3 } from '../math/linear';
import { HalfEdgeMesh, type HalfEdge, type Vertex } from './HalfEdgeMesh';
import { addCuboidShell, addOrientedCuboidShell } from './CuboidBuilder';
import { loadKernel } from '../kernelLoad';
import { loadRailSweep } from '../scene/railSweepLoader';
import { subRegionOffset } from './SubRegionExtrude';
import { computeFaceSurfaceArea } from './FaceArea';
import { validateMesh } from './MeshValidator';
import { NonManifoldRejection, checkManifoldInput } from './NonManifoldSanitizer';
import { collectVertexRing, isDetachedWire } from './VertexRing';
import { kernelLine } from './KernelLine.testutil';

interface Frame { name: string; o: Vector3; u: Vector3; v: Vector3; n: Vector3; s: number }
function frame(name: string, o: Vector3, uDir: Vector3, w: Vector3, s: number): Frame {
    const u = uDir.clone().normalize();
    const n = u.clone().cross(w).normalize();
    const v = n.clone().cross(u).normalize();
    return { name, o, u, v, n, s };
}
const FRAMES: Frame[] = [
    { name: 'axis-aligned', o: new Vector3(), u: new Vector3(1, 0, 0), v: new Vector3(0, 1, 0), n: new Vector3(0, 0, 1), s: 1 },
    frame('rotated, off-origin, building scale', new Vector3(1375, -622.5, 417.5), new Vector3(0.3, -0.8, 0.2), new Vector3(0.5, 0.3, 0.8), 30),
];
const at = (f: Frame, x: number, y: number, z: number): Vector3 =>
    f.o.clone().addScaledVector(f.u, x * f.s).addScaledVector(f.v, y * f.s).addScaledVector(f.n, z * f.s);

/** A [x0, x0+2] × [0, 2] × [0, 2] box in the frame. */
function addBox(mesh: HalfEdgeMesh, f: Frame, x0: number): void {
    addOrientedCuboidShell(mesh, [at(f, x0, 0, 0), at(f, x0 + 2, 0, 0), at(f, x0 + 2, 2, 0), at(f, x0, 2, 0)], 2 * f.s);
}

const vertexAt = (mesh: HalfEdgeMesh, p: Vector3, f: Frame): Vertex | null => mesh.findVertexAt(p, 1e-9 * f.s);

/** A vertex on an existing edge (split), or a new free vertex. */
function onEdgeOrFree(mesh: HalfEdgeMesh, p: Vector3, f: Frame): Vertex {
    const existing = vertexAt(mesh, p, f);
    if (existing) return existing;
    const edge = mesh.findEdgeAtPoint(p, 1e-9 * f.s);
    return edge ? mesh.splitEdge(edge, p.clone()) : mesh.addVertex(p.clone());
}

const ALL_RULES = {
    checkRotationClosure: true,
    checkCoplanarFold: true,
    checkLoopMembership: true,
    checkFaceLiveness: true,
    checkRotationRing: true,
} as const;

/** Every face's loops as id sequences, from its own roots. */
function faceLoops(m: HalfEdgeMesh): string {
    const out: string[] = [];
    for (const [id, face] of m.faces) {
        const loops = [face.outerLoop, ...face.innerLoops].map((root) => {
            const ids: string[] = [];
            let h: HalfEdge | null = root;
            do {
                ids.push(`${h!.id}>${h!.next?.id}<${h!.prev?.id}:${h!.face?.id}`);
                h = h!.next;
            } while (h && h !== root && ids.length < 1000);
            return ids.join(',');
        });
        out.push(`${id}[${loops.join('|')}]`);
    }
    return out.join('\n');
}

function expectRefused(mesh: HalfEdgeMesh, run: () => void, tag: string): void {
    const before = JSON.stringify(mesh.toJSON());
    let caught: unknown = null;
    try { run(); } catch (e) { caught = e; }
    expect(caught).toBeInstanceOf(NonManifoldRejection);
    expect((caught as NonManifoldRejection).result.tag).toBe(tag);
    expect(JSON.stringify(mesh.toJSON())).toBe(before);
}

describe('NonManifoldSanitizer — off-face chords and closed-fan bridges', () => {
    for (const f of FRAMES) {
        describe(f.name, () => {
            it('a chord from a wire tip off the face back to the face adds a wire and splits no face (ADR-109 phase 4)', () => {
                const mesh = new HalfEdgeMesh();
                addBox(mesh, f, 0);
                const foot = onEdgeOrFree(mesh, at(f, 2, 2, 0.5), f); // on the upright edge
                const top = vertexAt(mesh, at(f, 2, 2, 2), f)!;
                // A fin leaning 20° out of the x = 2 face, as wires from the corner.
                const d = [1.2 * Math.sin(Math.PI / 9), -1.2 * Math.cos(Math.PI / 9)];
                const p3 = mesh.addVertex(at(f, 2 + d[0], 2 + d[1], 2));
                const p4 = mesh.addVertex(at(f, 2 + d[0], 2 + d[1], 0.5));
                mesh.makeFaceEdge(top, p3);
                mesh.makeFaceEdge(p3, p4);
                expect(validateMesh(mesh, '+1')).toEqual([]);
                // ADR-109 phase 4: the wires off the face's plane at the closed
                // corner lie in no face (detached), so no face is shared.
                expect(mesh.findCommonFace(p4, foot)).toBeNull();
                // So the closing segment is a wire too: no face is split
                // along a chord off its plane (what face-split-chord refused
                // while the wires were threaded into a face).
                const faces = JSON.stringify([...mesh.faces.keys()].sort());
                mesh.makeFaceEdge(p4, foot);
                expect(JSON.stringify([...mesh.faces.keys()].sort())).toBe(faces);
                expect(validateMesh(mesh, '+1', { checkPlanarFlatness: true, checkLoopMembership: true })).toEqual([]);
            });

            it('control: a chord across the face from its boundary still splits it', () => {
                const mesh = new HalfEdgeMesh();
                addBox(mesh, f, 0);
                const a = onEdgeOrFree(mesh, at(f, 2, 2, 0.5), f);
                const b = onEdgeOrFree(mesh, at(f, 2, 0, 1.5), f);
                mesh.makeFaceEdge(a, b);
                expect(mesh.faces.size).toBe(7);
                expect(validateMesh(mesh, '+1', { expectClosed: true, checkPlanarFlatness: true })).toEqual([]);
            });

            it('a line between edge midpoints of two separate boxes is a detached wire (closed fans, no shared face)', () => {
                // In the boxes' top plane (outside each top's corner), and
                // out of every face plane at both ends.
                for (const [pa, pb] of [[at(f, 2, 1, 2), at(f, 4, 1, 2)], [at(f, 2, 1, 2), at(f, 4, 0, 1)]]) {
                    const mesh = new HalfEdgeMesh();
                    addBox(mesh, f, 0);
                    addBox(mesh, f, 4);
                    const a = onEdgeOrFree(mesh, pa, f);
                    const b = onEdgeOrFree(mesh, pb, f);
                    const faces = faceLoops(mesh);
                    const h = mesh.makeFaceEdge(a, b);
                    expect(isDetachedWire(h)).toBe(true);
                    expect(collectVertexRing(a, mesh.loopWalkBound(), 'test')).toContain(h);
                    expect(collectVertexRing(b, mesh.loopWalkBound(), 'test')).toContain(h.twin);
                    expect(faceLoops(mesh)).toBe(faces);
                    expect(validateMesh(mesh, '+1', ALL_RULES)).toEqual([]);
                    const back = new HalfEdgeMesh();
                    back.fromJSON(JSON.parse(JSON.stringify(mesh.toJSON())));
                    expect([...back.halfEdges.values()].filter(isDetachedWire).length).toBe(2);
                    expect(validateMesh(back, '+1', ALL_RULES)).toEqual([]);
                    mesh.deleteEntities(new Set([h.id, h.twin!.id]));
                    expect(faceLoops(mesh)).toBe(faces);
                    expect(validateMesh(mesh, '+1', ALL_RULES)).toEqual([]);
                }
            });

            it('a line between corners of two boxes along their tops is a detached wire', () => {
                // Three faces at each end, in two of their planes but outside
                // both faces' corners (was refused while the corner test read
                // the planes only).
                const mesh = new HalfEdgeMesh();
                addBox(mesh, f, 0);
                addBox(mesh, f, 4);
                const faces = faceLoops(mesh);
                const h = mesh.makeFaceEdge(vertexAt(mesh, at(f, 2, 0, 2), f)!, vertexAt(mesh, at(f, 4, 0, 2), f)!);
                expect(isDetachedWire(h)).toBe(true);
                expect(faceLoops(mesh)).toBe(faces);
                expect(validateMesh(mesh, '+1', ALL_RULES)).toEqual([]);
            });

            it('a line from an edge midpoint across its own box\'s top to another box is still refused', () => {
                // It leaves the first end over the top face (in the face's
                // corner there), where a detached wire would lie over the
                // face without dividing it.
                const mesh = new HalfEdgeMesh();
                addBox(mesh, f, 0);
                addBox(mesh, f, 4);
                const a = onEdgeOrFree(mesh, at(f, 0, 1, 2), f);
                const b = onEdgeOrFree(mesh, at(f, 4, 1, 2), f);
                expectRefused(mesh, () => mesh.makeFaceEdge(a, b), 'manifold-vertex-fan');
            });

            it('control: a line from a box edge to a free point (a post) is drawn', () => {
                const mesh = new HalfEdgeMesh();
                addBox(mesh, f, 0);
                const a = onEdgeOrFree(mesh, at(f, 2, 1, 2), f);
                const b = mesh.addVertex(at(f, 3, 1, 3));
                mesh.makeFaceEdge(a, b);
                expect(mesh.faces.size).toBe(6);
                expect(validateMesh(mesh, '+1')).toEqual([]);
            });
        });
    }
});

describe('a line along a side a slit ends on, where the face has no corner', () => {
    // ADR-080 R3 3D corpus, seed 63971407, legacy path: a box with a
    // punched hole, a line from the hole's corner across the top, a slit
    // whose tip lies on the hole's rim, then a line along the rim. Its
    // last piece runs from the slit's tip along the rim, off the top face
    // the two ends share only through the slit. The wire path would thread
    // it into the top's loop (rule 3); the rim gets a corner at the tip.
    beforeAll(async () => { await loadKernel(); await loadRailSweep(); }, 30_000);

    it('gives the side a corner at the slit\'s tip, and the line lies on it', () => {
        for (let turn = 0; turn < 4; turn++) lineAlongTheRim(turn);
    });

    /**
     * The scenario with the top face's outer loop started `turn` corners
     * on: the slit's tip lies on the hole's rim, and whether the point-in-
     * face test called it inside or outside turned on where the loop
     * started (a composer that returned the top from another corner let
     * the line through, onto the rim, as two wires: G 2.5).
     */
    function lineAlongTheRim(turn: number): void {
        const mesh = new HalfEdgeMesh();
        addCuboidShell(mesh, { min: new Vector3(0, 1, 0), max: new Vector3(4, 6, 1) });
        const weld = (p: number[]) => mesh.findVertexAt(new Vector3(p[0], p[1], p[2]), 1e-6) ?? mesh.addVertex(new Vector3(p[0], p[1], p[2]));
        const draw = (a: number[], b: number[]) => { const v1 = weld(a), v2 = weld(b); if (v1 !== v2) kernelLine(mesh, v1, v2); };
        const r = [[2, 3, 1], [3, 3, 1], [3, 5, 1], [2, 5, 1]];
        for (let k = 0; k < 4; k++) draw(r[k], r[(k + 1) % 4]);
        const host = [...mesh.faces.values()].find((x) => x.innerLoops.length === 1)!;
        let inner = host.innerLoops[0];
        for (let k = 0; k < 8 && inner.face !== host; k++) inner = inner.next!;
        expect(subRegionOffset(mesh, host, inner, -1.5).path).toBe('through-cut');
        const top = [...mesh.faces.values()].find((f) => f.innerLoops.length === 1 && mesh.getFaceVertices(f).every((v) => v.position.z === 1))!;
        for (let k = 0; k < turn; k++) top.outerLoop = top.outerLoop!.next;
        draw([2, 3, 1], [0, 6, 1]);
        draw([1, 3, 1], [2, 4, 1]);
        expect(validateMesh(mesh)).toEqual([]);
        const v1 = weld([2, 3, 1]);
        const v2 = weld([2, 5, 1]);
        const faces = mesh.faces.size;
        kernelLine(mesh, v1, v2);
        // The rim's side has a corner at the slit's tip, and the line is its two edges.
        const tip = mesh.findVertexAt(new Vector3(2, 4, 1), 1e-6)!;
        for (const end of [v1, v2]) {
            const h = mesh.findHalfEdge(tip, end)!;
            expect(h.face && h.twin!.face).toBeTruthy();
        }
        expect([...mesh.vertices.values()].filter((v) => v.position.distanceTo(tip.position) < 1e-6)).toEqual([tip]);
        // The slit, the line it crosses at (1.6, 3.6) and the rim close a triangle of the top.
        expect(mesh.faces.size).toBe(faces + 1);
        expect([...mesh.faces.values()].filter((f) => Math.abs(computeFaceSurfaceArea(mesh, f) - 0.2) < 1e-9)).toHaveLength(1);
        expect(validateMesh(mesh, '+1', ALL_RULES)).toEqual([]);
    }
});

describe('generic-shell-attach after ADR-110 D8 (property 5 retired, property 4 kept)', () => {
    it('a shared edge and its ends are allowed; a vertex shared with no edge is refused', () => {
        const mesh = new HalfEdgeMesh();
        addOrientedCuboidShell(mesh, [new Vector3(0, 0, 0), new Vector3(2, 0, 0), new Vector3(2, 2, 0), new Vector3(0, 2, 0)], 2);
        const e = [...mesh.halfEdges.values()][0];
        const ends = [e.vertex, e.twin!.vertex];
        expect(checkManifoldInput(mesh, { kind: 'generic-shell-attach', sharedVertices: ends, sharedEdges: [e] }).ok).toBe(true);
        const other = [...mesh.vertices.values()].find((v) => !ends.includes(v))!;
        const r = checkManifoldInput(mesh, { kind: 'generic-shell-attach', sharedVertices: [...ends, other], sharedEdges: [e] });
        expect(r).toMatchObject({ ok: false, tag: 'manifold-vertex-fan' });
        expect(checkManifoldInput(mesh, { kind: 'generic-shell-attach', sharedVertices: [other], sharedEdges: [] })).toMatchObject({ ok: false, tag: 'manifold-vertex-fan' });
    });
});
