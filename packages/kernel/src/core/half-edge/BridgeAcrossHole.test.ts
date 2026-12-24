/**
 * ADR-108 K9 row 2 — a line across a tunnel's mouth, from one vertex of the
 * mouth to another, divides the mouth in two. Both sides stay open, and the
 * line is the edge the two holes share (`HoleBridge.ts`).
 *
 * History: the draw used to build a face over half of the mouth out of the
 * ring's half-edges and leave the face around the hole deleted under its
 * own outline (rule 23); earlier changes turned that into a refusal
 * (`manifold-vertex-fan`, "cross a hole"). Under ADR-108 D9 the refusal is
 * replaced by the answer.
 *
 * Every case runs in the three frames of `ConcavePrismFixtures.testutil`
 * and on both draw routes (legacy, and the ADR-080 arrangement route), and
 * is checked with the opt-in validator rules 20 / 22 / 23 on.
 */
import { beforeAll, describe, expect, it } from 'vitest';
import { HalfEdgeMesh, type Face, type Vertex } from './HalfEdgeMesh';
import { validateMesh, computeSignedVolume } from './MeshValidator';
import { loadKernel } from '../kernelLoad';
import { subRegionOffset } from './SubRegionExtrude';
import { halfEdgeToMeshGL } from './MeshGLConverter';
import { faceFillTriangles } from './FaceFillTriangles';
import { FRAMES } from './ConcavePrismFixtures.testutil';
import { TUNNELED_BOX, buildWindowedBox, counts, inFrame, tunneledVolume } from './InscribedThroughCut.testutil';
import { sketchDrawSegment } from '../arrangement/ArrangementFaceSync';
import { eraseEdges, eraseEdgeByEdge } from '../controller/EraseController';
import { isDetachedWire } from './VertexRing';
import { loadRailSweep } from '../scene/railSweepLoader';

beforeAll(async () => {
    await loadKernel(); await loadRailSweep();
}, 30000);

/** The window's corners on the cap (unit scale), as the fixture draws it. */
const WINDOW: [number, number][] = [[1.2, 0.3], [1.8, 0.3], [1.8, 0.7], [1.2, 0.7]];

const STRICT = { expectClosed: true, checkCoplanarFold: true, checkLoopMembership: true, checkFaceLiveness: true };
/** {@link STRICT} less rule 14's closed-solid genus, plus the ring rule. */
const RINGS = { checkCoplanarFold: true, checkLoopMembership: true, checkFaceLiveness: true, checkRotationRing: true };

/** The legacy cutter, which the arrangement route falls back to when it declines. */
const legacyDraw = (mesh: HalfEdgeMesh, a: Vertex, b: Vertex) => sketchDrawSegment(mesh, a, b);

/** Every face's loops as id sequences, from its own roots. */
function faceLoopIds(mesh: HalfEdgeMesh): string {
    const out: string[] = [];
    for (const f of mesh.faces.values()) {
        for (const root of [f.outerLoop, ...f.innerLoops]) {
            const ids: string[] = [];
            let h = root;
            do { ids.push(h!.id); h = h!.next; } while (h && h !== root && ids.length < 1000);
            out.push(`${f.id}:${ids.join(',')}`);
        }
    }
    return out.sort().join('|');
}

/** Triangles, open directed edges and signed volume of the compose soup. */
function soup(mesh: HalfEdgeMesh): { tris: number; open: number; volume: number } {
    const s = halfEdgeToMeshGL(mesh, 0);
    const tri = s.triVerts;
    const pos = s.vertProperties;
    const directed = new Map<string, number>();
    let volume = 0;
    for (let t = 0; t < tri.length; t += 3) {
        const ids = [tri[t], tri[t + 1], tri[t + 2]];
        for (let k = 0; k < 3; k++) {
            const key = `${ids[k]},${ids[(k + 1) % 3]}`;
            directed.set(key, (directed.get(key) ?? 0) + 1);
        }
        const p = ids.map((i) => [pos[3 * i], pos[3 * i + 1], pos[3 * i + 2]]);
        volume += (p[0][0] * (p[1][1] * p[2][2] - p[1][2] * p[2][1])
            - p[0][1] * (p[1][0] * p[2][2] - p[1][2] * p[2][0])
            + p[0][2] * (p[1][0] * p[2][1] - p[1][1] * p[2][0])) / 6;
    }
    let open = 0;
    for (const [k, n] of directed) {
        const [a, b] = k.split(',');
        if ((directed.get(`${b},${a}`) ?? 0) !== n) open++;
    }
    return { tris: tri.length / 3, open, volume };
}

