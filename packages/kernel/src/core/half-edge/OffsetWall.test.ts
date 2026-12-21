/**
 * ADR-101 Phase 2 — the wall: a face set's parallel copy, joined to the
 * original (Thicken on a sheet, Shell on a solid).
 *
 * Three frames per case (axis-aligned; rotated, tilted, off-origin;
 * building scale). Volumes and Euler counts are closed-form.
 */
import { describe, it, expect } from 'vitest';
import { HalfEdgeMesh, type Face } from './HalfEdgeMesh';
import { addPolygonPrismShell } from './CuboidBuilder';
import { extrudeFaceSubRegionBump } from './SubRegionExtrude';
import { validateMesh, computeSignedVolume, computeEulerPoincareCounts } from './MeshValidator';
import { isPlaneResolveRejection, type PlaneResolveRejectionReason } from './PlaneResolve';
import { offsetWall, offsetWallSegments, planOffsetWall } from './OffsetWall';
import { FRAMES, P, X, Y, Z, neg, box, hex, ell, frustum, pyramid, localNormal, pick, type Frame } from './PlaneResolve.testutil';
import { sketchDrawSegment } from '../arrangement/ArrangementFaceSync';

const snapshot = (m: HalfEdgeMesh) => JSON.stringify(m.toJSON());

function reasonOf(run: () => unknown): PlaneResolveRejectionReason | 'did-not-throw' | 'other-error' {
    try { run(); } catch (e) { return isPlaneResolveRejection(e) ? e.reason : 'other-error'; }
    return 'did-not-throw';
}

/** A valid, outward-wound closed solid with the given counts and volume (local units). */
function expectSolid(
    m: HalfEdgeMesh, f: Frame,
    counts: { V: number; E: number; F: number; H: number; C: number; G: number },
    volume: number,
): void {
    expect(validateMesh(m, '+1', { checkCoplanarFold: true })).toEqual([]);
    expect(computeEulerPoincareCounts(m)).toEqual(counts);
    for (const face of m.faces.values()) expect(m.isFaceOuterLoopPlanar(face, 1e-6 * f.s)).toBe(true);
    const v = computeSignedVolume(m) / f.s ** 3;
    expect(v).toBeCloseTo(volume, 7);
}

/** A flat rectangle (a sketch face) in the local XY plane, facing +Z. */
function sheet(f: Frame): { mesh: HalfEdgeMesh; face: Face } {
    const mesh = new HalfEdgeMesh();
    const a = mesh.addVertex(P(f, 0, 0, 0));
    const { vertex: b } = mesh.makeEdgeVertex(a, P(f, 3, 0, 0));
    const { vertex: c } = mesh.makeEdgeVertex(b, P(f, 3, 2, 0));
    const { vertex: d } = mesh.makeEdgeVertex(c, P(f, 0, 2, 0));
    mesh.makeFaceEdge(d, a);
    return { mesh, face: [...mesh.faces.values()][0] };
}

/**
 * A plan line pulled up into walls: two faces meeting at a right angle
 * along the local Z axis, 3 long each, 2 high. No floor, no roof.
 */
function foldedSheet(f: Frame): HalfEdgeMesh {
    // Build an L-prism and keep only its two notch faces... simpler: a
    // box, with every face but two adjacent sides removed.
    const m = new HalfEdgeMesh();
    addPolygonPrismShell(m, [P(f, 0, 0, 0), P(f, 3, 0, 0), P(f, 3, 3, 0), P(f, 0, 3, 0)], 2 * f.s);
    const keep = new Set([pick(m, f, neg(X)), pick(m, f, neg(Y))]);
    const keptEdges = new Set([...keep].flatMap((x) => m.getFaceHalfEdges(x, 'all')).flatMap((he) => [he, he.twin!]));
    const keptVertices = new Set([...keptEdges].map((he) => he.vertex));
    m.deleteEntities(new Set([
        ...[...m.faces.values()].filter((x) => !keep.has(x)).map((x) => x.id),
        ...[...m.halfEdges.values()].filter((he) => !keptEdges.has(he)).map((he) => he.id),
        ...[...m.vertices.values()].filter((v) => !keptVertices.has(v)).map((v) => v.id),
    ]));
    return m;
}

