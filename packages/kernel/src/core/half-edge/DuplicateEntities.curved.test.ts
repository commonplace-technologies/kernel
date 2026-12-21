/**
 * `duplicateEntities` copies curves, faces with their holes, and surfaces.
 *
 * The duplicate used to replay `makeFaceEdge` between the copied vertices
 * and never read a curve: a circle (one vertex, one self-loop arc, a
 * disc) copied to a zero-length straight self-loop with no face, a
 * three-arc circle to a triangle, both validator-clean. It is now a
 * structural clone of the sub-mesh the vertices span
 * (`DuplicateEntities.ts`).
 *
 * Every fixture is built in three frames. A copy is made in place, on top
 * of its source; `moveCopy` then moves it clear the way the gizmo does
 * (vertices, then `carryGeometryWithVertices`), so the validator's
 * geometric rules read a copy that stands on its own.
 */
import { beforeAll, describe, expect, it } from 'vitest';
import { Matrix4, Quaternion, Vector3 } from '../math/linear';

import { HalfEdgeMesh, type Face, type HalfEdge } from './HalfEdgeMesh';
import type { ArcCurve, BezierCurve, EdgeCurve, SurfaceTrim } from './EdgeCurve';
import { surfaceTrimHostCache } from './EdgeCurve';
import { isDetachedWire, writeRingFromThreading } from './VertexRing';
import { faceOfWire } from './FaceRegion.testutil';
import { hasRails } from './FaceSurface';
import { carryGeometryWithVertices } from './CarryTransform';
import { closeBottomFromNullFaceLoop } from './CuboidBuilder';
import { computeSignedVolume, validateMesh } from './MeshValidator';
import { computeFaceSurfaceArea } from './FaceArea';
import { developedArcImplOrNull, loadDevelopedArcEvaluator } from './DevelopedArcCore';
import { railPairPoint, type RailTrimRim } from '../math/RailPairSurface';
import { imprintDevelopedCircle } from './DevelopedCircleImprint';
import { buildMonogonSolid } from './DevelopedArcTrim.testutil';
import { tagWindowPanesAsHostPatch } from './WindowPaneHostPatch';
import { surfaceAt } from '../bsp/TessellationGateway.hostPatch.testutil';
import { arcFromThreePoints, pointOnArc } from '../math/ArcMath';
import { sketchDrawSegment } from '../arrangement/ArrangementFaceSync';
import { retagEdgeAsSurfaceTrim } from './MeshSurfaceTrimEdges';
import { sampleHalfEdgeUniform } from './EdgeTessellation';

interface Frame {
    name: string;
    origin: Vector3;
    q: Quaternion;
    /** Uniform size of the fixture. */
    s: number;
}

const FRAMES: Frame[] = [
    { name: 'XY at the origin', origin: new Vector3(), q: new Quaternion(), s: 1 },
    {
        name: 'tilted, off-origin',
        origin: new Vector3(13.7, -4.2, 6.9),
        q: new Quaternion().setFromAxisAngle(new Vector3(0.31, -0.52, 0.79).normalize(), 1.1),
        s: 1,
    },
    {
        name: 'building scale, tilted, off-origin',
        origin: new Vector3(250, -130, 12),
        q: new Quaternion().setFromAxisAngle(new Vector3(-0.4, 0.3, 0.86).normalize(), -2.3),
        s: 20,
    },
];

/** The frame's point for local `(x, y, z)`. */
const at = (f: Frame, x: number, y: number, z = 0): Vector3 =>
    new Vector3(x, y, z).multiplyScalar(f.s).applyQuaternion(f.q).add(f.origin);
const dir = (f: Frame, x: number, y: number, z: number): Vector3 =>
    new Vector3(x, y, z).applyQuaternion(f.q).normalize();
const onCircle = (f: Frame, r: number, deg: number): Vector3 =>
    at(f, r * Math.cos((deg * Math.PI) / 180), r * Math.sin((deg * Math.PI) / 180));
const scaleOf = (f: Frame): number => 10 * f.s + f.origin.length();

const edgeCount = (mesh: HalfEdgeMesh): number => mesh.halfEdges.size / 2;
const weightsOf = (c: EdgeCurve): readonly number[] | undefined => ('weights' in c ? c.weights : undefined);
const curveCount = (mesh: HalfEdgeMesh, type: string): number =>
    new Set([...mesh.halfEdges.values()].filter((he) => he.curve.type === type).map((he) => he.curve)).size;

/** Every arc starts and ends on its own two vertices. */
function expectArcsOnTheirVertices(mesh: HalfEdgeMesh, scale: number): void {
    const seen = new Set<unknown>();
    for (const he of mesh.halfEdges.values()) {
        if (he.curve.type !== 'arc' || seen.has(he.curve) || !he.twin) continue;
        seen.add(he.curve);
        const a = he.vertex.position;
        const b = he.twin.vertex.position;
        const s = pointOnArc(he.curve, 0);
        const e = pointOnArc(he.curve, 1);
        const gap = Math.min(s.distanceTo(a) + e.distanceTo(b), s.distanceTo(b) + e.distanceTo(a));
        expect(gap).toBeLessThan(1e-9 * scale);
    }
}

/** Move the copy by `delta`, curves and all, as the gizmo does. */
function moveCopy(mesh: HalfEdgeMesh, copies: Iterable<string>, delta: Vector3): Set<string> {
    const ids = new Set(copies);
    for (const id of ids) mesh.vertices.get(id)!.position.add(delta);
    carryGeometryWithVertices(mesh, ids, new Matrix4().makeTranslation(delta.x, delta.y, delta.z));
    return ids;
}

/** The source's part of the mesh JSON: a copy must leave it byte for byte. */
function sourceJSON(mesh: HalfEdgeMesh, before: ReturnType<HalfEdgeMesh['toJSON']>): string {
    const now = mesh.toJSON();
    const keep = (was: { id: string }[], is: { id: string }[]) => {
        const ids = new Set(was.map((x) => x.id));
        return is.filter((x) => ids.has(x.id));
    };
    return JSON.stringify({
        vertices: keep(before.vertices, now.vertices),
        halfEdges: keep(before.halfEdges, now.halfEdges),
        faces: keep(before.faces, now.faces),
    });
}

