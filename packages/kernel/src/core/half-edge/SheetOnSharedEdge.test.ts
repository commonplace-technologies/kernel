/**
 * The interim separate sheet (decision 2026-10-14,
 * option B; `SheetOnSharedEdge.ts`): a loop closed on an edge that already
 * has two faces, as a face of its own with its own copy of that edge.
 *
 * Since ADR-110 phase 4 the drawing path joins such a sheet onto the edge
 * as a new use (`DrawnFin.test.ts`). The separate sheet is still what the
 * path makes with `join: false` (the Rectangle tool's trial on a copy of
 * the mesh) and while the radial-edge operations are still loading, and
 * what a document saved by the interim build holds until it is opened
 * again (ADR-110 ruling 8). This file covers that form, drawn with `join: false`:
 *
 *  - which way it faces: up on the ground, like a face whose plane it
 *    shares, otherwise away from the solid;
 *  - a flange in a face's plane stays a separate face (no coplanar merge,
 *    no arrangement weld on the ground);
 *  - drawing from the points it shares with the solid: a line goes into
 *    the face that holds it (the solid's or the sheet's);
 *  - moving, offsetting and erasing it leave the solid as it was;
 *  - its record of the solid edge it stands on is copied with that edge
 *    and dropped without it, and a document load joins it (ADR-110 ruling 8).
 *
 * Three frames for each: axis-aligned; turned about Z, off the origin;
 * building scale, tilted and off the origin (the ground cases use frames
 * that keep the box on z = 0).
 */
import { describe, expect, it } from 'vitest';
import { Vector3 } from '../math/linear';
import { HalfEdgeMesh, type Face } from './HalfEdgeMesh';
import { addOrientedCuboidShell, addPolygonPrismShell } from './CuboidBuilder';
import { computeEulerPoincareCounts, validateMesh } from './MeshValidator';
import { sketchDrawSegment, sketchDrawSegmentReport } from '../arrangement/ArrangementFaceSync';
import { resolveDrawVertex } from '../controller/DrawCommit';
import { MergeController } from '../controller/MergeController';
import { eraseEdges } from '../controller/EraseController';
import { closeSheetOnSharedEdges } from './SheetOnSharedEdge';
import { calculateNewellVector } from './MeshNormals';

interface Frame { o: Vector3; u: Vector3; v: Vector3; n: Vector3; s: number }

function tilted(o: Vector3, uDir: Vector3, w: Vector3, s: number): Frame {
    const u = uDir.clone().normalize();
    const n = u.clone().cross(w).normalize();
    const v = n.clone().cross(u).normalize();
    return { o, u, v, n, s };
}

function aboutZ(o: Vector3, deg: number, s: number): Frame {
    const a = (deg * Math.PI) / 180;
    return { o, u: new Vector3(Math.cos(a), Math.sin(a), 0), v: new Vector3(-Math.sin(a), Math.cos(a), 0), n: new Vector3(0, 0, 1), s };
}

const AXIS: Frame = { o: new Vector3(), u: new Vector3(1, 0, 0), v: new Vector3(0, 1, 0), n: new Vector3(0, 0, 1), s: 1 };
const FRAMES: Record<string, Frame> = {
    'axis-aligned': AXIS,
    'turned 35° about Z, off the origin': aboutZ(new Vector3(-6, 3.5, 0), 35, 1),
    'building scale, tilted, off-origin': tilted(new Vector3(1375, -622.5, 417.5), new Vector3(0.3, -0.8, 0.2), new Vector3(0.5, 0.3, 0.8), 30),
};
const GROUND_FRAMES: Record<string, Frame> = {
    'axis-aligned': AXIS,
    'turned 35° about Z, off the origin': aboutZ(new Vector3(-6, 3.5, 0), 35, 1),
    'building scale, turned 110° about Z, off the origin': aboutZ(new Vector3(1375, -622.5, 0), 110, 30),
};

