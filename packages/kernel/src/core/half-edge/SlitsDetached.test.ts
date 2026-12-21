/**
 * ADR-109 phase 4 — slits and bridges are detached wires; ADR-058 Path Y is
 * retired.
 *
 * A wire drawn in a face from one of its corners (a slit), or joining its
 * outline to an island inside it (a bridge), has no face on either side and
 * is in no `.next` chain: it is in both vertex rings, and its place in the
 * ring at the face's vertex says which face it lies in (`FaceRegion.ts`).
 * The face's loops are its boundary in the data.
 *
 * These are the user-visible results the ADR-058 suites pinned (the
 * hygiene regressions of the 2026-07-25 review, the phase 3–6
 * suites), re-asserted on the new representation, in three frames:
 *
 * - a slit is a wire lying in its face; the face's outline is its four
 *   corners;
 * - a slit on a cuboid's ruled wall leaves the wall's rails alone, and a
 *   real cut across a rail still downgrades it;
 * - a free sheet carrying a slit or a slit chain reverses, and back;
 * - two faces each with a slit merge into one face with both slits in it;
 * - a chord from a slit's tip to a corner divides the face, the slit
 *   becoming boundary, a bystander slit staying a wire in the part it lies
 *   in, with no fallback warning;
 * - a hole goes to the part of a split that contains it;
 * - a bridge leaves its island an inner loop, and `H` skips that loop
 *   (decision 2026-10-04), so `V − E + F − H` is what it was while the
 *   bridge was threaded.
 *
 * And the three issues Path Y was written to close, one block each:
 *
 * - a line from a vertex carrying a wire, lying in a prism's base,
 *   to a corner of the base (the wire along the new line, across it, and
 *   no wire) leaves every face of the prism its own loop;
 * - arcs drawn over one another make a face of every region they
 *   enclose (`V − E + F = C`, the number of separate drawings, with no
 *   hole and nothing left over);
 * - drawing the same thing again gives the same faces (the arc
 *   drawing, and a diagonal across a face carrying a slit, ten times
 *   each), and a face's corners are each listed once.
 */
import { describe, it, expect } from 'vitest';
import { Matrix4, Vector3 } from '../math/linear';
import { HalfEdgeMesh } from './HalfEdgeMesh';
import type { HalfEdge, Vertex } from './HalfEdgeMesh';
import { addCuboidShell } from './CuboidBuilder';
import { validateMesh, computeEulerPoincareCounts } from './MeshValidator';
import { collectVertexRing, isDetachedWire } from './VertexRing';
import type { ArcCurve } from './EdgeCurve';
import { readSolidFilletEdge } from './SolidEdgeFillet';
import { eraseEdges } from '../controller/EraseController';
import { bakeRigidTransform } from '../scene/bakeRigidTransform';
import { faceOfWire, outerRegionCycle, effectiveH } from './FaceRegion.testutil';
import { addPolygonPrismShell } from './CuboidBuilder';
import { arcFromThreePoints } from '../math/ArcMath';
import { sampleHalfEdgeUniform } from './EdgeTessellation';
import { sketchDrawSegment } from '../arrangement/ArrangementFaceSync';
import { splitEdgesByCutter } from './MeshEdgeSplit';

interface Frame { name: string; m: Matrix4; scale: number }

const FRAMES: Frame[] = [
    { name: 'axis-aligned', m: new Matrix4(), scale: 1 },
    {
        name: 'skew-rotated, off origin',
        m: new Matrix4().makeTranslation(13.75, -6.25, 4.5)
            .multiply(new Matrix4().makeRotationAxis(new Vector3(0.31, -0.52, 0.79).normalize(), 0.83)),
        scale: 1,
    },
    {
        name: 'building scale, tilted, off origin',
        m: new Matrix4().makeTranslation(1375, -625, 450)
            .multiply(new Matrix4().makeRotationAxis(new Vector3(-0.4, 0.7, 0.3).normalize(), 1.21))
            .multiply(new Matrix4().makeScale(40, 40, 40)),
        scale: 40,
    },
];

const STRICT = { checkLoopMembership: true, checkFaceLiveness: true, checkCoplanarFold: true } as const;

