/**
 * ADR-108 K9 row 2, the outline case — a line between two corners of a
 * flat face that runs outside the face on both of its sides (across the
 * notch of an L, across the mouth of a U's slot) is not a chord of the
 * face.
 *
 * - On a solid, the face keeps its region: the outline is cut in two, the
 *   counter-clockwise part stays the outline (now running along the line)
 *   and the part the line closes off becomes a hole (`HoleBridge.ts`).
 *   Nothing is filled.
 * - On an open sheet the line closes a loop whose far side is open, and
 *   face detection fills it: the notch becomes a face.
 *
 * Before (found 2026-10-04 while building the row): `makeFaceEdge` took
 * the line for a chord and `splitFace` made a second face over the notch,
 * wound against the first: a zero-dihedral fold that the default
 * validator passes and only the opt-in rule 20 reports. On a solid it was
 * that on both draw routes; on a sheet everywhere but the z = 0 sketch
 * plane's arrangement route.
 */
import { describe, expect, it } from 'vitest';
import { Vector3 } from '../math/linear';
import { HalfEdgeMesh, type Vertex } from './HalfEdgeMesh';
import { computeEulerPoincareCounts, computeSignedVolume, validateMesh } from './MeshValidator';
import { FRAMES, L_FOOTPRINT, U_FOOTPRINT, buildPrism, footprintArea, type Footprint, type Frame } from './ConcavePrismFixtures.testutil';
import { sketchDrawSegment } from '../arrangement/ArrangementFaceSync';
import { eraseEdges, legacyEraseEdges } from '../controller/EraseController';
import { NonManifoldRejection } from './NonManifoldRejection';

const RULES = { checkCoplanarFold: true, checkLoopMembership: true, checkFaceLiveness: true };

/** The legacy cutter, which the arrangement route falls back to when it declines. */
const legacyDraw = (mesh: HalfEdgeMesh, a: Vertex, b: Vertex) => sketchDrawSegment(mesh, a, b);

function counts(mesh: HalfEdgeMesh): string {
    const c = computeEulerPoincareCounts(mesh);
    return `V${c.V} E${c.E} F${c.F} H${c.H} C${c.C} G${c.G}`;
}

const at = (frame: Frame, x: number, y: number, z: number) =>
    new Vector3(x * frame.scale, y * frame.scale, z * frame.scale).applyMatrix4(frame.matrix);

function vertexAt(mesh: HalfEdgeMesh, frame: Frame, x: number, y: number, z: number): Vertex {
    const v = mesh.findVertexAt(at(frame, x, y, z), 1e-6 * frame.scale);
    expect(v, `a vertex at (${x}, ${y}, ${z})`).toBeTruthy();
    return v!;
}

/** The notch / slot mouths: the two corners the line joins, and the solid's counts after. */
const CASES: { name: string; footprint: Footprint; from: [number, number]; to: [number, number]; before: string; after: string }[] = [
    { name: 'L notch', footprint: L_FOOTPRINT, from: [3, 1], to: [1, 3], before: 'V12 E18 F8 H0 C1 G0', after: 'V12 E19 F8 H1 C1 G1' },
    { name: 'U slot mouth', footprint: U_FOOTPRINT, from: [2, 3], to: [1, 3], before: 'V16 E24 F10 H0 C1 G0', after: 'V16 E25 F10 H1 C1 G1' },
    { name: 'U, corner to corner across the slot', footprint: U_FOOTPRINT, from: [2, 1], to: [1, 3], before: 'V16 E24 F10 H0 C1 G0', after: 'V16 E25 F10 H1 C1 G1' },
];