const at = (f: Frame, x: number, y: number, z: number): Vector3 =>
    f.o.clone().addScaledVector(f.u, x * f.s).addScaledVector(f.v, y * f.s).addScaledVector(f.n, z * f.s);

/** A box [0, 2]³ in the frame. */
function box(f: Frame): HalfEdgeMesh {
    const mesh = new HalfEdgeMesh();
    addOrientedCuboidShell(mesh, [at(f, 0, 0, 0), at(f, 2, 0, 0), at(f, 2, 2, 0), at(f, 0, 2, 0)], 2 * f.s);
    return mesh;
}

const RULES = { checkCoplanarFold: true, checkLoopMembership: true, checkFaceLiveness: true, checkPlanarFlatness: true } as const;

/** Draw a line as the Line tool does (resolve both ends, then the drawing path). */
function line(mesh: HalfEdgeMesh, a: Vector3, b: Vector3): void {
    const v1 = resolveDrawVertex(mesh, a);
    const v2 = resolveDrawVertex(mesh, b);
    if (v1 !== v2) sketchDrawSegment(mesh, v1, v2);
}

/**
 * Draw a closed polygon side by side, corners resolved first (the
 * Rectangle tool's kernel steps), keeping a loop it closes on a shared
 * edge a separate sheet (`join: false`, the interim form).
 */
function polygon(mesh: HalfEdgeMesh, ps: Vector3[]): void {
    const vs = ps.map((p) => resolveDrawVertex(mesh, p));
    for (let i = 0; i < vs.length; i++) {
        const a = mesh.vertices.has(vs[i].id) ? vs[i] : resolveDrawVertex(mesh, ps[i]);
        const j = (i + 1) % vs.length;
        const b = mesh.vertices.has(vs[j].id) ? vs[j] : resolveDrawVertex(mesh, ps[j]);
        if (a !== b) sketchDrawSegmentReport(mesh, a, b, { join: false });
    }
}

/** Each face of `faceIds` as its kind and outer loop of points, sorted. */
function shape(mesh: HalfEdgeMesh, faceIds: Iterable<string>): string {
    const key = (p: Vector3) => p.toArray().map((x) => x.toFixed(6)).join(',');
    const out: string[] = [];
    for (const id of faceIds) {
        const f = mesh.faces.get(id);
        if (!f) { out.push(`missing ${id}`); continue; }
        const loop = mesh.getFaceVertices(f).map((v) => key(v.position));
        let k = 0;
        for (let i = 1; i < loop.length; i++) if (loop[i] < loop[k]) k = i;
        out.push(`${f.surface.kind}:${[...loop.slice(k), ...loop.slice(0, k)].join(' ')}`);
    }
    return out.sort().join('\n');
}

const newFaces = (mesh: HalfEdgeMesh, old: Set<string>): Face[] => [...mesh.faces.values()].filter((f) => !old.has(f.id));
const normalOf = (mesh: HalfEdgeMesh, f: Face) => calculateNewellVector(mesh, mesh.getFaceVertices(f)).normalize();

/** The 20° fin of the Rectangle test, on the upright x = y = 2. */
const finCorners = (f: Frame): Vector3[] => {
    const t = (20 * Math.PI) / 180;
    const dx = 1.2 * Math.sin(t), dy = -1.2 * Math.cos(t);
    return [at(f, 2, 2, 0.5), at(f, 2, 2, 2), at(f, 2 + dx, 2 + dy, 2), at(f, 2 + dx, 2 + dy, 0.5)];
};