for (const frame of FRAMES) {
    describe(`ADR-109 phase 4 — slits are detached wires (${frame.name})`, () => {
        const P = (x: number, y: number, z = 0) => new Vector3(x, y, z).applyMatrix4(frame.m);
        const tol = 1e-6 * frame.scale;
        const vtx = (mesh: HalfEdgeMesh, x: number, y: number, z = 0): Vertex =>
            mesh.findVertexAt(P(x, y, z), tol) ?? mesh.addVertex(P(x, y, z));
        const edge = (mesh: HalfEdgeMesh, a: Vertex, b: Vertex): HalfEdge =>
            mesh.findHalfEdge(a, b) ?? mesh.findHalfEdge(b, a)!.twin!;
        /** A free square sheet, `size` on a side, counter-clockwise in the frame. */
        const sheet = (mesh: HalfEdgeMesh, size = 4) => {
            const a = vtx(mesh, 0, 0), b = vtx(mesh, size, 0), c = vtx(mesh, size, size), d = vtx(mesh, 0, size);
            mesh.makeFaceEdge(a, b);
            mesh.makeFaceEdge(b, c);
            mesh.makeFaceEdge(c, d);
            mesh.makeFaceEdge(d, a);
            return { a, b, c, d, face: [...mesh.faces.values()][0] };
        };
        /** Area a loop of half-edges encloses, in frame units. */
        const area = (loop: readonly HalfEdge[]) => {
            const s = new Vector3();
            const o = loop[0].vertex.position;
            for (let i = 0; i < loop.length; i++) {
                const p = loop[i].vertex.position.clone().sub(o);
                const q = loop[(i + 1) % loop.length].vertex.position.clone().sub(o);
                s.add(p.cross(q));
            }
            return s.length() / 2 / (frame.scale * frame.scale);
        };
        const wires = (mesh: HalfEdgeMesh) => [...mesh.halfEdges.values()].filter(isDetachedWire);
        const counts = (mesh: HalfEdgeMesh) => {
            const e = computeEulerPoincareCounts(mesh);
            return `V${e.V} E${e.E} F${e.F} H${e.H}`;
        };

        it('a slit from a corner is a wire lying in the face; the outline is the four corners', () => {
            const mesh = new HalfEdgeMesh();
            const { a, face } = sheet(mesh);
            const tip = vtx(mesh, 1, 1);
            const slit = mesh.makeFaceEdge(a, tip);
            expect(isDetachedWire(slit)).toBe(true);
            expect(slit.face).toBeNull();
            expect(slit.twin!.face).toBeNull();
            expect(faceOfWire(mesh, slit)).toBe(face);
            expect(mesh.getFaceHalfEdges(face)).toHaveLength(4);
            expect(mesh.getFaceVertices(face)).toHaveLength(4);
            expect(mesh.getFaceVertices(face)).not.toContain(tip);
            expect(outerRegionCycle(mesh, face)).toHaveLength(6);
            expect(mesh.isVertexInFace(tip, face)).toBe(true);
            expect(counts(mesh)).toBe('V5 E5 F1 H0');
            expect(validateMesh(mesh, undefined, STRICT)).toEqual([]);
            // The save carries no Path Y label; the ring keys of ADR-109 D3
            // are around the wire only, and it round-trips.
            const json = mesh.toJSON();
            expect(json.halfEdges.some((e: Record<string, unknown>) => 'innerLoopMembership' in e)).toBe(false);
            expect(json.halfEdges.filter((e: Record<string, unknown>) => 'rotationNext' in e).length).toBeGreaterThan(0);
            const back = new HalfEdgeMesh();
            back.fromJSON(json);
            expect(JSON.stringify(back.toJSON())).toBe(JSON.stringify(json));
        });

        it('a free sheet with a slit, and with a slit chain, reverses, and back', () => {
            for (const chain of [false, true]) {
                const mesh = new HalfEdgeMesh();
                const { a, face } = sheet(mesh, 8);
                let probe: HalfEdge;
                if (chain) {
                    const m = vtx(mesh, 2, 2), n = vtx(mesh, 4, 3);
                    probe = mesh.makeFaceEdge(m, n);
                    mesh.makeFaceEdge(a, m);
                } else {
                    probe = mesh.makeFaceEdge(a, vtx(mesh, 1, 1));
                }
                const n0 = mesh.computePathNormal(mesh.getFaceVertices(face));
                expect(() => mesh.reverseFaceWinding(face)).not.toThrow();
                expect(mesh.computePathNormal(mesh.getFaceVertices(face)).dot(n0)).toBeLessThan(-0.99);
                expect(faceOfWire(mesh, probe)).toBe(face);
                expect(mesh.getFaceHalfEdges(face)).toHaveLength(4);
                expect(wires(mesh)).toHaveLength(chain ? 4 : 2);
                expect(validateMesh(mesh, undefined, STRICT)).toEqual([]);
                mesh.reverseFaceWinding(face);
                expect(mesh.computePathNormal(mesh.getFaceVertices(face)).dot(n0)).toBeGreaterThan(0.99);
                expect(faceOfWire(mesh, probe)).toBe(face);
                expect(validateMesh(mesh, undefined, STRICT)).toEqual([]);
            }
        });

        it('two faces each with a slit merge into one face with both slits in it', () => {
            const mesh = new HalfEdgeMesh();
            const v00 = vtx(mesh, 0, 0), v20 = vtx(mesh, 2, 0), v22 = vtx(mesh, 2, 2), v02 = vtx(mesh, 0, 2);
            const v40 = vtx(mesh, 4, 0), v42 = vtx(mesh, 4, 2);
            for (const [p, q] of [[v00, v20], [v20, v22], [v22, v02], [v02, v00], [v20, v40], [v40, v42], [v42, v22]]) {
                mesh.makeFaceEdge(p, q);
            }
            expect(mesh.faces.size).toBe(2);
            const s1 = mesh.makeFaceEdge(v00, vtx(mesh, 1, 1));
            const s2 = mesh.makeFaceEdge(v40, vtx(mesh, 3, 1));
            expect(faceOfWire(mesh, s1)).not.toBe(faceOfWire(mesh, s2));
            expect(mesh.killEdge(edge(mesh, v20, v22))).toBe(true);
            const merged = [...mesh.faces.values()];
            expect(merged).toHaveLength(1);
            expect(faceOfWire(mesh, s1)).toBe(merged[0]);
            expect(faceOfWire(mesh, s2)).toBe(merged[0]);
            expect(mesh.getFaceHalfEdges(merged[0])).toHaveLength(6);
            const s3 = mesh.makeFaceEdge(v42, vtx(mesh, 3, 1.5));
            expect(faceOfWire(mesh, s3)).toBe(merged[0]);
            expect(validateMesh(mesh, undefined, STRICT)).toEqual([]);
        });

        it('a chord from a slit\'s tip to a corner divides the face; a bystander slit stays a wire where it lies', () => {
            const mesh = new HalfEdgeMesh();
            const { a, b, c } = sheet(mesh, 8);
            const t1 = vtx(mesh, 2, 2);
            mesh.makeFaceEdge(a, t1);
            const t2 = vtx(mesh, 6, 2);
            const bystander = mesh.makeFaceEdge(b, t2);
            const warnings: string[] = [];
            mesh.onWarning = (m) => warnings.push(m);
            const orig = console.warn;
            console.warn = (...args: unknown[]) => { warnings.push(String(args[0])); };
            try {
                mesh.makeFaceEdge(t1, c);
            } finally {
                console.warn = orig;
            }
            expect(warnings).toEqual([]);
            expect(mesh.faces.size).toBe(2);
            expect(counts(mesh)).toBe('V6 E7 F2 H0');
            // The slit a → t1 is boundary now; t1 is a corner of a part.
            expect([...mesh.faces.values()].some((f) => mesh.getFaceVertices(f).includes(t1))).toBe(true);
            // The bystander lies in the part on its side of the chord: the
            // one with corner b. The two parts tile the 8 × 8 sheet.
            const host = faceOfWire(mesh, bystander)!;
            expect(host).not.toBeNull();
            expect(mesh.getFaceVertices(host)).toContain(b);
            expect(area(mesh.getFaceHalfEdges(host)) + area(mesh.getFaceHalfEdges([...mesh.faces.values()].find((f) => f !== host)!))).toBeCloseTo(64, 6);
            expect(validateMesh(mesh, undefined, STRICT)).toEqual([]);
        });

        it('a chord from the tip of a slit chain to a corner divides the face', () => {
            const mesh = new HalfEdgeMesh();
            const { a, c } = sheet(mesh, 8);
            const m = vtx(mesh, 2, 2), n = vtx(mesh, 4, 3);
            mesh.makeFaceEdge(m, n);
            mesh.makeFaceEdge(a, m);
            mesh.makeFaceEdge(n, c);
            expect(mesh.faces.size).toBe(2);
            expect(counts(mesh)).toBe('V6 E7 F2 H0');
            expect(wires(mesh)).toHaveLength(0);
            expect(validateMesh(mesh, undefined, STRICT)).toEqual([]);
        });

        it('a diagonal elsewhere leaves an uninvolved slit a wire in the part it lies in', () => {
            const mesh = new HalfEdgeMesh();
            const v0 = vtx(mesh, 0, 0), v1 = vtx(mesh, 6, 0), v2 = vtx(mesh, 6, 6), v3 = vtx(mesh, 0, 6);
            for (const [p, q] of [[v0, v1], [v1, v2], [v2, v3], [v3, v0]]) mesh.makeFaceEdge(p, q);
            const slit = mesh.makeFaceEdge(v1, vtx(mesh, 5, 1));
            mesh.makeFaceEdge(v0, v2);
            expect(mesh.faces.size).toBe(2);
            const host = faceOfWire(mesh, slit)!;
            expect(mesh.getFaceVertices(host).sort()).toEqual([v0, v1, v2].sort());
            expect(area(mesh.getFaceHalfEdges(host))).toBeCloseTo(18, 6);
            expect(validateMesh(mesh, undefined, STRICT)).toEqual([]);
        });

        it('a hole goes to the part of a split that contains it', () => {
            const mesh = new HalfEdgeMesh();
            const v0 = vtx(mesh, 0, 0), v1 = vtx(mesh, 10, 0), v2 = vtx(mesh, 10, 10), v3 = vtx(mesh, 0, 10);
            for (const [p, q] of [[v0, v1], [v1, v2], [v2, v3], [v3, v0]]) mesh.makeFaceEdge(p, q);
            const ring = [vtx(mesh, 3, 3), vtx(mesh, 7, 3), vtx(mesh, 7, 7), vtx(mesh, 3, 7)];
            for (let i = 0; i < 4; i++) mesh.makeFaceEdge(ring[i], ring[(i + 1) % 4]);
            expect(mesh.faces.size).toBe(2);
            const bot = mesh.splitEdge(edge(mesh, v0, v1), P(8, 0));
            const top = mesh.splitEdge(edge(mesh, v2, v3), P(8, 10));
            mesh.makeFaceEdge(bot, top);
            expect(mesh.faces.size).toBe(3);
            const owner = [...mesh.faces.values()].find((f) => f.innerLoops.length > 0)!;
            expect(owner.innerLoops).toHaveLength(1);
            expect(mesh.getFaceVertices(owner)).toContain(v0);
            expect(area(mesh.getFaceHalfEdges(owner))).toBeCloseTo(80, 6);
            expect(validateMesh(mesh, undefined, STRICT)).toEqual([]);
        });

        it('a bridge leaves its island an inner loop, and H skips it (both draw orders)', () => {
            const rect = [[2, 1], [3, 1], [3, 2], [2, 2]] as const;
            // Stem first, the rectangle closed on its tip.
            const stemFirst = new HalfEdgeMesh();
            const s = sheet(stemFirst, 4);
            void s;
            const draw = (mesh: HalfEdgeMesh, p: readonly number[], q: readonly number[]) =>
                sketchDrawSegment(mesh, vtx(mesh, p[0], p[1]), vtx(mesh, q[0], q[1]));
            draw(stemFirst, [0, 0], [2, 1]);
            for (let i = 0; i < 4; i++) draw(stemFirst, rect[i], rect[(i + 1) % 4]);
            // The rectangle first, then the line from the corner to it.
            const rectFirst = new HalfEdgeMesh();
            sheet(rectFirst, 4);
            for (let i = 0; i < 4; i++) draw(rectFirst, rect[i], rect[(i + 1) % 4]);
            draw(rectFirst, [0, 0], [2, 1]);
            for (const mesh of [stemFirst, rectFirst]) {
                expect(mesh.faces.size).toBe(2);
                const outer = [...mesh.faces.values()].find((f) => f.innerLoops.length === 1)!;
                expect(outer).toBeDefined();
                const stem = wires(mesh);
                expect(stem).toHaveLength(2);
                expect(faceOfWire(mesh, stem[0])).toBe(outer);
                // The outline is the outline (the bridge-labeled-as-slit
                // limitation): area 16, less the island's 1.
                expect(area(mesh.getFaceHalfEdges(outer))).toBeCloseTo(16, 6);
                expect(area(mesh.getFaceHalfEdges(outer, 0))).toBeCloseTo(1, 6);
                // H skips the island the stem joins to the outline:
                // V − E + F − H = 8 − 9 + 2 − 0 = 1, as while it was threaded.
                expect(effectiveH(mesh)).toBe(0);
                expect(counts(mesh)).toBe('V8 E9 F2 H0');
                expect(validateMesh(mesh, undefined, STRICT)).toEqual([]);
            }
        });

        it('erasing the diagonal a pane was split by leaves the pane a face in a hole, every ring whole', () => {
            // A wire from a corner of the pane-to-be to a point on its side,
            // then the pane drawn round it: the wire divides the pane, and
            // erasing it merges the triangle into the face around the pane.
            // What that merge leaves with the face on both sides (the
            // triangle's other two edges) becomes wire, the ring of wires
            // closes the pane again, and the wire at the corner stays in its
            // vertex ring (it used to drop out of it).
            const mesh = new HalfEdgeMesh();
            sheet(mesh, 6);
            const draw = (p: readonly number[], q: readonly number[]) =>
                sketchDrawSegment(mesh, vtx(mesh, p[0], p[1]), vtx(mesh, q[0], q[1]));
            draw([4, 3], [3, 2]);
            const pane = [[1, 2], [4, 2], [4, 3], [1, 3]] as const;
            for (let i = 0; i < 4; i++) draw(pane[i], pane[(i + 1) % 4]);
            const diagonal = edge(mesh, vtx(mesh, 4, 3), vtx(mesh, 3, 2));
            eraseEdges(mesh, new Set([diagonal.id]));
            expect(mesh.faces.size).toBe(2);
            const host = [...mesh.faces.values()].find((f) => f.innerLoops.length === 1)!;
            const inner = [...mesh.faces.values()].find((f) => f !== host)!;
            expect(host).toBeDefined();
            expect(area(mesh.getFaceHalfEdges(host))).toBeCloseTo(36, 6);
            expect(area(mesh.getFaceHalfEdges(host, 0))).toBeCloseTo(3, 6);
            expect(area(mesh.getFaceHalfEdges(inner))).toBeCloseTo(3, 6);
            expect(inner.innerLoops).toHaveLength(0);
            for (const v of mesh.vertices.values()) {
                const outgoing = [...mesh.halfEdges.values()].filter((h) => h.twin?.vertex === v);
                expect(collectVertexRing(v, mesh.loopWalkBound(), 'test')).toHaveLength(outgoing.length);
            }
            expect(validateMesh(mesh, undefined, STRICT)).toEqual([]);
        });

        it('an arc round a corner, outside the face, keeps the face whole and closes a face beside it', () => {
            // The half-circle from p1 to p2 the long way round runs outside
            // the face past its corner: it is no chord of the face. Until
            // 2026-11-29 it split the face anyway, giving the corner's piece
            // a loop that crossed itself, wound against the rest (rule 20, a
            // fold; tool soak seed 4 met the same split on a wall). Now it is
            // a wire, and the loop it closes with the corner's two edges is
            // filled outside the face, wound as the face.
            const mesh = new HalfEdgeMesh();
            const { a, b, d } = sheet(mesh, 4);
            const t1 = mesh.splitEdge(edge(mesh, a, b), P(1, 0));
            const t2 = mesh.splitEdge(edge(mesh, d, a), P(0, 1));
            const p1 = t1.position, p2 = t2.position;
            // The circle through both ends with its center a hair toward
            // the corner from the chord's middle; the long way round from
            // p1 to p2 passes beyond the corner.
            const mid = p1.clone().add(p2).multiplyScalar(0.5);
            const towardCorner = a.position.clone().sub(mid).normalize();
            const center = mid.clone().addScaledVector(towardCorner, 1e-3 * frame.scale);
            const radius = p1.distanceTo(center);
            const refAxis = p1.clone().sub(center).normalize();
            let normal = new Vector3(0, 0, 1).transformDirection(frame.m);
            // The arc's middle is toward the corner.
            if (normal.clone().cross(refAxis).dot(towardCorner) < 0) normal = normal.negate();
            const toP2 = p2.clone().sub(center).normalize();
            const short = Math.atan2(refAxis.clone().cross(toP2).dot(normal), refAxis.dot(toP2));
            const sweepAngle = short > 0 ? short : short + 2 * Math.PI;
            const arc: ArcCurve = { type: 'arc', center, normal, radius, startAngle: 0, sweepAngle, refAxis };
            const square = [...mesh.faces.values()][0];
            mesh.makeArcEdge(t1, t2, arc, false, true);
            expect(mesh.faces.size).toBe(2);
            expect(counts(mesh)).toBe('V6 E7 F2 H0');
            for (const f of mesh.faces.values()) expect(f.innerLoops).toHaveLength(0);
            expect(mesh.getFaceHalfEdges(square).every((h) => h.curve.type === 'line')).toBe(true);
            expect(validateMesh(mesh)).toEqual([]);
        });

        it('a solid-edge fillet is refused at a corner that carries a wire', () => {
            // The wire is detached, so it is in no face's loop; the corner's
            // ring says the corner has four edges. Without the check the
            // fillet removed the corner and left the wire on a deleted vertex.
            const build = (withWire: boolean) => {
                const mesh = new HalfEdgeMesh();
                addCuboidShell(mesh, { min: new Vector3(0, 0, 0), max: new Vector3(2, 2, 2) });
                bakeRigidTransform(mesh, frame.m);
                const corner = vtx(mesh, 0, 0, 0);
                if (withWire) mesh.makeFaceEdge(corner, vtx(mesh, -0.5, -0.25, -0.25));
                const e = edge(mesh, corner, vtx(mesh, 2, 0, 0));
                return { mesh, reading: readSolidFilletEdge(mesh, e) };
            };
            const bare = build(false);
            expect(bare.reading.ok).toBe(true);
            const wired = build(true);
            expect(wired.reading.ok).toBe(false);
            if (!wired.reading.ok) expect(wired.reading.reason).toBe('vertex-blend');
            expect(validateMesh(wired.mesh, undefined, STRICT)).toEqual([]);
        });
    });
}

