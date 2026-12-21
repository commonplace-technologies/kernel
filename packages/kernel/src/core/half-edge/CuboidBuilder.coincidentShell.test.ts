/**
 * ADR-108 K9 row 4 — a shell placed exactly on or in another is authored.
 *
 * An earlier change refused a shell whose every base corner coincided with an
 * existing vertex (`coincident-shell`, ADR-034): a box drawn on
 * another box's top face, or over it. The shell builders add fresh
 * vertices, so the new shell is a second closed shell with its own
 * vertices on the first one's corners; nothing is shared and the mesh is
 * valid. The two are welded where the user sees and bakes them: the live
 * compositor shows the solids of a Context as their union (ADR-090), and
 * Solidify bakes that union;
 * here the Boolean union of the two shells is one solid.
 *
 * Coincident vertices leave one question to the drawing path: which vertex
 * a click on a shared corner means. `CoincidentVertices.ts` answers it (the
 * pair that shares a face, else the one whose faces hold the line), so a
 * line drawn from a shared corner lands on the shell it is drawn on.
 *
 * Three frames (`ConcavePrismFixtures.testutil`), exact counts, closed-form
 * volumes, opt-in validator rules 20 / 22 / 23.
 */
import { beforeAll, describe, expect, it } from 'vitest';
import { Vector3 } from '../math/linear';
import { HalfEdgeMesh, type Face, type Vertex } from './HalfEdgeMesh';
import { computeEulerPoincareCounts, computeSignedVolume, validateMesh } from './MeshValidator';
import { addPolygonPrismShell } from './CuboidBuilder';
import { faceOfWire } from './FaceRegion.testutil';
import { FRAMES, type Frame } from './ConcavePrismFixtures.testutil';
import { meshUnion } from '../bsp/MeshBoolean';
import { splitDisjointShells } from './DisjointShells';
import { loadDevelopedArcEvaluator } from './DevelopedArcCore';
import { sketchDrawSegment } from '../arrangement/ArrangementFaceSync';

const RULES = { checkCoplanarFold: true, checkLoopMembership: true, checkFaceLiveness: true };

beforeAll(async () => {
    await loadDevelopedArcEvaluator();
}, 60000);

function counts(mesh: HalfEdgeMesh): string {
    const c = computeEulerPoincareCounts(mesh);
    return `V${c.V} E${c.E} F${c.F} H${c.H} C${c.C} G${c.G}`;
}

const at = (frame: Frame, x: number, y: number, z: number) =>
    new Vector3(x * frame.scale, y * frame.scale, z * frame.scale).applyMatrix4(frame.matrix);

/** A box over the unit square at height `z0`, extruded by `h` along the frame's z. */
function addBox(mesh: HalfEdgeMesh, frame: Frame, z0: number, h: number): Face[] {
    return addPolygonPrismShell(
        mesh,
        [at(frame, 0, 0, z0), at(frame, 1, 0, z0), at(frame, 1, 1, z0), at(frame, 0, 1, z0)],
        h * frame.scale,
    );
}

/**
 * The placements: the second box's base on the first box's base or top,
 * extruded up or down. `union` is the volume of the two together (unit
 * scale).
 */
const PLACEMENTS: { name: string; z0: number; h: number; union: number }[] = [
    { name: 'identical (same base, same height)', z0: 0, h: 1, union: 1 },
    { name: 'stacked (base on the top face, up)', z0: 1, h: 1, union: 2 },
    { name: 'inside (base on the top face, down half way)', z0: 1, h: -0.5, union: 1 },
    { name: 'through (base on the top face, down past the bottom)', z0: 1, h: -2, union: 2 },
    { name: 'taller (same base, twice the height)', z0: 0, h: 2, union: 2 },
];