describe('a flange on the ground beside a box faces up and stays its own face', () => {
    for (const [name, f] of Object.entries(GROUND_FRAMES)) {
        describe(name, () => {
            for (const [what, rect] of [
                ['along part of the bottom edge', [at(f, 2, 0.5, 0), at(f, 2, 1.5, 0), at(f, 3, 1.5, 0), at(f, 3, 0.5, 0)]],
                ['along the whole bottom edge', [at(f, 2, 0, 0), at(f, 2, 2, 0), at(f, 3, 2, 0), at(f, 3, 0, 0)]],
            ] as const) {
                it(`${what}: a sheet facing +Z; lines on it and beside it, a coplanar merge and an erase leave the box alone`, () => {
                    const mesh = box(f);
                    const boxFaces = new Set(mesh.faces.keys());
                    const boxShape = shape(mesh, boxFaces);
                    polygon(mesh, [...rect]);
                    expect(computeEulerPoincareCounts(mesh)).toMatchObject({ V: 12, E: 16, F: 7, C: 2 });
                    const [sheet] = newFaces(mesh, boxFaces);
                    expect(normalOf(mesh, sheet).z).toBeGreaterThan(1 - 1e-9);
                    expect(shape(mesh, boxFaces)).toBe(boxShape);

                    // The coplanar merge sees two faces that share no edge.
                    new MergeController(mesh).mergeCoplanarFaces();
                    expect(mesh.faces.size).toBe(7);
                    expect(shape(mesh, boxFaces)).toBe(boxShape);

                    // A line across the flange divides it; one beside it on the
                    // ground is a wire; neither reaches the box.
                    line(mesh, rect[0].clone().lerp(rect[3], 0.5), rect[1].clone().lerp(rect[2], 0.5));
                    expect(mesh.faces.size).toBe(8);
                    line(mesh, rect[2], at(f, 4, 2.5, 0));
                    expect(mesh.faces.size).toBe(8);
                    expect(computeEulerPoincareCounts(mesh).C).toBe(2);
                    expect(shape(mesh, boxFaces)).toBe(boxShape);
                    expect(validateMesh(mesh, '+1', RULES)).toEqual([]);
                });
            }
        });
    }
});