function threeArcCircle(f: Frame, r: number): { mesh: HalfEdgeMesh; ids: Set<string>; face: Face } {
    const mesh = new HalfEdgeMesh();
    const vs = [0, 120, 240].map((deg) => mesh.addVertex(onCircle(f, r, deg)));
    for (let i = 0; i < 3; i++) {
        const a = i * 120;
        mesh.makeArcEdge(vs[i], vs[(i + 1) % 3], arcFromThreePoints(onCircle(f, r, a), onCircle(f, r, a + 60), onCircle(f, r, a + 120)));
    }
    return { mesh, ids: new Set(vs.map((v) => v.id)), face: [...mesh.faces.values()][0] };
}

/** A circle of two half-circle arcs (a digon face). */
function twoArcCircle(f: Frame, r: number): { mesh: HalfEdgeMesh; ids: Set<string>; face: Face } {
    const mesh = new HalfEdgeMesh();
    const v1 = mesh.addVertex(onCircle(f, r, 0));
    const v2 = mesh.addVertex(onCircle(f, r, 180));
    mesh.makeArcEdge(v1, v2, arcFromThreePoints(onCircle(f, r, 0), onCircle(f, r, 90), onCircle(f, r, 180)));
    mesh.makeArcEdge(v1, v2, arcFromThreePoints(onCircle(f, r, 180), onCircle(f, r, 270), onCircle(f, r, 360)), false, true);
    return { mesh, ids: new Set([v1.id, v2.id]), face: [...mesh.faces.values()][0] };
}