describe('ADR-108 K9 row 4 — a box placed exactly on or in another box', () => {
    for (const frame of FRAMES) {
        describe(frame.name, () => {
            for (const p of PLACEMENTS) {
                it(`${p.name}: a second closed shell, valid; their union is one solid of the union's volume`, () => {
                    const mesh = new HalfEdgeMesh();
                    addBox(mesh, frame, 0, 1);
                    const second = addBox(mesh, frame, p.z0, p.h);
                    expect(second.length).toBe(6);
                    expect(counts(mesh)).toBe('V16 E24 F12 H0 C2 G0');
                    expect(validateMesh(mesh, '+1', { expectClosed: true, ...RULES })).toEqual([]);
                    // Both shells face out: the mesh's volume is their sum.
                    expect(Math.abs(computeSignedVolume(mesh) / ((1 + Math.abs(p.h)) * frame.scale ** 3) - 1)).toBeLessThan(1e-9);

                    // The two shells' union (the Boolean Solidify bakes): one solid of the union's volume.
                    const [a, b] = splitDisjointShells(mesh);
                    const r = meshUnion(a, b);
                    if (!r.ok) throw new Error(`${r.reason}: ${r.detail}`);
                    const c = computeEulerPoincareCounts(r.mesh);
                    expect(c.C).toBe(1);
                    expect(c.G).toBe(0);
                    expect(validateMesh(r.mesh, '+1', { expectClosed: true })).toEqual([]);
                    // The union's volume, summed in place at building scale and in a tilted frame.
                    expect(Math.abs(computeSignedVolume(r.mesh) / (p.union * frame.scale ** 3) - 1)).toBeLessThan(1e-6);
                });
            }

            it('a prism on a subset of another prism\'s corners (a triangle on three corners of a hexagon), and one 1e-7 off', () => {
                const ring = (n: number, r: number, z: number): Vector3[] =>
                    Array.from({ length: n }, (_, i) => at(frame, r * Math.cos((2 * Math.PI * i) / n), r * Math.sin((2 * Math.PI * i) / n), z));
                const mesh = new HalfEdgeMesh();
                addPolygonPrismShell(mesh, ring(6, 1, 0), frame.scale);
                addPolygonPrismShell(mesh, ring(6, 1, 0).filter((_, i) => i % 2 === 0), frame.scale);
                addPolygonPrismShell(mesh, ring(6, 1, 0).map((v) => v.clone().addScalar(1e-7 * frame.scale)), frame.scale);
                expect(counts(mesh)).toBe('V30 E45 F21 H0 C3 G0');
                expect(validateMesh(mesh, '+1', { expectClosed: true, ...RULES })).toEqual([]);
            });

            for (const arrangement of [false, true]) {
                const route = arrangement ? 'arrangement route' : 'legacy path';
                it(`a line from a corner the two boxes share lands on the box it is drawn on, whichever vertex the click names (${route})`, () => {
                    const draw = arrangement
                        ? sketchDrawSegment
                        : (mesh: HalfEdgeMesh, a: Vertex, b: Vertex) => sketchDrawSegment(mesh, a, b);
                    for (const kind of ['stacked', 'identical'] as const) {
                        for (const pick of [0, 1]) {
                            const build = () => {
                                const mesh = new HalfEdgeMesh();
                                const lower = addBox(mesh, frame, 0, 1);
                                const upper = kind === 'stacked' ? addBox(mesh, frame, 1, 1) : addBox(mesh, frame, 0, 1);
                                return { mesh, lower: new Set(lower), upper: new Set(upper) };
                            };
                            const vertexAt = (mesh: HalfEdgeMesh, p: Vector3): Vertex => {
                                const vs = [...mesh.vertices.values()].filter((v) => v.position.distanceTo(p) < 1e-9 * frame.scale);
                                return vs[pick % vs.length] ?? mesh.addVertex(p);
                            };
                            const label = `${kind}, click names vertex ${pick}`;

                            // A line on the upper box's front wall, from the
                            // shared corner up into the wall.
                            {
                                const { mesh, upper } = build();
                                const z = kind === 'stacked' ? 1.5 : 0.5;
                                const tip = mesh.addVertex(at(frame, 0.5, 0, z));
                                draw(mesh, vertexAt(mesh, at(frame, 0, 0, 1)), tip);
                                expect(counts(mesh), `${label}, wall`).toBe('V17 E25 F12 H0 C2 G0');
                                expect(validateMesh(mesh, '+1', { expectClosed: true, ...RULES }), `${label}, wall`).toEqual([]);
                                if (kind === 'stacked') {
                                    const wire = [...mesh.halfEdges.values()].find((h) => h.vertex === tip)!;
                                    const host = faceOfWire(mesh, wire);
                                    expect(!!host && upper.has(host), `${label}, wall: the wire is on the upper box`).toBe(true);
                                }
                            }
                            // A diagonal across the face at z = 1 (the lower
                            // box's top, the upper box's bottom when stacked).
                            {
                                const { mesh } = build();
                                draw(mesh, vertexAt(mesh, at(frame, 0, 0, 1)), vertexAt(mesh, at(frame, 1, 1, 1)));
                                expect(counts(mesh), `${label}, diagonal`).toBe('V16 E25 F13 H0 C2 G0');
                                expect(validateMesh(mesh, '+1', { expectClosed: true, ...RULES }), `${label}, diagonal`).toEqual([]);
                            }
                        }
                    }
                });
            }
        });
    }
});