describe('the sheet after it closes', () => {
    for (const [name, f] of Object.entries(FRAMES)) {
        describe(name, () => {
            it('a flange in the top face\'s plane faces like the top face, and the coplanar merge leaves it separate', () => {
                const mesh = box(f);
                const boxFaces = new Set(mesh.faces.keys());
                const boxShape = shape(mesh, boxFaces);
                polygon(mesh, [at(f, 2, 0.5, 2), at(f, 2, 1.5, 2), at(f, 3, 1.5, 2), at(f, 3, 0.5, 2)]);
                const [sheet] = newFaces(mesh, boxFaces);
                expect(normalOf(mesh, sheet).dot(f.n)).toBeGreaterThan(1 - 1e-9);
                new MergeController(mesh).mergeCoplanarFaces();
                expect(mesh.faces.size).toBe(7);
                expect(shape(mesh, boxFaces)).toBe(boxShape);
                expect(validateMesh(mesh, '+1', RULES)).toEqual([]);
            });

            it('from the corner the two share, a line goes into the face that holds it', () => {
                const fin = finCorners(f);
                // Across the box's top face from the top corner.
                let mesh = box(f);
                let boxFaces = new Set(mesh.faces.keys());
                polygon(mesh, fin);
                line(mesh, fin[1], at(f, 0, 0, 2));
                expect(computeEulerPoincareCounts(mesh)).toMatchObject({ F: 8, C: 2 });
                expect(newFaces(mesh, boxFaces).length).toBe(2);
                expect(validateMesh(mesh, '+1', RULES)).toEqual([]);
                // Across the sheet from the same corner: the sheet divides.
                mesh = box(f);
                boxFaces = new Set(mesh.faces.keys());
                const boxShape = shape(mesh, boxFaces);
                polygon(mesh, fin);
                line(mesh, fin[1], fin[3]);
                expect(computeEulerPoincareCounts(mesh)).toMatchObject({ V: 12, E: 17, F: 8, C: 2 });
                expect(shape(mesh, boxFaces)).toBe(boxShape);
                expect(validateMesh(mesh, '+1', RULES)).toEqual([]);
            });

            it('from a point on the edge the two share, a line goes into the face that holds it', () => {
                const fin = finCorners(f);
                const onEdge = at(f, 2, 2, 1.25);
                // Across the box's x = 2 face: the box's edge is split.
                let mesh = box(f);
                let boxFaces = new Set(mesh.faces.keys());
                polygon(mesh, fin);
                line(mesh, onEdge, at(f, 2, 0, 1.25));
                expect(computeEulerPoincareCounts(mesh)).toMatchObject({ F: 8, C: 2 });
                expect(newFaces(mesh, boxFaces).length).toBe(2);
                expect(validateMesh(mesh, '+1', RULES)).toEqual([]);
                // Across the sheet: the sheet's edge is split instead, and the
                // box keeps its shape.
                mesh = box(f);
                boxFaces = new Set(mesh.faces.keys());
                const boxShape = shape(mesh, boxFaces);
                polygon(mesh, fin);
                line(mesh, onEdge, fin[2].clone().lerp(fin[3], 0.5));
                expect(computeEulerPoincareCounts(mesh)).toMatchObject({ V: 14, E: 19, F: 8, C: 2 });
                expect(shape(mesh, boxFaces)).toBe(boxShape);
                expect(validateMesh(mesh, '+1', RULES)).toEqual([]);
            });

            it('moved, offset into a prism, or erased, the sheet leaves the box as it was', async () => {
                for (const act of ['move', 'offset', 'erase'] as const) {
                    const mesh = box(f);
                    const boxFaces = new Set(mesh.faces.keys());
                    const boxShape = shape(mesh, boxFaces);
                    polygon(mesh, finCorners(f));
                    const [sheet] = newFaces(mesh, boxFaces);
                    if (act === 'move') {
                        const d = f.u.clone().add(f.n).multiplyScalar(0.7 * f.s);
                        for (const v of mesh.getFaceVertices(sheet)) v.position.add(d);
                        expect(computeEulerPoincareCounts(mesh)).toMatchObject({ V: 12, E: 16, F: 7, C: 2 });
                    } else if (act === 'offset') {
                        // A free face offsets to the open prism on it (the
                        // sheet stays its floor's outline; five new faces).
                        mesh.extrudeFace(sheet, 0.3 * f.s);
                        expect(computeEulerPoincareCounts(mesh)).toMatchObject({ V: 16, E: 24, F: 11, C: 2 });
                    } else {
                        const ids = new Set(mesh.getFaceHalfEdges(sheet).map((h) => h.id));
                        eraseEdges(mesh, ids);
                        expect(mesh.faces.size).toBe(6);
                        expect(computeEulerPoincareCounts(mesh)).toMatchObject({ V: 8, E: 12, F: 6, C: 1 });
                    }
                    expect(shape(mesh, boxFaces)).toBe(boxShape);
                    expect(validateMesh(mesh, act === 'offset' ? undefined : '+1', RULES)).toEqual([]);
                }
            });

            it('a line across a pocket\'s mouth divides the opening and makes no sheet (ADR-108 K9 row 2)', () => {
                // The pocket's rim edges have the top face and a pocket wall
                // on them; the diagonal closes loops with them in the top's
                // plane, inside the top's outline: an opening, not filled.
                const mesh = box(f);
                const pre = new Set(mesh.faces.keys());
                polygon(mesh, [at(f, 0.5, 0.5, 2), at(f, 1.5, 0.5, 2), at(f, 1.5, 1.5, 2), at(f, 0.5, 1.5, 2)]);
                const [pane] = newFaces(mesh, pre);
                mesh.extrudeFace(pane, -0.5 * f.s);
                const before = computeEulerPoincareCounts(mesh);
                expect(before).toMatchObject({ F: 11, H: 1, C: 1, G: 0 });
                line(mesh, at(f, 0.5, 0.5, 2), at(f, 1.5, 1.5, 2));
                expect(computeEulerPoincareCounts(mesh)).toMatchObject({ E: before.E + 1, F: 11, H: 2, C: 1 });
                expect(validateMesh(mesh, '+1', RULES)).toEqual([]);
            });

            it('loose lines across a pocket\'s mouth are left as lines: an opening is not filled', () => {
                // Lines lying loose over the opening (as legacy draws leave
                // them; the drawing path divides the opening instead, above).
                // Closed with the rim edges they are loops in the top's
                // plane inside its outline, which no sheet fills.
                for (const via of [null, [1.2, 0.6]] as const) {
                    const mesh = box(f);
                    const pre = new Set(mesh.faces.keys());
                    polygon(mesh, [at(f, 0.5, 0.5, 2), at(f, 1.5, 0.5, 2), at(f, 1.5, 1.5, 2), at(f, 0.5, 1.5, 2)]);
                    const [pane] = newFaces(mesh, pre);
                    mesh.extrudeFace(pane, -0.5 * f.s);
                    const a = resolveDrawVertex(mesh, at(f, 0.5, 0.5, 2));
                    const b = resolveDrawVertex(mesh, at(f, 1.5, 1.5, 2));
                    const drawn = via
                        ? (() => {
                            const { edge, vertex } = mesh.makeEdgeVertex(a, at(f, via[0], via[1], 2));
                            return [edge, mesh.makeFaceEdge(vertex, b, true)];
                        })()
                        : [mesh.makeFaceEdge(a, b, true)];
                    const faces = mesh.faces.size;
                    expect(closeSheetOnSharedEdges(mesh, drawn)).toBeNull();
                    expect(mesh.faces.size).toBe(faces);
                }
            });

            it('a loose line across the notch of a U-shaped solid is left as a line: the notch is not filled', () => {
                // The notch is outside the top face's outline, but the loop
                // is made only of the top face's own points: it closes an
                // opening of that face, which ADR-108 K9 row 2 divides and
                // never fills.
                const mesh = new HalfEdgeMesh();
                const u: Array<[number, number]> = [[0, 0], [3, 0], [3, 3], [2, 3], [2, 1], [1, 1], [1, 3], [0, 3]];
                addPolygonPrismShell(mesh, u.map(([x, y]) => at(f, x, y, 0)), 2 * f.s);
                const a = resolveDrawVertex(mesh, at(f, 1, 3, 2));
                const b = resolveDrawVertex(mesh, at(f, 2, 3, 2));
                const w = mesh.makeFaceEdge(a, b, true);
                expect(w.face === null && w.twin!.face === null).toBe(true);
                const faces = mesh.faces.size;
                expect(closeSheetOnSharedEdges(mesh, [w])).toBeNull();
                expect(mesh.faces.size).toBe(faces);
            });

            it('its record of the box edge is copied with that edge and dropped without it', () => {
                const mesh = box(f);
                const boxFaces = new Set(mesh.faces.keys());
                polygon(mesh, finCorners(f));
                const [sheet] = newFaces(mesh, boxFaces);
                const along = mesh.getFaceHalfEdges(sheet).find((h) => h.attachedToEdgeId)!;
                expect(along).toBeTruthy();
                const solid = mesh.halfEdges.get(along.attachedToEdgeId!)!;

                // The sheet alone: the copy keeps no record.
                const sheetVerts = new Set(mesh.getFaceVertices(sheet).map((v) => v.id));
                const alone = mesh.duplicateEntitiesMapped(sheetVerts);
                const copyAlong = mesh.halfEdges.get(alone.halfEdges.get(along.id)!)!;
                expect(copyAlong.attachedToEdgeId).toBeUndefined();

                // Box and sheet: the copy names the copied box edge.
                const all = new Set([...sheetVerts, ...[...boxFaces].flatMap((id) => mesh.getFaceVertices(mesh.faces.get(id)!).map((v) => v.id))]);
                const both = mesh.duplicateEntitiesMapped(all);
                const copy2 = mesh.halfEdges.get(both.halfEdges.get(along.id)!)!;
                expect(copy2.attachedToEdgeId).toBe(both.halfEdges.get(solid.id));
                expect(mesh.halfEdges.get(copy2.twin!.id)!.attachedToEdgeId).toBe(both.halfEdges.get(solid.twin!.id));
                expect(validateMesh(mesh, undefined, RULES)).toEqual([]);
            });
        });
    }
});