for (const f of FRAMES) {
    const scale = scaleOf(f);
    /** The fixture circle's radius: in the frame's own units, and in the world's. */
    const RL = 5;
    const R = RL * f.s;
    const normal = dir(f, 0, 0, 1);
    const away = dir(f, 1, 0.4, 0.2).multiplyScalar(30 * f.s);
    const areaDigits = 6 - Math.ceil(Math.log10(R * R));

    describe(`duplicateEntities — curved geometry (${f.name})`, () => {
        it('a circle copies as a circle with its disc', () => {
            const mesh = new HalfEdgeMesh();
            const { vertex, edge, face } = mesh.makeCircleEdge(at(f, 0, 0), R, normal);
            const before = mesh.toJSON();
            const map = mesh.duplicateEntitiesMapped(new Set([vertex.id]));
            expect(sourceJSON(mesh, before)).toBe(JSON.stringify(before));
            expect([mesh.vertices.size, edgeCount(mesh), mesh.faces.size]).toEqual([2, 2, 2]);
            expect(curveCount(mesh, 'arc')).toBe(2);

            // The maps name the copy: the inside half, the disc.
            const rim = mesh.halfEdges.get(map.halfEdges.get(edge.id)!)!;
            const disc = mesh.faces.get(map.faces.get(face.id)!)!;
            expect(rim.face).toBe(disc);
            expect(disc.outerLoop).toBe(rim);
            expect(rim.next).toBe(rim);
            expect(rim.twin!.face).toBeNull();
            expect(rim.vertex.id).toBe(map.vertices.get(vertex.id));
            // Its own curve, equal to the source's.
            const arc = rim.curve as ArcCurve;
            expect(arc).not.toBe(edge.curve);
            expect(rim.twin!.curve).toBe(arc);
            expect(arc.center.distanceTo((edge.curve as ArcCurve).center)).toBe(0);
            expect(arc.radius).toBe(R);
            expect(arc.sweepAngle).toBe(2 * Math.PI);

            moveCopy(mesh, map.vertices.values(), away);
            expect((edge.curve as ArcCurve).center.distanceTo(at(f, 0, 0))).toBe(0);
            // A moved curve is a new record (`EdgeCurveCopy.ts`): read it again.
            expect((rim.curve as ArcCurve).center.distanceTo(at(f, 0, 0).add(away))).toBeLessThan(1e-9 * scale);
            expectArcsOnTheirVertices(mesh, scale);
            expect(computeFaceSurfaceArea(mesh, disc)).toBeCloseTo(Math.PI * R * R, areaDigits);
            expect(validateMesh(mesh, undefined, { checkLoopMembership: true })).toEqual([]);
        });

        it('a three-arc circle copies as three arcs and a face on the same side', () => {
            const { mesh, ids, face } = threeArcCircle(f, RL);
            const before = mesh.toJSON();
            const map = mesh.duplicateEntitiesMapped(ids);
            expect(sourceJSON(mesh, before)).toBe(JSON.stringify(before));
            expect([mesh.vertices.size, edgeCount(mesh), mesh.faces.size]).toEqual([6, 6, 2]);
            expect(curveCount(mesh, 'arc')).toBe(6);
            const copy = mesh.faces.get(map.faces.get(face.id)!)!;
            // Each loop half-edge maps to the copy's loop half-edge, in order.
            const loop = mesh.getFaceHalfEdges(face);
            const copyLoop = mesh.getFaceHalfEdges(copy);
            expect(copyLoop.map((he) => he.id)).toEqual(
                // The copy's loop starts where the source's does.
                loop.map((he) => map.halfEdges.get(he.id)),
            );
            moveCopy(mesh, map.vertices.values(), away);
            expectArcsOnTheirVertices(mesh, scale);
            expect(computeFaceSurfaceArea(mesh, copy)).toBeCloseTo(Math.PI * R * R, areaDigits);
            expect(validateMesh(mesh, undefined, { checkLoopMembership: true, checkCoplanarFold: true })).toEqual([]);
        });

        it('a two-arc circle copies as two arcs: each edge of the digon keeps its own curve', () => {
            const { mesh, ids, face } = twoArcCircle(f, RL);
            const map = mesh.duplicateEntitiesMapped(ids);
            expect([mesh.vertices.size, edgeCount(mesh), mesh.faces.size]).toEqual([4, 4, 2]);
            expect(curveCount(mesh, 'arc')).toBe(4);
            for (const he of mesh.getFaceHalfEdges(face)) {
                const copy = mesh.halfEdges.get(map.halfEdges.get(he.id)!)!;
                const a = he.curve as ArcCurve;
                const b = copy.curve as ArcCurve;
                expect(b).not.toBe(a);
                expect(pointOnArc(b, 0.5).distanceTo(pointOnArc(a, 0.5))).toBe(0);
                expect(copy.face!.id).toBe(map.faces.get(face.id));
            }
            const copy = mesh.faces.get(map.faces.get(face.id)!)!;
            moveCopy(mesh, map.vertices.values(), away);
            expectArcsOnTheirVertices(mesh, scale);
            expect(computeFaceSurfaceArea(mesh, copy)).toBeCloseTo(Math.PI * R * R, areaDigits);
            expect(validateMesh(mesh, undefined, { checkLoopMembership: true })).toEqual([]);
        });

        it('a half-disc (an arc and its chord) copies as a half-disc', () => {
            const mesh = new HalfEdgeMesh();
            const v1 = mesh.addVertex(onCircle(f, RL, 0));
            const v2 = mesh.addVertex(onCircle(f, RL, 180));
            mesh.makeArcEdge(v1, v2, arcFromThreePoints(onCircle(f, RL, 0), onCircle(f, RL, 90), onCircle(f, RL, 180)));
            mesh.makeFaceEdge(v2, v1, false, true);
            expect(mesh.faces.size).toBe(1);
            const face = [...mesh.faces.values()][0];
            const map = mesh.duplicateEntitiesMapped(new Set([v1.id, v2.id]));
            expect([edgeCount(mesh), mesh.faces.size]).toEqual([4, 2]);
            expect(curveCount(mesh, 'arc')).toBe(2);
            const copy = mesh.faces.get(map.faces.get(face.id)!)!;
            expect(mesh.getFaceHalfEdges(copy).map((he) => he.curve.type).sort()).toEqual(['arc', 'line']);
            moveCopy(mesh, map.vertices.values(), away);
            expect(computeFaceSurfaceArea(mesh, copy)).toBeCloseTo((Math.PI * R * R) / 2, areaDigits);
            expect(validateMesh(mesh, undefined, { checkLoopMembership: true })).toEqual([]);
        });

        it('a whole cylinder copies as a closed solid with its ruled wall on its own rails', () => {
            const H = 3 * f.s;
            const { mesh, wall } = buildMonogonSolid({ center: at(f, 0, 0), axis: normal, radius: R, height: H });
            expect(validateMesh(mesh, '+1', { expectClosed: true })).toEqual([]);
            const volume = Math.PI * R * R * H;
            const before = mesh.toJSON();
            const map = mesh.duplicateEntitiesMapped(new Set(mesh.vertices.keys()));
            expect(sourceJSON(mesh, before)).toBe(JSON.stringify(before));
            expect([mesh.vertices.size, edgeCount(mesh), mesh.faces.size]).toEqual([4, 6, 6]);
            expect(curveCount(mesh, 'arc')).toBe(4);

            const wallCopy = mesh.faces.get(map.faces.get(wall.id)!)!;
            expect(wallCopy.surface.kind).toBe('ruled');
            if (!hasRails(wallCopy.surface) || !hasRails(wall.surface)) throw new Error('no rails');
            expect(wallCopy.surface.railA.id).toBe(map.halfEdges.get(wall.surface.railA.id));
            expect(wallCopy.surface.railB.id).toBe(map.halfEdges.get(wall.surface.railB.id));
            expect(wallCopy.surface.railA.face).toBe(wallCopy);

            moveCopy(mesh, map.vertices.values(), away);
            expectArcsOnTheirVertices(mesh, scale);
            expect(validateMesh(mesh, '+1', { expectClosed: true, checkLoopMembership: true })).toEqual([]);
            // Two cylinders. The measure is of the tessellated soup.
            const got = computeSignedVolume(mesh);
            expect(got).toBeLessThanOrEqual(2 * volume * (1 + 1e-9));
            expect(got).toBeGreaterThan(2 * volume * 0.99);
        });

        it('a cylinder\'s cap copies as a free disc; the wall and the seam stay behind', () => {
            const H = 3 * f.s;
            const { mesh } = buildMonogonSolid({ center: at(f, 0, 0), axis: normal, radius: R, height: H });
            const heightOf = (p: Vector3): number => p.clone().sub(at(f, 0, 0)).dot(normal);
            const top = [...mesh.faces.values()].find((face) =>
                face.surface.kind !== 'ruled' && heightOf(mesh.getFaceVertices(face)[0].position) > H / 2)!;
            const rimVertex = mesh.getFaceVertices(top)[0];
            const map = mesh.duplicateEntitiesMapped(new Set([rimVertex.id]));
            expect([mesh.vertices.size, edgeCount(mesh), mesh.faces.size]).toEqual([3, 4, 4]);
            expect([...map.faces.keys()]).toEqual([top.id]);
            const disc = mesh.faces.get(map.faces.get(top.id)!)!;
            // The disc faces the way the cap does: its rim runs the same way.
            expect((disc.outerLoop!.curve as ArcCurve).normal.dot((top.outerLoop!.curve as ArcCurve).normal)).toBeCloseTo(1, 12);
            expect(disc.outerLoop!.id).toBe(map.halfEdges.get(top.outerLoop!.id));
            moveCopy(mesh, map.vertices.values(), normal.clone().multiplyScalar(2 * f.s));
            expectArcsOnTheirVertices(mesh, scale);
            expect(computeFaceSurfaceArea(mesh, disc)).toBeCloseTo(Math.PI * R * R, areaDigits);
            expect(validateMesh(mesh, undefined, { checkLoopMembership: true })).toEqual([]);
        });

        it('a cylinder built on a two-arc circle copies with both bands ruled', () => {
            const { mesh, face } = twoArcCircle(f, RL);
            const bottom = face.outerLoop!.twin!;
            mesh.extrudeFace(face, -3 * f.s);
            closeBottomFromNullFaceLoop(mesh, bottom);
            expect(validateMesh(mesh, '+1', { expectClosed: true })).toEqual([]);
            const [v, e, n] = [mesh.vertices.size, edgeCount(mesh), mesh.faces.size];
            const kinds = (): string[] => [...mesh.faces.values()].map((x) => x.surface.kind).sort();
            const kindsBefore = kinds();
            const map = mesh.duplicateEntitiesMapped(new Set(mesh.vertices.keys()));
            expect([mesh.vertices.size, edgeCount(mesh), mesh.faces.size]).toEqual([2 * v, 2 * e, 2 * n]);
            expect(kinds()).toEqual([...kindsBefore, ...kindsBefore].sort());
            moveCopy(mesh, map.vertices.values(), away);
            expectArcsOnTheirVertices(mesh, scale);
            expect(validateMesh(mesh, '+1', { expectClosed: true, checkLoopMembership: true })).toEqual([]);
        });

        it('Bézier edges of every kind copy with control points of their own', () => {
            const mesh = new HalfEdgeMesh();
            const p = [at(f, 0, 0), at(f, 1, 2), at(f, 3, 2), at(f, 4, 0)];
            const pair = (): [ReturnType<HalfEdgeMesh['addVertex']>, ReturnType<HalfEdgeMesh['addVertex']>] =>
                [mesh.addVertex(p[0].clone()), mesh.addVertex(p[3].clone())];
            const controls = (): [Vector3, Vector3, Vector3, Vector3] => [p[0].clone(), p[1].clone(), p[2].clone(), p[3].clone()];
            const made: HalfEdge[] = [];
            let [a, b] = pair();
            made.push(mesh.makeBezierEdge(a, b, { type: 'bezier-cubic', controls: controls() }));
            [a, b] = pair();
            made.push(mesh.makeRationalBezierEdge(a, b, { type: 'rational-bezier-cubic', controls: controls(), weights: [1, 0.5, 2, 1] }));
            [a, b] = pair();
            made.push(mesh.makeBezierGeneralEdge(a, b, { type: 'bezier-general', controls: [...controls(), at(f, 5, 1)].slice(0, 4) }));
            [a, b] = pair();
            made.push(mesh.makeRationalBezierGeneralEdge(a, b, {
                type: 'rational-bezier-general', controls: controls(), weights: [1, 2, 0.5, 1],
            }));
            const before = mesh.toJSON();
            const map = mesh.duplicateEntitiesMapped(new Set(mesh.vertices.keys()));
            expect(edgeCount(mesh)).toBe(8);
            const delta = dir(f, 0, 0, 1).multiplyScalar(7 * f.s);
            moveCopy(mesh, map.vertices.values(), delta);
            // The sources did not move.
            expect(sourceJSON(mesh, before)).toBe(JSON.stringify(before));
            for (const he of made) {
                const copy = mesh.halfEdges.get(map.halfEdges.get(he.id)!)!;
                expect(copy.curve.type).toBe(he.curve.type);
                expect(copy.curve).not.toBe(he.curve);
                expect(copy.twin!.curve).toBe(copy.curve);
                const from = (he.curve as BezierCurve).controls;
                const to = (copy.curve as BezierCurve).controls;
                expect(to.length).toBe(from.length);
                for (let i = 0; i < from.length; i++) {
                    expect(to[i].distanceTo(from[i].clone().add(delta))).toBeLessThan(1e-9 * scale);
                }
                expect(weightsOf(copy.curve)).toEqual(weightsOf(he.curve));
                // A free wire, as its source is (ADR-109 phase 4: detached).
                expect(isDetachedWire(he)).toBe(true);
                expect(isDetachedWire(copy)).toBe(true);
            }
            expect(validateMesh(mesh)).toEqual([]);
        });

        it('a circle imprinted in a face copies with the face: a hole and its disc', () => {
            const mesh = new HalfEdgeMesh();
            const corners = [[-8, -6], [8, -6], [8, 6], [-8, 6]].map(([x, y]) => mesh.addVertex(at(f, x, y)));
            for (let i = 0; i < 4; i++) mesh.makeFaceEdge(corners[i], corners[(i + 1) % 4]);
            const sheet = [...mesh.faces.values()][0];
            const r = 2 * f.s;
            const arc: ArcCurve = arcFromThreePoints(onCircle(f, 2, 0), onCircle(f, 2, 120), onCircle(f, 2, 240));
            arc.sweepAngle = 2 * Math.PI * Math.sign(arc.sweepAngle);
            const { disc, vertex } = mesh.imprintMonogon(sheet, pointOnArc(arc, 0), arc, { kind: 'planar' });
            expect(validateMesh(mesh)).toEqual([]);

            // The outline alone: the face, with no hole (the ring is not in the set).
            const outline = mesh.clone();
            const outlineMap = outline.duplicateEntitiesMapped(new Set(corners.map((v) => v.id)));
            expect([edgeCount(outline), outline.faces.size]).toEqual([9, 3]);
            expect(outline.faces.get(outlineMap.faces.get(sheet.id)!)!.innerLoops).toHaveLength(0);

            // The outline and the ring: the face with its hole, and the disc in it.
            const map = mesh.duplicateEntitiesMapped(new Set([...corners.map((v) => v.id), vertex.id]));
            expect([mesh.vertices.size, edgeCount(mesh), mesh.faces.size]).toEqual([10, 10, 4]);
            const sheetCopy = mesh.faces.get(map.faces.get(sheet.id)!)!;
            const discCopy = mesh.faces.get(map.faces.get(disc.id)!)!;
            expect(sheetCopy.innerLoops).toHaveLength(1);
            expect(sheetCopy.innerLoops[0].twin!.face).toBe(discCopy);
            expect(sheetCopy.innerLoops[0].id).toBe(map.halfEdges.get(sheet.innerLoops[0].id));
            expect(sheetCopy.surface.kind).toBe(sheet.surface.kind);
            moveCopy(mesh, map.vertices.values(), away);
            expectArcsOnTheirVertices(mesh, scale);
            expect(computeFaceSurfaceArea(mesh, discCopy)).toBeCloseTo(Math.PI * r * r, areaDigits);
            expect(computeFaceSurfaceArea(mesh, sheetCopy)).toBeCloseTo(16 * 12 * f.s * f.s - Math.PI * r * r, areaDigits - 1);
            expect(validateMesh(mesh, undefined, { checkLoopMembership: true })).toEqual([]);
        });

        it('control: a wire lying in a face copies as a wire lying in the copy, or is left out, by its own vertices', () => {
            const mesh = new HalfEdgeMesh();
            const corners = [[0, 0], [8, 0], [8, 6], [0, 6]].map(([x, y]) => mesh.addVertex(at(f, x, y, 1)));
            for (let i = 0; i < 4; i++) mesh.makeFaceEdge(corners[i], corners[(i + 1) % 4]);
            const face = [...mesh.faces.values()][0];
            const tip = mesh.addVertex(at(f, 3, 2, 1));
            const slit = mesh.makeFaceEdge(corners[0], tip);
            expect(mesh.faces.size).toBe(1);
            // ADR-109 phase 4: the slit is a wire in the rings, in no face loop.
            expect(mesh.getFaceHalfEdges(face)).toHaveLength(4);
            expect(faceOfWire(mesh, slit)).toBe(face);
            expect(validateMesh(mesh, undefined, { checkLoopMembership: true })).toEqual([]);

            const without = mesh.clone();
            const withoutMap = without.duplicateEntitiesMapped(new Set(corners.map((v) => v.id)));
            const bare = without.faces.get(withoutMap.faces.get(face.id)!)!;
            expect(without.getFaceHalfEdges(bare)).toHaveLength(4);
            expect(validateMesh(without, undefined, { checkLoopMembership: true })).toEqual([]);

            const map = mesh.duplicateEntitiesMapped(new Set(mesh.vertices.keys()));
            const copy = mesh.faces.get(map.faces.get(face.id)!)!;
            expect(mesh.getFaceHalfEdges(copy)).toHaveLength(4);
            const slitCopy = mesh.halfEdges.get(map.halfEdges.get(slit.id)!)!;
            expect(isDetachedWire(slitCopy)).toBe(true);
            expect(faceOfWire(mesh, slitCopy)).toBe(copy);
            moveCopy(mesh, map.vertices.values(), away);
            expect(validateMesh(mesh, undefined, { checkLoopMembership: true })).toEqual([]);
        });

        it('an island left without its bridge becomes a hole of the copy', () => {
            // A stem of two segments from a sheet's corner, then a
            // rectangle closed on its tip (legacy route): one face runs
            // round the outline, down the stem and round the rectangle.
            const mesh = new HalfEdgeMesh();
            const weld = (x: number, y: number) => {
                const p = at(f, x, y, 1);
                return mesh.findVertexAt(p, 1e-6 * scale) ?? mesh.addVertex(p);
            };
            const draw = (a: number[], b: number[]) => sketchDrawSegment(mesh, weld(a[0], a[1]), weld(b[0], b[1]));
            const ring = [[0, 0], [8, 0], [8, 6], [0, 6]];
            for (let k = 0; k < 4; k++) draw(ring[k], ring[(k + 1) % 4]);
            draw([0, 0], [2, 1]);
            draw([2, 1], [4, 2]);
            const rect = [[4, 2], [6, 2], [6, 4], [4, 4]];
            for (let k = 0; k < 4; k++) draw(rect[k], rect[(k + 1) % 4]);
            expect(mesh.faces.size).toBe(2);
            expect(validateMesh(mesh)).toEqual([]);

            const elbow = weld(2, 1);
            const ids = new Set([...mesh.vertices.keys()].filter((id) => id !== elbow.id));
            const map = mesh.duplicateEntitiesMapped(ids);
            expect(map.faces.size).toBe(2);
            const copies = [...map.faces.values()].map((id) => mesh.faces.get(id)!);
            const host = copies.find((c) => c.innerLoops.length === 1)!;
            const island = copies.find((c) => c !== host)!;
            expect(host).toBeDefined();
            expect(host.innerLoops[0].twin!.face).toBe(island);
            expect(mesh.getFaceHalfEdges(host)).toHaveLength(4);
            moveCopy(mesh, map.vertices.values(), away);
            expect(computeFaceSurfaceArea(mesh, host)).toBeCloseTo((48 - 4) * f.s * f.s, areaDigits);
            expect(validateMesh(mesh, undefined, { checkLoopMembership: true })).toEqual([]);
        });

        it('color, kind, soft edges and plotted points are the copy\'s too', () => {
            const mesh = new HalfEdgeMesh();
            const vs = [[0, 0], [4, 0], [4, 3], [0, 3]].map(([x, y]) => mesh.addVertex(at(f, x, y)));
            for (let i = 0; i < 4; i++) mesh.makeFaceEdge(vs[i], vs[(i + 1) % 4]);
            const fold = mesh.makeFaceEdge(vs[0], vs[2]);
            fold.isSoft = true;
            fold.twin!.isSoft = true;
            const [a, b] = [...mesh.faces.values()];
            a.color = '#c0392b';
            b.semanticType = 'roof';
            b.kind = 'interior';
            const point = mesh.addVertex(at(f, 9, 9), { point: true });
            const map = mesh.duplicateEntitiesMapped(new Set(mesh.vertices.keys()));
            expect(mesh.faces.size).toBe(4);
            expect(mesh.faces.get(map.faces.get(a.id)!)!.color).toBe('#c0392b');
            const bCopy = mesh.faces.get(map.faces.get(b.id)!)!;
            expect([bCopy.semanticType, bCopy.kind]).toEqual(['roof', 'interior']);
            const foldCopy = mesh.halfEdges.get(map.halfEdges.get(fold.id)!)!;
            expect([foldCopy.isSoft, foldCopy.twin!.isSoft]).toEqual([true, true]);
            expect(mesh.vertices.get(map.vertices.get(point.id)!)!.isPoint).toBe(true);
            expect(mesh.vertices.get(map.vertices.get(vs[0].id)!)!.isPoint).toBeUndefined();
        });
    });

    describe(`duplicateEntities — trims and patches on a curved wall (${f.name})`, () => {
        beforeAll(async () => { await loadDevelopedArcEvaluator(); });

        const H = 8 * f.s;
        const decalled = () => {
            const { mesh, wall } = buildMonogonSolid({ center: at(f, 0, 0), axis: normal, radius: R, height: H });
            const res = imprintDevelopedCircle(mesh, wall, [0.4, 0.5], 1.2 * f.s);
            return { mesh, wall: mesh.faces.get(wall.id)!, disc: res.disc, rim: res.disc.outerLoop! };
        };

        it('a wall copied with its decal: the trim and the patch name the copied wall', () => {
            const { mesh, wall, disc, rim } = decalled();
            expect(validateMesh(mesh, '+1', { expectClosed: true })).toEqual([]);
            const before = mesh.toJSON();
            const map = mesh.duplicateEntitiesMapped(new Set(mesh.vertices.keys()));
            expect(sourceJSON(mesh, before)).toBe(JSON.stringify(before));
            const wallCopy = mesh.faces.get(map.faces.get(wall.id)!)!;
            const discCopy = mesh.faces.get(map.faces.get(disc.id)!)!;
            const trim = mesh.halfEdges.get(map.halfEdges.get(rim.id)!)!.curve as SurfaceTrim;
            expect(trim).not.toBe(rim.curve);
            expect(trim.hostFaceId).toBe(wallCopy.id);
            expect(surfaceTrimHostCache(trim)).toBe(wallCopy);
            expect((rim.curve as SurfaceTrim).hostFaceId).toBe(wall.id);
            expect(discCopy.surface).toEqual({ ...disc.surface, hostFaceId: wallCopy.id });
            expect(wallCopy.innerLoops).toHaveLength(1);

            moveCopy(mesh, map.vertices.values(), away);
            expect(validateMesh(mesh, '+1', { expectClosed: true, checkLoopMembership: true })).toEqual([]);
            // The decal went with its wall: the copied disc is as large as the source's.
            expect(computeFaceSurfaceArea(mesh, discCopy)).toBeCloseTo(computeFaceSurfaceArea(mesh, disc), areaDigits);
        });

        it('a decal copied WITHOUT its wall is the piece of the wall it covers: a trimmed-rail disc its rim lies on', () => {
            const { mesh, disc, rim } = decalled();
            const [v, e, n] = [mesh.vertices.size, edgeCount(mesh), mesh.faces.size];
            const map = mesh.duplicateEntitiesMapped(new Set([rim.vertex.id]));
            expect([mesh.vertices.size, edgeCount(mesh), mesh.faces.size]).toEqual([v + 1, e + 1, n + 1]);
            const copy = mesh.faces.get(map.faces.get(disc.id)!)!;
            expect(copy.surface.kind).toBe('trimmed-rail');
            const trim = mesh.halfEdges.get(map.halfEdges.get(rim.id)!)!.curve as SurfaceTrim;
            expect(trim.type).toBe('surface-trim');
            expect(trim.hostFaceId).toBe(copy.id);
            expect(trim.uvCurve).toEqual((rim.curve as SurfaceTrim).uvCurve);
            // Exact: the copied disc is as large as the source's, and stays so moved and reloaded.
            const area = computeFaceSurfaceArea(mesh, disc);
            expect(computeFaceSurfaceArea(mesh, copy)).toBeCloseTo(area, areaDigits);
            moveCopy(mesh, map.vertices.values(), away);
            expect(validateMesh(mesh, undefined, { checkLoopMembership: true })).toEqual([]);
            expect(computeFaceSurfaceArea(mesh, copy)).toBeCloseTo(area, areaDigits);
            const loaded = new HalfEdgeMesh();
            loaded.fromJSON(JSON.parse(JSON.stringify(mesh.toJSON())));
            expect(validateMesh(loaded, undefined, { checkLoopMembership: true })).toEqual([]);
            expect(computeFaceSurfaceArea(loaded, loaded.faces.get(copy.id)!)).toBeCloseTo(area, areaDigits);
        });

        it('an Offset bump\'s cap copied WITHOUT its wall is the piece of the offset surface it covers, out and in', () => {
            for (const d of [0.8 * f.s, -0.6 * f.s]) {
                const { mesh, disc } = decalled();
                const out: { topFace?: Face } = {};
                mesh.extrudeFace(disc, d, out);
                const cap = out.topFace!;
                expect(cap.surface).toMatchObject({ kind: 'host-patch', offset: d });
                const capRim = cap.outerLoop!;
                const area = computeFaceSurfaceArea(mesh, cap);
                const map = mesh.duplicateEntitiesMapped(new Set([capRim.vertex.id]));
                expect(map.faces.size).toBe(1);
                const copy = mesh.faces.get(map.faces.get(cap.id)!)!;
                expect(copy.surface.kind).toBe('trimmed-rail');
                // The lifted circle is a rim by value on the wall's
                // surface, closed as two edges (rule 38), in the copy's
                // loop as the source's runs.
                const vCopy = mesh.vertices.get(map.vertices.get(capRim.vertex.id)!)!;
                const loop = mesh.getFaceHalfEdges(copy);
                expect(loop.map((h) => h.curve.type)).toEqual(['trim-rim', 'trim-rim']);
                expect(map.addedVertices).toHaveLength(1);
                const first = loop.find((h) => h.twin!.vertex === vCopy)!;
                const src = sampleHalfEdgeUniform(capRim, 17);
                const cp = [...sampleHalfEdgeUniform(first, 9), ...sampleHalfEdgeUniform(first.next!, 9).slice(1)];
                for (let i = 0; i < src.length; i++) expect(cp[i].distanceTo(src[i])).toBeLessThan(1e-9 * H);
                expect(computeFaceSurfaceArea(mesh, copy)).toBeCloseTo(area, areaDigits);
                moveCopy(mesh, [...map.vertices.values(), ...map.addedVertices], away);
                expect(validateMesh(mesh, undefined, { checkLoopMembership: true })).toEqual([]);
                expect(computeFaceSurfaceArea(mesh, copy)).toBeCloseTo(area, areaDigits);
                const loaded = new HalfEdgeMesh();
                loaded.fromJSON(JSON.parse(JSON.stringify(mesh.toJSON())));
                expect(validateMesh(loaded, undefined, { checkLoopMembership: true })).toEqual([]);
                expect(computeFaceSurfaceArea(loaded, loaded.faces.get(copy.id)!)).toBeCloseTo(area, areaDigits);
            }
        });

        it('an Offset bump copied WITHOUT its wall is its cap and side wall, the base rim a curve on the wall by value', () => {
            for (const d of [0.8 * f.s, -0.6 * f.s]) {
                const { mesh, disc, rim } = decalled();
                const out: { topFace?: Face } = {};
                mesh.extrudeFace(disc, d, out);
                const cap = out.topFace!;
                const side = cap.outerLoop!.twin!.face!;
                const areas = [computeFaceSurfaceArea(mesh, cap), computeFaceSurfaceArea(mesh, side)];
                const map = mesh.duplicateEntitiesMapped(new Set([rim.vertex.id, cap.outerLoop!.vertex.id]));
                expect(map.faces.size).toBe(2);
                expect(map.addedVertices).toHaveLength(2);
                const capCopy = mesh.faces.get(map.faces.get(cap.id)!)!;
                const sideCopy = mesh.faces.get(map.faces.get(side.id)!)!;
                expect([capCopy.surface.kind, sideCopy.surface.kind]).toEqual(['trimmed-rail', 'trimmed-rail']);
                // The base rim, on the side wall's copy, runs where the source's does.
                const base = mesh.getFaceHalfEdges(sideCopy).filter((h) => h.curve.type === 'trim-rim' && (h.curve as RailTrimRim).offset === 0);
                expect(base).toHaveLength(2);
                const srcRim = sampleHalfEdgeUniform(rim, 33);
                for (const h of base) {
                    for (const p of sampleHalfEdgeUniform(h, 9)) {
                        expect(Math.min(...srcRim.map((q) => q.distanceTo(p)))).toBeLessThan(0.2 * f.s);
                        expect(Math.abs(p.clone().sub(at(f, 0, 0)).projectOnPlane(normal).length() - R)).toBeLessThan(1e-9 * H);
                    }
                }
                expect(computeFaceSurfaceArea(mesh, capCopy)).toBeCloseTo(areas[0], areaDigits);
                expect(computeFaceSurfaceArea(mesh, sideCopy)).toBeCloseTo(areas[1], areaDigits);
                moveCopy(mesh, [...map.vertices.values(), ...map.addedVertices], away);
                expect(validateMesh(mesh, undefined, { checkLoopMembership: true })).toEqual([]);
                expect(computeFaceSurfaceArea(mesh, sideCopy)).toBeCloseTo(areas[1], areaDigits);
            }
        });

        it('a trim drawn on an Offset bump\'s side wall (rails that are trims) copied without the wall is a curve on it by value', () => {
            const { mesh, disc } = decalled();
            const out: { topFace?: Face } = {};
            mesh.extrudeFace(disc, 0.8 * f.s, out);
            const side = out.topFace!.outerLoop!.twin!.face!;
            const rails = developedArcImplOrNull()!.trimRim.railsOfFace(side)!;
            const a = mesh.addVertex(railPairPoint(rails, 0.2, 0.5));
            const b = mesh.addVertex(railPairPoint(rails, 0.4, 0.5));
            const he = mesh.makeFaceEdge(a, b, true);
            expect(retagEdgeAsSurfaceTrim(mesh, he, side)).toBe(true);
            const map = mesh.duplicateEntitiesMapped(new Set([a.id, b.id]));
            const lone = mesh.halfEdges.get(map.halfEdges.get(he.id)!)!;
            expect(lone.curve.type).toBe('trim-rim');
            const src = sampleHalfEdgeUniform(he, 9);
            const cp = sampleHalfEdgeUniform(lone, 9);
            for (let i = 0; i < src.length; i++) expect(cp[i].distanceTo(src[i])).toBeLessThan(1e-9 * H);
            moveCopy(mesh, map.vertices.values(), away);
            expect(validateMesh(mesh, undefined, { checkLoopMembership: true })).toEqual([]);
        });

        /** A window drawn on the wall: four trims and rulings, and its `host-patch` pane. */
        const windowed = () => {
            const { mesh, wall } = buildMonogonSolid({ center: at(f, 0, 0), axis: normal, radius: R, height: H });
            const corners = [[0.3, 0.3], [0.45, 0.3], [0.45, 0.7], [0.3, 0.7]].map(([u, v]) => mesh.addVertex(surfaceAt(wall, u, v)));
            const before = new Set(mesh.faces.keys());
            for (let i = 0; i < 4; i++) {
                for (const he of sketchDrawSegment(mesh, corners[i], corners[(i + 1) % 4])) {
                    retagEdgeAsSurfaceTrim(mesh, he, mesh.faces.get(wall.id)!);
                }
            }
            const pane = [...mesh.faces.values()].find((face) => !before.has(face.id))!;
            const host = mesh.faces.get(wall.id)!;
            expect([...tagWindowPanesAsHostPatch(mesh, host, [pane]).values()]).toEqual(['host-patch']);
            expect(validateMesh(mesh, '+1', { expectClosed: true })).toEqual([]);
            return { mesh, wall: host, pane, corners };
        };

        it('a wall copied with its window: the pane is a patch on the copied wall', () => {
            const { mesh, wall, pane } = windowed();
            const map = mesh.duplicateEntitiesMapped(new Set(mesh.vertices.keys()));
            const wallCopy = mesh.faces.get(map.faces.get(wall.id)!)!;
            const paneCopy = mesh.faces.get(map.faces.get(pane.id)!)!;
            expect(paneCopy.surface).toEqual({ kind: 'host-patch', hostFaceId: wallCopy.id, offset: 0 });
            expect(wallCopy.innerLoops).toHaveLength(1);
            expect(wallCopy.innerLoops[0].twin!.face).toBe(paneCopy);
            for (const he of mesh.getFaceHalfEdges(paneCopy)) {
                if (he.curve.type === 'surface-trim') expect(he.curve.hostFaceId).toBe(wallCopy.id);
            }
            moveCopy(mesh, map.vertices.values(), away);
            expect(validateMesh(mesh, '+1', { expectClosed: true, checkLoopMembership: true })).toEqual([]);
            expect(computeFaceSurfaceArea(mesh, paneCopy)).toBeCloseTo(computeFaceSurfaceArea(mesh, pane), areaDigits);
        });

        it('a window pane copied WITHOUT its wall is the piece of the wall it covers: a trimmed-rail pane its trims lie on', () => {
            const { mesh, pane, corners } = windowed();
            const map = mesh.duplicateEntitiesMapped(new Set(corners.map((v) => v.id)));
            expect(map.faces.size).toBe(1);
            const copy = mesh.faces.get(map.faces.get(pane.id)!)!;
            expect(copy.surface.kind).toBe('trimmed-rail');
            const loop = mesh.getFaceHalfEdges(copy);
            expect(loop.map((he) => he.curve.type).sort()).toEqual(['line', 'line', 'surface-trim', 'surface-trim']);
            for (const he of loop) if (he.curve.type === 'surface-trim') expect(he.curve.hostFaceId).toBe(copy.id);
            // The source keeps its trims and its patch.
            expect(pane.surface.kind).toBe('host-patch');
            expect(mesh.getFaceHalfEdges(pane).filter((he) => he.curve.type === 'surface-trim')).toHaveLength(2);
            const area = computeFaceSurfaceArea(mesh, pane);
            expect(computeFaceSurfaceArea(mesh, copy)).toBeCloseTo(area, areaDigits);
            moveCopy(mesh, map.vertices.values(), away);
            // The cylinder and a free curved pane: not one closed solid any more.
            expect(validateMesh(mesh, undefined, { checkLoopMembership: true })).toEqual([]);
            expect(computeFaceSurfaceArea(mesh, copy)).toBeCloseTo(area, areaDigits);
        });

        it('an open trim copied without its wall is a curve on the wall by value; copied with it, a trim on the copy', () => {
            const build = () => {
                const { mesh, wall } = buildMonogonSolid({ center: at(f, 0, 0), axis: normal, radius: R, height: H });
                const onWall = (deg: number, z: number): Vector3 =>
                    at(f, 5 * Math.cos((deg * Math.PI) / 180), 5 * Math.sin((deg * Math.PI) / 180), z);
                const a = mesh.addVertex(onWall(100, 4));
                const b = mesh.addVertex(onWall(150, 4));
                const he = mesh.makeFaceEdge(a, b, true);
                expect(retagEdgeAsSurfaceTrim(mesh, he, wall)).toBe(true);
                return { mesh, wall, a, b, he };
            };
            const alone = build();
            const aloneMap = alone.mesh.duplicateEntitiesMapped(new Set([alone.a.id, alone.b.id]));
            const lone = alone.mesh.halfEdges.get(aloneMap.halfEdges.get(alone.he.id)!)!;
            // A curve on the wall's surface by value, not the chord: its
            // samples are the source's.
            expect(lone.curve.type).toBe('trim-rim');
            const src = sampleHalfEdgeUniform(alone.he, 9);
            const cp = sampleHalfEdgeUniform(lone, 9);
            for (let i = 0; i < src.length; i++) expect(cp[i].distanceTo(src[i])).toBeLessThan(1e-9 * H);
            expect(alone.he.curve.type).toBe('surface-trim');
            moveCopy(alone.mesh, aloneMap.vertices.values(), away);
            expect(validateMesh(alone.mesh, undefined, { checkLoopMembership: true })).toEqual([]);

            const whole = build();
            const map = whole.mesh.duplicateEntitiesMapped(new Set(whole.mesh.vertices.keys()));
            const trim = whole.mesh.halfEdges.get(map.halfEdges.get(whole.he.id)!)!.curve as SurfaceTrim;
            expect(trim.type).toBe('surface-trim');
            expect(trim.hostFaceId).toBe(map.faces.get(whole.wall.id));
            expect(trim.uvCurve).toEqual((whole.he.curve as SurfaceTrim).uvCurve);
        });
    });
}

describe('duplicateEntities — a source it cannot read', () => {
    it('throws on a vertex rotation that does not close, with the mesh as it was', () => {
        const mesh = new HalfEdgeMesh();
        const vs = [[0, 0], [4, 0], [4, 3], [0, 3]].map(([x, y]) => mesh.addVertex(new Vector3(x, y, 0)));
        const edges = vs.map((v, i) => mesh.makeFaceEdge(v, vs[(i + 1) % 4]));
        // Corrupt the rotation at vs[1]: the edge on to vs[2] now turns onto
        // itself (in the stored ring too, which the copy reads).
        edges[1].twin!.next = edges[1];
        writeRingFromThreading([edges[1].twin!]);
        const before = JSON.stringify(mesh.toJSON());
        expect(() => mesh.duplicateEntitiesMapped(new Set([vs[0].id, vs[1].id])).vertices).toThrow(/rotation of the source does not close/);
        expect(JSON.stringify(mesh.toJSON())).toBe(before);
    });
});