describe('ADR-109 phase 4 — a slit on a ruled wall', () => {
    // `addCuboidShell` builds an axis-aligned box, so this one is in the
    // model's axes only.
    it('a slit on a cuboid\'s ruled wall keeps the wall ruled; a real cut across a rail downgrades it', () => {
        const mesh = new HalfEdgeMesh();
        addCuboidShell(mesh, { min: new Vector3(0, 0, 0), max: new Vector3(4, 4, 4) });
        const wall = [...mesh.faces.values()].find((f) =>
            f.surface.kind === 'ruled' && mesh.getFaceVertices(f).every((v) => Math.abs(v.position.y) < 1e-9))!;
        const railsBefore = wall.surface.kind === 'ruled' ? [wall.surface.railA, wall.surface.railB] : [];
        const corner = mesh.getFaceHalfEdges(wall)[0].vertex;
        const slit = mesh.makeFaceEdge(corner, mesh.addVertex(new Vector3(2, 0, 2)));
        expect(isDetachedWire(slit)).toBe(true);
        expect(faceOfWire(mesh, slit)).toBe(wall);
        expect(mesh.getFaceHalfEdges(wall)).toHaveLength(4);
        expect(splitEdgesByCutter(mesh, { type: 'line', start: new Vector3(-10, -10, 10), end: new Vector3(-9, -10, 10) })).toEqual([]);
        expect(wall.surface.kind).toBe('ruled');
        if (wall.surface.kind === 'ruled') expect([wall.surface.railA, wall.surface.railB]).toEqual(railsBefore);
        expect(validateMesh(mesh, '+1', STRICT)).toEqual([]);
        splitEdgesByCutter(mesh, { type: 'line', start: new Vector3(2, -1, 0), end: new Vector3(2, 1, 0) });
        expect(mesh.getFaceHalfEdges(wall)).toHaveLength(5);
        expect(wall.surface.kind).toBe('planar');
    });
});