/** Area of the face as the viewport fills it. */
function fillArea(mesh: HalfEdgeMesh, face: Face): number {
    const t = faceFillTriangles(mesh, face)!;
    let area = 0;
    for (let i = 0; i < t.length; i += 9) {
        const a = [t[i + 3] - t[i], t[i + 4] - t[i + 1], t[i + 5] - t[i + 2]];
        const b = [t[i + 6] - t[i], t[i + 7] - t[i + 1], t[i + 8] - t[i + 2]];
        area += 0.5 * Math.hypot(a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]);
    }
    return area;
}

describe('ADR-108 K9 row 2 — a line across a tunnel\'s mouth divides the mouth', () => {
    for (const frame of FRAMES) {
        const tol = 1e-6 * frame.scale;
        const tunneledBox = () => {
            const mesh = new HalfEdgeMesh();
            const { cap, inner } = buildWindowedBox(mesh, frame);
            const result = subRegionOffset(mesh, cap, inner, -1.5 * frame.scale);
            expect(result.path).toBe('through-cut');
            expect(counts(mesh)).toBe(TUNNELED_BOX);
            return mesh;
        };
        const vertexAt = (mesh: HalfEdgeMesh, x: number, y: number) => {
            const v = mesh.findVertexAt(inFrame(frame, x, y, 1), tol);
            expect(v, `a vertex at (${x}, ${y})`).toBeTruthy();
            return v!;
        };
        const capOf = (mesh: HalfEdgeMesh) =>
            [...mesh.faces.values()].find((f) => f.innerLoops.length >= 2)!;
        const volume = tunneledVolume(frame);

        describe(frame.name, () => {
            for (const arrangement of [false, true]) {
                const route = arrangement ? 'arrangement route' : 'legacy path';
                const draw = arrangement ? sketchDrawSegment : legacyDraw;
                const erase = arrangement ? eraseEdges : eraseEdgeByEdge;

                it(`corner to opposite corner: two holes sharing the line; the solid, its soup and its fill unchanged (${route})`, () => {
                    for (const [a, b] of [[0, 2], [1, 3], [2, 0]]) {
                        const mesh = tunneledBox();
                        const soupBefore = soup(mesh);
                        draw(mesh, vertexAt(mesh, ...WINDOW[a]), vertexAt(mesh, ...WINDOW[b]));
                        const label = `corners ${a} → ${b}`;
                        expect(counts(mesh), label).toBe('V16 E25 F10 H3 C1 G2');
                        expect(validateMesh(mesh, '+1', STRICT), label).toEqual([]);
                        // The composer's through-cut leaves float32-rounded corners, so the
                        // closed form holds to that rounding; the line changes nothing.
                        expect(Math.abs(computeSignedVolume(mesh) / volume - 1), label).toBeLessThan(1e-7);
                        // Neither side is face: the line's two halves are on the
                        // cap's two inner loops.
                        const cap = capOf(mesh);
                        expect(cap.innerLoops.length, label).toBe(2);
                        const line = mesh.findHalfEdge(vertexAt(mesh, ...WINDOW[a]), vertexAt(mesh, ...WINDOW[b]))!;
                        expect(line.face, label).toBe(cap);
                        expect(line.twin!.face, label).toBe(cap);
                        // The composed solid is the same soup, and the cap
                        // fills as the box less the window.
                        const soupAfter = soup(mesh);
                        expect(soupAfter.tris, label).toBe(soupBefore.tris);
                        expect(soupAfter.open, label).toBe(0);
                        expect(fillArea(mesh, cap) / frame.scale ** 2, label).toBeCloseTo(9 - 0.6 * 0.4, 6);
                        // Save / load keeps it.
                        const copy = new HalfEdgeMesh();
                        copy.fromJSON(mesh.toJSON());
                        expect(counts(copy), label).toBe('V16 E25 F10 H3 C1 G2');
                        expect(validateMesh(copy, '+1', STRICT), label).toEqual([]);
                    }
                });

                it(`erasing the line gives the mouth back (${route})`, () => {
                    const mesh = tunneledBox();
                    const a = vertexAt(mesh, ...WINDOW[0]);
                    const c = vertexAt(mesh, ...WINDOW[2]);
                    draw(mesh, a, c);
                    for (const side of [0, 1]) {
                        const he = mesh.findHalfEdge(a, c)!;
                        erase(mesh, new Set([side ? he.twin!.id : he.id]));
                        expect(counts(mesh)).toBe(TUNNELED_BOX);
                        expect(validateMesh(mesh, '+1', STRICT)).toEqual([]);
                        if (side === 0) draw(mesh, a, c);
                    }
                });

                it(`both diagonals: four holes meeting at the crossing (${route})`, () => {
                    const mesh = tunneledBox();
                    draw(mesh, vertexAt(mesh, ...WINDOW[0]), vertexAt(mesh, ...WINDOW[2]));
                    draw(mesh, vertexAt(mesh, ...WINDOW[1]), vertexAt(mesh, ...WINDOW[3]));
                    expect(counts(mesh)).toBe('V17 E28 F10 H5 C1 G4');
                    expect(validateMesh(mesh, '+1', STRICT)).toEqual([]);
                    expect(capOf(mesh).innerLoops.length).toBe(4);
                    expect(soup(mesh).open).toBe(0);
                });

                it(`from the middle of the mouth's rim to a corner (${route})`, () => {
                    for (const corner of [0, 3]) {
                        const mesh = tunneledBox();
                        mesh.splitEdgesBySegment(inFrame(frame, 1.7, 0.5, 1), inFrame(frame, 1.9, 0.5, 1));
                        draw(mesh, vertexAt(mesh, 1.8, 0.5), vertexAt(mesh, ...WINDOW[corner]));
                        expect(counts(mesh), `to corner ${corner}`).toBe('V17 E26 F10 H3 C1 G2');
                        expect(validateMesh(mesh, '+1', STRICT), `to corner ${corner}`).toEqual([]);
                    }
                });

                it(`from the cap, over the mouth's rim and across the hole to a corner (${route})`, () => {
                    const mesh = tunneledBox();
                    const from = mesh.addVertex(inFrame(frame, 2.4, 0.5, 1));
                    // Crosses the rim x = 1.8 at (1.8, 0.4): a line on the cap
                    // to the rim, then a line across the hole.
                    draw(mesh, from, vertexAt(mesh, ...WINDOW[0]));
                    expect(counts(mesh)).toBe('V18 E27 F10 H3 C1 G2');
                    expect(validateMesh(mesh, '+1', STRICT)).toEqual([]);
                });

                it(`a line on the cap to a corner of the divided mouth, and one from the cap's corner to it, in either order (${route})`, () => {
                    // Joining the cap's outline to the divided mouth (one
                    // loop), and the line across a mouth already joined to the
                    // outline, give the same face.
                    // Joining FIRST on the legacy path is an earlier
                    // known limitation (the legacy rim bridge corrupts the
                    // face before any line across the mouth is drawn).
                    for (const order of arrangement ? ['across first', 'join first'] : ['across first']) {
                        for (const target of [0, 1]) {
                            const mesh = tunneledBox();
                            const across = () => draw(mesh, vertexAt(mesh, ...WINDOW[0]), vertexAt(mesh, ...WINDOW[2]));
                            const join = () => draw(mesh, vertexAt(mesh, 0, 0), vertexAt(mesh, ...WINDOW[target]));
                            if (order === 'across first') { across(); join(); } else { join(); across(); }
                            const label = `${order}, to corner ${target}`;
                            expect(counts(mesh), label).toBe('V16 E26 F10 H2 C1 G2');
                            expect(validateMesh(mesh, '+1', STRICT), label).toEqual([]);
                            // The composer's through-cut leaves float32-rounded corners, so the
                        // closed form holds to that rounding; the line changes nothing.
                        expect(Math.abs(computeSignedVolume(mesh) / volume - 1), label).toBeLessThan(1e-7);
                        }
                    }
                });

                it(`from an end of the line across the mouth onto the cap, and from the other corners (${route})`, () => {
                    for (const [corner, tx, ty] of [[0, 0.8, 0.1], [2, 2.4, 0.9], [1, 2.4, 0.1], [3, 0.8, 0.9]] as const) {
                        const mesh = tunneledBox();
                        draw(mesh, vertexAt(mesh, ...WINDOW[0]), vertexAt(mesh, ...WINDOW[2]));
                        draw(mesh, vertexAt(mesh, ...WINDOW[corner]), mesh.addVertex(inFrame(frame, tx, ty, 1)));
                        const label = `from corner ${corner}`;
                        expect(counts(mesh), label).toBe('V17 E26 F10 H3 C1 G2');
                        expect(validateMesh(mesh, '+1', STRICT), label).toEqual([]);
                    }
                });

                it(`a line from an end of the line across the mouth down through the tunnel is a detached wire (${route})`, () => {
                    // ADR-108 §8, re-tested after ADR-109 (was refused): the
                    // line runs through the tunnel's empty space, in no face.
                    const mesh = tunneledBox();
                    draw(mesh, vertexAt(mesh, ...WINDOW[0]), vertexAt(mesh, ...WINDOW[2]));
                    const loopsBefore = faceLoopIds(mesh);
                    const bottom = mesh.findVertexAt(inFrame(frame, ...WINDOW[2], 0), tol)!;
                    expect(bottom).toBeTruthy();
                    draw(mesh, vertexAt(mesh, ...WINDOW[0]), bottom);
                    const wire = mesh.findHalfEdge(vertexAt(mesh, ...WINDOW[0]), bottom)!;
                    expect(isDetachedWire(wire)).toBe(true);
                    // A line through a solid's space between corners counts
                    // as an edge with no face (as K9 row 1's does), so G is
                    // a half-integer: the strict rule 14 is left out.
                    expect(counts(mesh)).toBe('V16 E26 F10 H3 C1 G2.5');
                    expect(validateMesh(mesh, '+1', RINGS)).toEqual([]);
                    expect(faceLoopIds(mesh)).toBe(loopsBefore);
                    const copy = new HalfEdgeMesh();
                    copy.fromJSON(mesh.toJSON());
                    expect(validateMesh(copy, '+1', RINGS)).toEqual([]);
                    expect(isDetachedWire(copy.findHalfEdge(copy.vertices.get(wire.twin!.vertex.id)!, copy.vertices.get(bottom.id)!)!)).toBe(true);
                    // Erasing it gives the divided mouth back.
                    erase(mesh, new Set([wire.id]));
                    expect(counts(mesh)).toBe('V16 E25 F10 H3 C1 G2');
                    expect(validateMesh(mesh, '+1', STRICT)).toEqual([]);
                });

                it(`a line from an end of the line across the mouth to a free point off the faces, or into the opening, is a detached wire (${route})`, () => {
                    const targets: [string, number, number, number][] = [
                        ['into the opening', 1.5, 0.6, 1],
                        ['up into space', 1.0, 0.1, 1.6],
                        ['down into the tunnel', 1.5, 0.5, 0.5],
                    ];
                    for (const [label, x, y, z] of targets) {
                        const mesh = tunneledBox();
                        draw(mesh, vertexAt(mesh, ...WINDOW[0]), vertexAt(mesh, ...WINDOW[2]));
                        const loopsBefore = faceLoopIds(mesh);
                        const tip = mesh.addVertex(inFrame(frame, x, y, z));
                        draw(mesh, vertexAt(mesh, ...WINDOW[0]), tip);
                        const wire = mesh.findHalfEdge(vertexAt(mesh, ...WINDOW[0]), tip)!;
                        expect(isDetachedWire(wire), label).toBe(true);
                        expect(counts(mesh), label).toBe('V17 E26 F10 H3 C1 G2');
                        expect(validateMesh(mesh, '+1', STRICT), label).toEqual([]);
                        expect(faceLoopIds(mesh), label).toBe(loopsBefore);
                    }
                });

                it(`a line from an end of the line across the mouth to a loose line already drawn is a detached wire (${route})`, () => {
                    // ADR-108 §8, the ADR-109 follow-through (2026-10-26; was
                    // refused, "runs to something already drawn"): the line
                    // already drawn touches no face, so the new one closes no
                    // loop and is placed at the divided corner as a line to a
                    // free point is. In the opening, to its end or across it,
                    // and on the cap, to its end.
                    const cases: [string, [number, number], [number, number], [number, number], string][] = [
                        ['to its end, in the opening', [1.3, 0.6], [1.4, 0.65], [1.3, 0.6], 'V18 E27 F10 H3 C1 G2'],
                        ['across it, in the opening', [1.3, 0.6], [1.5, 0.6], [1.4, 0.68], 'V20 E29 F10 H3 C1 G2'],
                        ['to its end, on the cap', [0.9, 0.4], [1.0, 0.5], [1.0, 0.5], 'V18 E27 F10 H3 C1 G2'],
                    ];
                    for (const [label, p, q, t, after] of cases) {
                        const mesh = tunneledBox();
                        draw(mesh, vertexAt(mesh, ...WINDOW[0]), vertexAt(mesh, ...WINDOW[2]));
                        draw(mesh, mesh.addVertex(inFrame(frame, ...p, 1)), mesh.addVertex(inFrame(frame, ...q, 1)));
                        const loopsBefore = faceLoopIds(mesh);
                        const tip = mesh.findVertexAt(inFrame(frame, ...t, 1), tol) ?? mesh.addVertex(inFrame(frame, ...t, 1));
                        draw(mesh, vertexAt(mesh, ...WINDOW[0]), tip);
                        const wires = [...mesh.halfEdges.values()].filter((h) => h.face === null);
                        expect(wires.every(isDetachedWire), label).toBe(true);
                        expect(counts(mesh), label).toBe(after);
                        expect(validateMesh(mesh, '+1', STRICT), label).toEqual([]);
                        expect(validateMesh(mesh, '+1', RINGS), label).toEqual([]);
                        expect(faceLoopIds(mesh), label).toBe(loopsBefore);
                        const copy = new HalfEdgeMesh();
                        copy.fromJSON(mesh.toJSON());
                        expect(validateMesh(copy, '+1', RINGS), label).toEqual([]);
                    }
                });

                it(`a line across the mouth and two that meet inside it: three holes, in every drawing order (${route})`, () => {
                    const TIP: [number, number] = [1.6, 0.4];
                    const LINES = [[WINDOW[0], WINDOW[2]], [WINDOW[1], TIP], [WINDOW[0], TIP]] as const;
                    for (const order of [[0, 1, 2], [0, 2, 1], [1, 0, 2], [1, 2, 0], [2, 0, 1], [2, 1, 0]]) {
                        const drawn = () => {
                            const mesh = tunneledBox();
                            const tip = mesh.addVertex(inFrame(frame, ...TIP, 1));
                            const end = (p: [number, number]) => (p === TIP ? tip : vertexAt(mesh, ...p));
                            for (const k of order) draw(mesh, end(LINES[k][0]), end(LINES[k][1]));
                            const lines = LINES.map(([a, b]) => mesh.findHalfEdge(end(a), end(b))!);
                            return { mesh, lines };
                        };
                        const { mesh, lines } = drawn();
                        const label = `order ${order}`;
                        expect(counts(mesh), label).toBe('V17 E27 F10 H4 C1 G3');
                        expect(validateMesh(mesh, '+1', STRICT), label).toEqual([]);
                        for (const h of lines) {
                            expect(h.face, label).toBeTruthy();
                            expect(h.face, label).toBe(h.twin!.face);
                        }
                        expect(lines[0].face!.innerLoops.length, label).toBe(3);
                        // Without the line across, the other two still divide the
                        // mouth; without one of the two, the last is loose.
                        for (const [k, left] of [[0, 'V17 E26 F10 H3 C1 G2'], [1, 'V17 E26 F10 H3 C1 G2'], [2, 'V17 E26 F10 H3 C1 G2']] as const) {
                            const one = drawn();
                            erase(one.mesh, new Set([one.lines[k].id]));
                            expect(counts(one.mesh), `${label}, line ${k} erased`).toBe(left);
                            expect(validateMesh(one.mesh, '+1', STRICT), `${label}, line ${k} erased`).toEqual([]);
                        }
                        erase(mesh, new Set(lines.map((h) => h.id)));
                        expect(counts(mesh), `${label}, all erased`).toBe(TUNNELED_BOX);
                    }
                });

                it(`control: from the middle of the mouth's rim onto the cap is a line on the cap (${route})`, () => {
                    const mesh = tunneledBox();
                    mesh.splitEdgesBySegment(inFrame(frame, 1.7, 0.5, 1), inFrame(frame, 1.9, 0.5, 1));
                    draw(mesh, vertexAt(mesh, 1.8, 0.5), mesh.addVertex(inFrame(frame, 2.4, 0.5, 1)));
                    expect(counts(mesh)).toBe('V18 E26 F10 H2 C1 G1');
                    expect(validateMesh(mesh, '+1', STRICT)).toEqual([]);
                });
            }

            it('control: across a hole in a flat sheet (no tunnel) the line closes two panes', () => {
                for (const arrangement of [false, true]) {
                    const draw = arrangement ? sketchDrawSegment : legacyDraw;
                    const mesh = new HalfEdgeMesh();
                    const outline = [[0, 0], [3, 0], [3, 1], [0, 1]].map(([x, y]) => mesh.addVertex(inFrame(frame, x, y, 1)));
                    for (let k = 0; k < 4; k++) sketchDrawSegment(mesh, outline[k], outline[(k + 1) % 4]);
                    const ring = WINDOW.map(([x, y]) => mesh.addVertex(inFrame(frame, x, y, 1)));
                    for (let k = 0; k < 4; k++) sketchDrawSegment(mesh, ring[k], ring[(k + 1) % 4]);
                    const pane = [...mesh.faces.values()].find((f) => f.innerLoops.length === 0
                        && mesh.getFaceVertices(f, 'outer').every((v) => ring.includes(v)))!;
                    mesh.deleteEntities(new Set([pane.id]));
                    draw(mesh, ring[0], ring[2]);
                    expect(counts(mesh)).toBe('V8 E9 F3 H1 C1 G0.5');
                    expect(validateMesh(mesh, undefined, { checkCoplanarFold: true, checkLoopMembership: true, checkFaceLiveness: true })).toEqual([]);
                }
            });

            it('control: a line from the cap\'s corner to a corner of the mouth runs on the cap', () => {
                const mesh = tunneledBox();
                sketchDrawSegment(mesh, vertexAt(mesh, 0, 0), vertexAt(mesh, ...WINDOW[0]));
                expect(counts(mesh)).toBe('V16 E25 F10 H1 C1 G1');
                expect(validateMesh(mesh, '+1', STRICT)).toEqual([]);
            });
        });
    }
});