describe('ADR-108 K9 row 2 — a line across an opening that is part of a flat face\'s outline', () => {
    for (const frame of FRAMES) {
        describe(frame.name, () => {
            for (const arrangement of [false, true]) {
                const route = arrangement ? 'arrangement route' : 'legacy path';
                const draw = arrangement ? sketchDrawSegment : legacyDraw;
                const erase = arrangement ? eraseEdges : legacyEraseEdges;
                for (const c of CASES) {
                    it(`${c.name}, on the solid's top and bottom: the opening is a hole of the face, nothing is filled (${route})`, () => {
                        for (const z of [1, 0]) {
                            const mesh = buildPrism(c.footprint, frame);
                            expect(counts(mesh)).toBe(c.before);
                            const volume = footprintArea(c.footprint) * frame.scale ** 3;
                            const a = vertexAt(mesh, frame, ...c.from, z);
                            const b = vertexAt(mesh, frame, ...c.to, z);
                            draw(mesh, a, b);
                            const label = `z = ${z}`;
                            expect(counts(mesh), label).toBe(c.after);
                            expect(validateMesh(mesh, '+1', { expectClosed: true, ...RULES }), label).toEqual([]);
                            expect(Math.abs(computeSignedVolume(mesh) / volume - 1), label).toBeLessThan(1e-9);
                            const line = mesh.findHalfEdge(a, b)!;
                            expect(line.face, label).toBe(line.twin!.face);
                            expect(line.face!.innerLoops.length, label).toBe(1);
                            // Erasing the line gives the face back.
                            erase(mesh, new Set([line.id]));
                            expect(counts(mesh), `${label}, erased`).toBe(c.before);
                            expect(validateMesh(mesh, '+1', { expectClosed: true, ...RULES }), `${label}, erased`).toEqual([]);
                        }
                    });
                }
            }

            it('on an open sheet the line closes the notch, and face detection fills it (both routes, two heights)', () => {
                for (const arrangement of [false, true]) {
                    const draw = arrangement ? sketchDrawSegment : legacyDraw;
                    for (const z of [0, 1]) {
                        const mesh = new HalfEdgeMesh();
                        const vs = L_FOOTPRINT.map(([x, y]) => mesh.addVertex(at(frame, x, y, z)));
                        for (let k = 0; k < vs.length; k++) draw(mesh, vs[k], vs[(k + 1) % vs.length]);
                        expect(counts(mesh)).toBe('V6 E6 F1 H0 C1 G0.5');
                        draw(mesh, vertexAt(mesh, frame, 3, 1, z), vertexAt(mesh, frame, 1, 3, z));
                        const label = `${arrangement ? 'arrangement' : 'legacy'}, z = ${z}`;
                        expect(counts(mesh), label).toBe('V6 E7 F2 H0 C1 G0.5');
                        expect(validateMesh(mesh, undefined, RULES), label).toEqual([]);
                    }
                }
            });

            it('a wire drawn into the notch from an end of the line leaves the drawing valid', () => {
                // Rule 8d read the notch's loop at its first corner, which
                // the wire can make an end of the line: a corner of the
                // outline, neither inside nor outside it.
                const mesh = buildPrism(L_FOOTPRINT, frame);
                const ends = [vertexAt(mesh, frame, 3, 1, 1), vertexAt(mesh, frame, 1, 3, 1)];
                sketchDrawSegment(mesh, ends[0], ends[1]);
                for (const [v, x, y] of [[ends[1], 1.5, 2], [ends[0], 2, 1.5]] as const) {
                    sketchDrawSegment(mesh, v, mesh.addVertex(at(frame, x, y, 1)));
                    expect(validateMesh(mesh, '+1', { expectClosed: true, ...RULES })).toEqual([]);
                }
            });

            it('erasing the line keeps a wire beside it at its corners in their rings', () => {
                // Found 2026-10-19 (3D fuzz seed 63971448): the erase joined
                // the loops back and wrote the corners' rings from the
                // threading alone, so a wire after the line in a ring (one
                // drawn into the opening beside it) was dropped from it.
                for (const arrangement of [false, true]) {
                    const draw = arrangement ? sketchDrawSegment : legacyDraw;
                    const erase = arrangement ? eraseEdges : legacyEraseEdges;
                    const mesh = buildPrism(L_FOOTPRINT, frame);
                    const a = vertexAt(mesh, frame, 3, 1, 1);
                    const b = vertexAt(mesh, frame, 1, 3, 1);
                    draw(mesh, a, b);
                    const line = mesh.findHalfEdge(a, b)!;
                    expect(line.face).toBe(line.twin!.face);
                    const wires = [
                        draw(mesh, b, mesh.addVertex(at(frame, 1.5, 2, 1)))[0],
                        draw(mesh, a, mesh.addVertex(at(frame, 2, 1.5, 1)))[0],
                    ];
                    const label = arrangement ? 'arrangement' : 'legacy';
                    expect(counts(mesh), label).toBe('V14 E21 F8 H1 C1 G1');
                    erase(mesh, new Set([line.id]));
                    expect(counts(mesh), label).toBe('V14 E20 F8 H0 C1 G0');
                    expect(validateMesh(mesh, '+1', { expectClosed: true, ...RULES }), label).toEqual([]);
                    for (const w of wires) expect(mesh.halfEdges.has(w.id), label).toBe(true);
                }
            });

            it('a line that leaves the notch through the face\'s edge and runs on inside the face is no line across the opening', () => {
                // Found 2026-12-08 (fuzz hunt, an octagonal prism with a top
                // corner moved to the middle): outside the face at its middle,
                // the line was taken across the notch, and cutting the outline
                // at its ends left an outline crossing the hole it made. The
                // raw edge is refused, typed, the mesh untouched; a draw
                // divides the line where it crosses the edge.
                const mesh = buildPrism(L_FOOTPRINT, frame);
                const before = counts(mesh);
                const a = vertexAt(mesh, frame, 3, 1, 1);
                const b = vertexAt(mesh, frame, 0, 3, 1);
                expect(() => mesh.makeFaceEdge(a, b)).toThrow(NonManifoldRejection);
                expect(counts(mesh)).toBe(before);
                expect(validateMesh(mesh, '+1', { expectClosed: true, ...RULES })).toEqual([]);
                for (const arrangement of [false, true]) {
                    const draw = arrangement ? sketchDrawSegment : legacyDraw;
                    const drawn = buildPrism(L_FOOTPRINT, frame);
                    const label = arrangement ? 'arrangement' : 'legacy';
                    draw(drawn, vertexAt(drawn, frame, 3, 1, 1), vertexAt(drawn, frame, 0, 3, 1));
                    expect(validateMesh(drawn, '+1', { expectClosed: true, ...RULES }), label).toEqual([]);
                    const volume = footprintArea(L_FOOTPRINT) * frame.scale ** 3;
                    expect(Math.abs(computeSignedVolume(drawn) / volume - 1), label).toBeLessThan(1e-9);
                }
            });

            it('control: a chord inside the L still splits it', () => {
                for (const arrangement of [false, true]) {
                    const draw = arrangement ? sketchDrawSegment : legacyDraw;
                    const mesh = buildPrism(L_FOOTPRINT, frame);
                    draw(mesh, vertexAt(mesh, frame, 1, 1, 1), vertexAt(mesh, frame, 0, 0, 1));
                    expect(counts(mesh)).toBe('V12 E19 F9 H0 C1 G0');
                    expect(validateMesh(mesh, '+1', { expectClosed: true, ...RULES })).toEqual([]);
                }
            });
        });
    }
});