describe('ADR-109 phase 4 — the slit load migration', () => {
    it('a document whose slit is threaded and labeled (ADR-058 Path Y) loads with the slit detached, and round-trips', () => {
        // Built now, then written back the way a Path Y document had it:
        // the wire threaded into the face's loop as an out-and-back, both
        // halves naming the face and labeled 0, no ring keys.
        const mesh = new HalfEdgeMesh();
        const a = mesh.addVertex(new Vector3(0, 0, 0)), b = mesh.addVertex(new Vector3(4, 0, 0));
        const c = mesh.addVertex(new Vector3(4, 4, 0)), d = mesh.addVertex(new Vector3(0, 4, 0));
        for (const [p, q] of [[a, b], [b, c], [c, d], [d, a]]) mesh.makeFaceEdge(p, q);
        const face = [...mesh.faces.values()][0];
        const slit = mesh.makeFaceEdge(a, mesh.addVertex(new Vector3(1, 1, 0)));
        const json = mesh.toJSON();
        const byId = new Map(json.halfEdges.map((e: Record<string, unknown>) => [e.id as string, e]));
        const arrival = mesh.getFaceHalfEdges(face).find((h) => h.vertex === a)!;
        const leave = arrival.next!;
        const out = byId.get(slit.id)! as Record<string, unknown>;
        const back = byId.get(slit.twin!.id)! as Record<string, unknown>;
        (byId.get(arrival.id) as Record<string, unknown>).next = slit.id;
        out.prev = arrival.id; out.next = slit.twin!.id; out.face = face.id; out.innerLoopMembership = 0;
        back.prev = slit.id; back.next = leave.id; back.face = face.id; back.innerLoopMembership = 0;
        (byId.get(leave.id) as Record<string, unknown>).prev = slit.twin!.id;
        for (const e of json.halfEdges) delete (e as Record<string, unknown>).rotationNext;

        const loaded = new HalfEdgeMesh();
        loaded.fromJSON(json);
        const w = loaded.halfEdges.get(slit.id)!;
        expect(isDetachedWire(w)).toBe(true);
        const f = loaded.faces.get(face.id)!;
        expect(loaded.getFaceHalfEdges(f)).toHaveLength(4);
        expect(faceOfWire(loaded, w)).toBe(f);
        expect(validateMesh(loaded, undefined, STRICT)).toEqual([]);
        const resaved = loaded.toJSON();
        expect(resaved.halfEdges.some((e: Record<string, unknown>) => 'innerLoopMembership' in e)).toBe(false);
        const again = new HalfEdgeMesh();
        again.fromJSON(resaved);
        expect(JSON.stringify(again.toJSON())).toBe(JSON.stringify(resaved));
    });
});