describe.each(FRAMES)('offsetWall — $name', (f) => {
    const t = 0.2 * f.s;

    describe('faces of a closed solid (Shell)', () => {
        it('every face, inward: a sealed hollow — two shells, the cavity exact', () => {
            const m = box(f);
            const ids = new Set(m.faces.keys());
            const r = offsetWall(m, [...m.faces.values()], -t);
            expect(r.rims).toEqual([]);
            expect(r.removedFaceIds).toEqual([]);
            for (const id of ids) expect(m.faces.has(id)).toBe(true); // the originals keep their ids
            expectSolid(m, f, { V: 16, E: 24, F: 12, H: 0, C: 2, G: 0 }, 4 - 1.6 * 1.6 * 0.6);
        });

        it('every face, outward: the same wall built outside — the inner dimensions hold', () => {
            const m = box(f);
            offsetWall(m, [...m.faces.values()], t);
            expectSolid(m, f, { V: 16, E: 24, F: 12, H: 0, C: 2, G: 0 }, 2.4 * 2.4 * 1.4 - 4);
        });

        it('all but the top: an open-top tray, its rim flush with the top plane', () => {
            const m = box(f);
            const top = pick(m, f, Z);
            const r = offsetWall(m, [...m.faces.values()].filter((x) => x !== top), -t);
            expect(r.removedFaceIds).toEqual([top.id]);
            expect(r.rims.length).toBe(4);
            expectSolid(m, f, { V: 16, E: 28, F: 14, H: 0, C: 1, G: 0 }, 4 - 1.6 * 1.6 * 0.8);
        });

        it('the ring of four sides: four walls, open above and below (a tube)', () => {
            const m = box(f);
            const sides = [pick(m, f, X), pick(m, f, neg(X)), pick(m, f, Y), pick(m, f, neg(Y))];
            offsetWall(m, sides, -t);
            expectSolid(m, f, { V: 16, E: 32, F: 16, H: 0, C: 1, G: 1 }, 4 - 1.6 * 1.6 * 1);
        });

        it('the ring of four sides, outward: the walls stand outside the footprint', () => {
            const m = box(f);
            const sides = [pick(m, f, X), pick(m, f, neg(X)), pick(m, f, Y), pick(m, f, neg(Y))];
            offsetWall(m, sides, t);
            expectSolid(m, f, { V: 16, E: 32, F: 16, H: 0, C: 1, G: 1 }, 2.4 * 2.4 * 1 - 4);
        });

        it('two adjacent faces: an L of two plates, mitered at the shared edge, flush with the rest', () => {
            const m = box(f);
            offsetWall(m, [pick(m, f, Z), pick(m, f, X)], -t);
            // top plate 2 × 2 × 0.2 + right plate 0.2 × 2 × 0.8.
            expectSolid(m, f, { V: 12, E: 20, F: 10, H: 0, C: 1, G: 0 }, 2 * 2 * 0.2 + 0.2 * 2 * 0.8);
        });

        it('one face: a plate the size of the face', () => {
            const m = box(f);
            offsetWall(m, [pick(m, f, Z)], -t);
            expectSolid(m, f, { V: 8, E: 12, F: 6, H: 0, C: 1, G: 0 }, 2 * 2 * 0.2);
        });

        it('a concave solid, sealed: exact in every frame (the compositor Shell is not — plan 101 §1.4)', () => {
            const m = ell(f);
            offsetWall(m, [...m.faces.values()], -t);
            expectSolid(m, f, { V: 24, E: 36, F: 16, H: 0, C: 2, G: 0 }, 5 - 2.76 * 0.6);
        });

        it('a concave solid, its six sides: walls round the L, mitered at the concave corner', () => {
            const m = ell(f);
            const sides = [...m.faces.values()].filter((x) => Math.abs(localNormal(m, f, x).z) < 0.5);
            offsetWall(m, sides, -t);
            expectSolid(m, f, { V: 24, E: 48, F: 24, H: 0, C: 1, G: 1 }, 5 - 2.76 * 1);
        });

        it('a hex prism\'s sides and a frustum\'s leaning sides: rims flush with caps that are not square to them', () => {
            const h = hex(f);
            const sides = [...h.faces.values()].filter((x) => Math.abs(localNormal(h, f, x).z) < 0.5);
            offsetWall(h, sides, -0.1 * f.s);
            const apothem = Math.sqrt(3) / 2;
            const area = (a: number) => 2 * Math.sqrt(3) * a * a;
            expectSolid(h, f, { V: 24, E: 48, F: 24, H: 0, C: 1, G: 1 }, area(apothem) - area(apothem - 0.1));

            const fr = frustum(f);
            const lean = [...fr.faces.values()].filter((x) => Math.abs(localNormal(fr, f, x).z) < 0.9);
            expect(lean.length).toBe(4);
            offsetWall(fr, lean, -0.1 * f.s);
            expect(validateMesh(fr, '+1', { checkCoplanarFold: true })).toEqual([]);
            expect(computeEulerPoincareCounts(fr)).toEqual({ V: 16, E: 32, F: 16, H: 0, C: 1, G: 1 });
            // The rims lie in the old cap planes: z = 0 and z = 1 (local).
            const inv = f.m.clone().invert();
            for (const v of fr.vertices.values()) {
                const z = v.position.clone().applyMatrix4(inv).z;
                expect(Math.min(Math.abs(z), Math.abs(z - 1))).toBeLessThan(1e-9);
            }
        });
    });

    describe('an open sheet (Thicken)', () => {
        it('one sketch face becomes a slab on the side asked for', () => {
            for (const sign of [1, -1]) {
                const { mesh: m, face } = sheet(f);
                offsetWall(m, [face], sign * t);
                expectSolid(m, f, { V: 8, E: 12, F: 6, H: 0, C: 1, G: 0 }, 3 * 2 * 0.2);
                const inv = f.m.clone().invert();
                const zs = [...m.vertices.values()].map((v) => v.position.clone().applyMatrix4(inv).z);
                expect(Math.max(...zs)).toBeCloseTo(sign > 0 ? 0.2 : 0, 9);
                expect(Math.min(...zs)).toBeCloseTo(sign > 0 ? 0 : -0.2, 9);
            }
        });

        it('two walls on a plan line: one slab, mitered at the corner, square at the free ends', () => {
            for (const sign of [1, -1]) {
                const m = foldedSheet(f);
                expect([m.vertices.size, m.halfEdges.size / 2, m.faces.size]).toEqual([6, 7, 2]);
                expect(validateMesh(m)).toEqual([]);
                offsetWall(m, [...m.faces.values()], sign * t);
                // Outside the corner (the faces look outward): two 3-long
                // walls plus the corner square; inside: less the square.
                const plan = sign > 0 ? 3 * 0.2 + 3 * 0.2 + 0.2 * 0.2 : 3 * 0.2 + 3 * 0.2 - 0.2 * 0.2;
                expectSolid(m, f, { V: 12, E: 20, F: 10, H: 0, C: 1, G: 0 }, plan * 2);
            }
        });

        it('part of an open sheet: a slab, the neighbor joined at its edge (OffsetWallPartSheet.test.ts)', () => {
            const m = foldedSheet(f);
            const [face, other] = [...m.faces.values()];
            offsetWall(m, [face], t);
            expect(validateMesh(m)).toEqual([]);
            expect(computeSignedVolume(m) / f.s ** 3).toBeCloseTo(3 * 2 * 0.2, 7);
            expect(m.faces.has(other.id)).toBe(true);
        });
    });

    describe('limits and refusals leave the mesh untouched', () => {
        it('too thick: the far side\'s edges collapse at half the thinnest dimension', () => {
            const m = box(f);
            const pristine = snapshot(m);
            const plan = planOffsetWall(m, [...m.faces.values()]);
            expect(plan.min!.t).toBeCloseTo(-0.5 * f.s, 5 - Math.log10(f.s));
            expect(plan.max).toBeNull();
            expect(reasonOf(() => offsetWall(m, [...m.faces.values()], -0.6 * f.s))).toBe('edge-collapses');
            expect(reasonOf(() => offsetWall(m, [...m.faces.values()], 0))).toBe('nothing-to-move');
            expect(snapshot(m)).toBe(pristine);
        });

        it('pinched-boundary: two faces that meet only at a corner', () => {
            const { mesh: m } = (() => {
                const mesh = new HalfEdgeMesh();
                // An octahedron-like corner is not buildable from prisms;
                // a pyramid's two opposite sides meet only at the apex.
                const v1 = mesh.addVertex(P(f, 0, 0, 0));
                const { vertex: v2 } = mesh.makeEdgeVertex(v1, P(f, 1, 0, 0));
                const { vertex: v3 } = mesh.makeEdgeVertex(v2, P(f, 1, 1, 0));
                const { vertex: v4 } = mesh.makeEdgeVertex(v3, P(f, 0, 1, 0));
                mesh.makeFaceEdge(v4, v1);
                mesh.extrudeFace([...mesh.faces.values()][0], f.s, undefined, 0);
                return { mesh };
            })();
            const pristine = snapshot(m);
            const sides = [...m.faces.values()].filter((x) => m.getFaceVertices(x, 'outer').length === 3);
            const opposite = sides.find((x) => x !== sides[0]
                && !m.getFaceEdges(x, 'outer').some((he) => he.twin?.face === sides[0]))!;
            expect(reasonOf(() => offsetWall(m, [sides[0], opposite], -0.05 * f.s))).toBe('pinched-boundary');
            expect(snapshot(m)).toBe(pristine);
        });

        it('attached-geometry: a loose line drawn from a corner of the selection', () => {
            const { mesh: m, face } = sheet(f);
            const corner = m.getFaceVertices(face, 'outer')[0];
            m.makeEdgeVertex(corner, corner.position.clone().add(P(f, 0.3, 0.4, 0.9).sub(P(f, 0, 0, 0))));
            const pristine = snapshot(m);
            expect(reasonOf(() => offsetWall(m, [face], t))).toBe('attached-geometry');
            expect(snapshot(m)).toBe(pristine);
        });

        it('unsupported-face / unknown-face / nothing selected', () => {
            const m = box(f);
            const other = box(f);
            expect(reasonOf(() => offsetWall(m, [], t))).toBe('nothing-to-move');
            expect(reasonOf(() => offsetWall(m, [[...other.faces.values()][0]], t))).toBe('unknown-face');
        });
    });

    it('the preview positions are the built copy, and a hole\'s pane left out leaves a square opening', () => {
        const m = box(f);
        const top = pick(m, f, Z);
        const vs = [[-0.5, -0.5], [0.5, -0.5], [0.5, 0.5], [-0.5, 0.5]].map(([x, y]) => m.addVertex(P(f, x, y, 1)));
        for (let i = 0; i < 4; i++) sketchDrawSegment(m, vs[i], vs[(i + 1) % 4]);
        expect(top.innerLoops.length).toBe(1);
        const plan = planOffsetWall(m, [top]);
        const preview = plan.vertices.map((v) => v.origin.clone().addScaledVector(v.rate, -t));
        const before = new Set([...m.vertices.keys()]);
        offsetWall(m, [top], -t);
        const made = [...m.vertices.values()].filter((v) => !before.has(v.id)).map((v) => v.position);
        expect(made.length).toBe(preview.length);
        for (const p of preview) expect(made.some((q) => q.distanceTo(p) < 1e-12 * f.s)).toBe(true);
        // A 2 × 2 plate, 0.2 thick, with a 1 × 1 opening through it.
        expectSolid(m, f, { V: 16, E: 24, F: 10, H: 2, C: 1, G: 1 }, (4 - 1) * 0.2);
    });

    it('the wall survives save / load, and the selected faces keep their ids on the far side of it', () => {
        const m = box(f);
        const top = pick(m, f, Z);
        const walls = [...m.faces.values()].filter((x) => x !== top);
        offsetWall(m, walls, -t);
        const json = m.toJSON();
        const loaded = new HalfEdgeMesh();
        loaded.fromJSON(json);
        expect(JSON.stringify(loaded.toJSON())).toBe(JSON.stringify(json));
        expect(validateMesh(loaded, '+1', { checkCoplanarFold: true })).toEqual([]);
        for (const w of walls) expect(loaded.faces.has(w.id)).toBe(true);
        expect(loaded.faces.has(top.id)).toBe(false);
    });

    it('walls that face each other through the solid: the thickness stops where their far sides would meet', () => {
        // A 4 × 4 × 2 block with a pocket sunk from its top to 0.2 above its
        // bottom. The pocket's floor and the block's bottom face each other
        // 0.2 apart and share no edge, so no edge of the far side collapses
        // when they meet: only the gap between them says so.
        const m = new HalfEdgeMesh();
        addPolygonPrismShell(m, [P(f, -2, -2, 0), P(f, 2, -2, 0), P(f, 2, 2, 0), P(f, -2, 2, 0)], 2 * f.s);
        const top = pick(m, f, Z);
        const vs = [[-1, -1], [1, -1], [1, 1], [-1, 1]].map(([x, y]) => m.addVertex(P(f, x, y, 2)));
        for (let i = 0; i < 4; i++) sketchDrawSegment(m, vs[i], vs[(i + 1) % 4]);
        const rim = top.innerLoops[0];
        extrudeFaceSubRegionBump(m, top, rim, -1.8 * f.s);
        expect(validateMesh(m, '+1')).toEqual([]);
        const pristine = snapshot(m);
        const plan = planOffsetWall(m, [...m.faces.values()]);
        expect(plan.min!.reason).toBe('walls-meet');
        expect(plan.min!.t).toBeCloseTo(-0.1 * f.s, 5 - Math.log10(f.s));
        expect(reasonOf(() => offsetWall(m, [...m.faces.values()], -0.15 * f.s))).toBe('walls-meet');
        expect(snapshot(m)).toBe(pristine);
        // Under the limit it builds, and the cavity is exact:
        // solid 32 − 4·1.8 = 24.8; eroded by 0.05 the cavity is the block
        // 3.9 × 3.9 × 1.9 less the grown pocket, 2.1 × 2.1 from its floor
        // at 0.15 to the eroded top at 1.95.
        offsetWall(m, [...m.faces.values()], -0.05 * f.s);
        expect(validateMesh(m, '+1', { checkCoplanarFold: true })).toEqual([]);
        expect(computeSignedVolume(m) / f.s ** 3).toBeCloseTo(24.8 - (3.9 * 3.9 * 1.9 - 2.1 * 2.1 * 1.8), 7);
    });

    it('a corner where four selected faces would not stay at one point: the copy\'s corner splits, the original\'s does not', () => {
        // An irregular pyramid (apex off-center), every face selected.
        const { mesh: m, apex } = pyramid(f);
        apex.position.copy(P(f, 0.3, 0.62, 1));
        expect(validateMesh(m, '+1')).toEqual([]);
        const planes = [...m.faces.values()].map((face) => {
            const vs = m.getFaceVertices(face, 'outer');
            const n = m.computePathNormal(vs).normalize();
            return { n, c: n.dot(vs[0].position) };
        });
        const originals = new Set(m.faces.keys());
        const plan = planOffsetWall(m, [...m.faces.values()]);
        expect(plan.splits.map((sp) => sp.vertex)).toEqual([apex]);
        const tt = 0.04 * f.s;
        // The preview carries the copy's new edge.
        expect(offsetWallSegments(m, plan, -tt).length / 2).toBe(8 + 1);
        offsetWall(m, [...m.faces.values()], -tt);
        // Original 5 / 8 / 5; the copy has one more vertex and edge.
        expect(computeEulerPoincareCounts(m)).toEqual({ V: 11, E: 17, F: 10, H: 0, C: 2, G: 0 });
        expect(validateMesh(m, '+1', { checkCoplanarFold: true })).toEqual([]);
        // Each original plane has exactly one copy face, lying tt behind it.
        const copies = [...m.faces.values()].filter((face) => !originals.has(face.id));
        for (const p of planes) {
            const on = copies.filter((face) => m.getFaceVertices(face, 'outer')
                .every((v) => Math.abs(p.n.dot(v.position) - (p.c - tt)) < 1e-9 * f.s * 400));
            expect(on).toHaveLength(1);
        }
        // The original apex is still one corner where four faces meet.
        expect(m.vertices.get(apex.id)).toBe(apex);
    });

    it('faces that meet at an acute angle are not opposing walls: a pyramid shells, a thin gable shells', () => {
        // A right pyramid: its sides meet at well under 90°, and a ray cast
        // behind one near a shared edge hits its neighbor at once. Counting
        // that as two walls meeting stopped the wall at ~1e-7.
        const { mesh: m } = pyramid(f);
        const plan = planOffsetWall(m, [...m.faces.values()]);
        expect(Math.abs(plan.min!.t)).toBeGreaterThan(0.1 * f.s);
        offsetWall(m, [...m.faces.values()], -0.05 * f.s);
        expect(computeEulerPoincareCounts(m)).toEqual({ V: 10, E: 16, F: 10, H: 0, C: 2, G: 0 });
        expect(validateMesh(m, '+1', { checkCoplanarFold: true })).toEqual([]);
        // A gable: a triangular prism whose roof planes meet at 40°.
        const g = new HalfEdgeMesh();
        const half = Math.tan((20 * Math.PI) / 180);
        addPolygonPrismShell(g, [P(f, -half, 0, 0), P(f, half, 0, 0), P(f, 0, 0, 1)].map((p) => p), 3 * f.s);
        expect(validateMesh(g)).toEqual([]);
        const roomy = planOffsetWall(g, [...g.faces.values()]);
        expect(Math.abs(roomy.min!.t)).toBeGreaterThan(0.05 * f.s);
        offsetWall(g, [...g.faces.values()], -0.02 * f.s);
        expect(computeEulerPoincareCounts(g).C).toBe(2);
        expect(validateMesh(g, undefined, { checkCoplanarFold: true })).toEqual([]);
    });

    it('the result does not depend on the frame: sealed L and U prisms have the same counts and volume everywhere', () => {
        const u = new HalfEdgeMesh();
        addPolygonPrismShell(u, [
            P(f, 0, 0, 0), P(f, 3, 0, 0), P(f, 3, 3, 0), P(f, 2, 3, 0),
            P(f, 2, 1, 0), P(f, 1, 1, 0), P(f, 1, 3, 0), P(f, 0, 3, 0),
        ], f.s);
        offsetWall(u, [...u.faces.values()], -t);
        expectSolid(u, f, { V: 32, E: 48, F: 20, H: 0, C: 2, G: 0 }, 7 - 3.96 * 0.6);
    });
});