/** The connected components of the edge graph (vertices with no edge count too). */
function components(mesh: HalfEdgeMesh): number {
    const seen = new Set<Vertex>();
    let c = 0;
    for (const v of mesh.vertices.values()) {
        if (seen.has(v)) continue;
        c++;
        const stack = [v];
        seen.add(v);
        while (stack.length) {
            const u = stack.pop()!;
            for (const h of mesh.halfEdges.values()) {
                if (h.twin?.vertex !== u || seen.has(h.vertex)) continue;
                seen.add(h.vertex);
                stack.push(h.vertex);
            }
        }
    }
    return c;
}

for (const frame of FRAMES) {
    describe(`ADR-058 regressions on detached wires (${frame.name})`, () => {
        const P = (x: number, y: number, z = 0) => new Vector3(x, y, z).applyMatrix4(frame.m);
        const tol = 1e-6 * frame.scale;
        const vtx = (mesh: HalfEdgeMesh, x: number, y: number, z = 0): Vertex =>
            mesh.findVertexAt(P(x, y, z), tol) ?? mesh.addVertex(P(x, y, z));
        /** Area a face's outer loop encloses (curved edges sampled), in frame units. */
        const faceArea = (mesh: HalfEdgeMesh, f: ReturnType<HalfEdgeMesh['getFaceHalfEdges']>) => {
            const pts: Vector3[] = [];
            for (const h of f) {
                const smp = h.curve.type === 'line' ? [h.vertex.position] : sampleHalfEdgeUniform(h, 48, mesh).slice(1);
                pts.push(...smp);
            }
            const s = new Vector3();
            const o = pts[0];
            for (let i = 0; i < pts.length; i++) {
                s.add(pts[i].clone().sub(o).cross(pts[(i + 1) % pts.length].clone().sub(o)));
            }
            return s.length() / 2 / (frame.scale * frame.scale);
        };
        const signature = (mesh: HalfEdgeMesh) => {
            const e = computeEulerPoincareCounts(mesh);
            const areas = [...mesh.faces.values()].map((f) => faceArea(mesh, mesh.getFaceHalfEdges(f)).toFixed(4)).sort();
            return `V${e.V} E${e.E} F${e.F} H${e.H} | ${areas.join(' ')}`;
        };

        // A prism on a triangle of circumradius 0.5; `v` at the
        // base's centroid, with a wire out to `tail`; then a line from `v`
        // to base corner 0, which lies along +x from `v`.
        const prismBridge = (tail: [number, number] | null) => {
            const mesh = new HalfEdgeMesh();
            const v = vtx(mesh, 0, 0);
            if (tail) mesh.makeFaceEdge(v, vtx(mesh, tail[0], tail[1]));
            const corners = [0, 1, 2].map((i) => {
                const t = (i / 3) * Math.PI * 2;
                return P(0.5 * Math.cos(t), 0.5 * Math.sin(t));
            });
            addPolygonPrismShell(mesh, corners, 0.5 * frame.scale);
            expect(validateMesh(mesh, undefined, STRICT)).toEqual([]);
            const loopsBefore = new Map([...mesh.faces.values()].map((f) => [f.id, mesh.getFaceHalfEdges(f).map((h) => h.id)]));
            const base = [...mesh.faces.values()].find((f) =>
                mesh.getFaceVertices(f).length === 3 && mesh.getFaceVertices(f).some((c) => c.position.distanceTo(corners[0]) < tol)
                && mesh.getFaceVertices(f).every((c) => c.position.distanceTo(corners[0]) < tol
                    || c.position.distanceTo(corners[1]) < tol || c.position.distanceTo(corners[2]) < tol))!;
            const bridge = mesh.makeFaceEdge(v, mesh.findVertexAt(corners[0], tol)!);
            return { mesh, bridge, base, loopsBefore };
        };

        for (const [name, tail] of [
            ['no wire at the vertex', null],
            ['a wire at the vertex along the new line (+x, past the corner)', [3, 0]],
            ['a wire at the vertex across the new line (+y)', [0, 3]],
        ] as Array<[string, [number, number] | null]>) {
            it(`a line from a vertex in a prism's base to a base corner, ${name}, leaves every face its own loop`, () => {
                const { mesh, bridge, base, loopsBefore } = prismBridge(tail);
                expect(mesh.faces.size).toBe(5);
                for (const f of mesh.faces.values()) {
                    // Each face's loop is the one it had, and every half-edge
                    // on it names it (the report: `face=null` inside the
                    // base's loop).
                    expect(mesh.getFaceHalfEdges(f).map((h) => h.id)).toEqual(loopsBefore.get(f.id));
                    for (const h of mesh.getFaceHalfEdges(f)) expect(h.face).toBe(f);
                }
                // The line is a wire lying in the base.
                expect(isDetachedWire(bridge)).toBe(true);
                expect(faceOfWire(mesh, bridge)).toBe(base);
                expect(mesh.getFaceVertices(base)).toHaveLength(3);
                const e = computeEulerPoincareCounts(mesh);
                expect(`V${e.V} E${e.E} F${e.F}`).toBe(tail ? 'V8 E11 F5' : 'V7 E10 F5');
                expect(validateMesh(mesh, undefined, STRICT)).toEqual([]);
            });
        }

        // Seven arcs, each a 220° arc of radius 1 about a center on a
        // circle of radius 0.7, drawn one over the next.
        const sevenArcs = () => {
            const mesh = new HalfEdgeMesh();
            for (let k = 0; k < 7; k++) {
                const c = (2 * Math.PI * k) / 7;
                const cx = 0.7 * Math.cos(c), cy = 0.7 * Math.sin(c);
                const a0 = c + 0.4, a1 = a0 + (220 * Math.PI) / 180, am = (a0 + a1) / 2;
                const at = (a: number): [number, number] => [cx + Math.cos(a), cy + Math.sin(a)];
                const [s, m, e] = [at(a0), at(am), at(a1)];
                const arc = arcFromThreePoints(P(s[0], s[1]), P(m[0], m[1]), P(e[0], e[1]));
                mesh.makeArcEdgeWithCrossings(vtx(mesh, s[0], s[1]), vtx(mesh, e[0], e[1]), arc, true);
            }
            return mesh;
        };

        it('seven arcs drawn over one another make a face of every region they enclose', () => {
            const mesh = sevenArcs();
            const e = computeEulerPoincareCounts(mesh);
            expect(e.H).toBe(0);
            expect(effectiveH(mesh)).toBe(0);
            // A flat drawing with no holes: V − E + F = C, F counting the
            // bounded regions. A region the drawing encloses and the kernel
            // leaves without a face (the report: five faces where
            // Euler wanted nine) breaks it.
            expect(e.V - e.E + e.F).toBe(components(mesh));
            expect(`V${e.V} E${e.E} F${e.F} C${components(mesh)}`).toBe("V42 E63 F22 C1");
            // No wire is left between two faces: a wire either hangs off the
            // drawing (an arc's end past its last crossing) or lies in a face.
            for (const f of mesh.faces.values()) expect(mesh.isLoopSimple(f.outerLoop!)).toBe(true);
            expect(validateMesh(mesh, undefined, STRICT)).toEqual([]);
        });

        it('the same seven arcs, drawn ten times, give the same faces', () => {
            const first = signature(sevenArcs());
            for (let i = 0; i < 9; i++) expect(signature(sevenArcs())).toBe(first);
        });

        it('a diagonal across a face carrying a slit, drawn ten times, gives the same two faces; each corner is listed once', () => {
            const build = () => {
                const mesh = new HalfEdgeMesh();
                const c = [[0, 0], [4, 0], [4, 4], [0, 4]].map(([x, y]) => vtx(mesh, x, y));
                for (let i = 0; i < 4; i++) mesh.makeFaceEdge(c[i], c[(i + 1) % 4]);
                const slit = mesh.makeFaceEdge(c[1], vtx(mesh, 3, 1));
                mesh.makeFaceEdge(c[0], c[2]);
                return { mesh, slit, corners: c };
            };
            const first = build();
            expect(first.mesh.faces.size).toBe(2);
            for (const f of first.mesh.faces.values()) {
                const vs = first.mesh.getFaceVertices(f);
                expect(new Set(vs).size).toBe(vs.length);
                expect(vs).toHaveLength(3);
            }
            // The slit lies in the part with corner (4, 0).
            expect(first.mesh.getFaceVertices(faceOfWire(first.mesh, first.slit)!)).toContain(first.corners[1]);
            expect(validateMesh(first.mesh, undefined, STRICT)).toEqual([]);
            const sig = signature(first.mesh);
            expect(sig).toMatch(/^V5 E6 F2 H0 \| 8\.0000 8\.0000$/);
            for (let i = 0; i < 9; i++) expect(signature(build().mesh)).toBe(sig);
        });
    });
}
