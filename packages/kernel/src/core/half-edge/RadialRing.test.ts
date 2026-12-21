/**
 * ADR-110 phase 1 — the radial ring: the field, its default reader,
 * validator rule 29 and the save key.
 *
 * Nothing in the kernel makes an edge with more than one use until phase
 * 4, so the stored ring is exercised on a hand-built fixture: a box whose
 * upright edge carries a fin (a one-face sheet) sharing the edge's two
 * vertices, with its own twin pair as a second use of the edge. The fin's
 * edges at each end form a second fan of the vertex (its own
 * `rotationNext` cycle, ADR-110 D4). Three frames: axis-aligned; skew
 * (turned about a tilted axis) off the origin; building scale, tilted and
 * off the origin.
 *
 * A correct ring passes every rule. Each broken ring (a member on another
 * edge, a ring that does not close, a member met twice, a use whose other
 * face is left out, a use whose faces are not radially next to each
 * other, a free half in the ring, a stored ring with one use) is reported
 * by rule 29 and by no other rule.
 */
import { describe, expect, it } from 'vitest';
import { Vector3 } from '../math/linear';
import { HalfEdgeMesh, type HalfEdge, type Vertex } from './HalfEdgeMesh';
import { addOrientedCuboidShell } from './CuboidBuilder';
import { validateMesh } from './MeshValidator';
import {
    RADIAL_RING_IMPL, checkRadialRings, collectRadialRing, copyRadialRings, hasStoredRadialRing, usesOfEdge,
} from './RadialRing';
import { loadRadialRing, radialNextOf, radialRingImplOrNull, registerRadialRingImpl } from './RadialRingCore';
import { collectVertexRing } from './VertexRing';
import { solidShellsKeepingIds } from './DisjointShells';
import { calculateNewellVector } from './MeshNormals';

interface Frame { o: Vector3; u: Vector3; v: Vector3; n: Vector3; s: number }

function tilted(o: Vector3, uDir: Vector3, w: Vector3, s: number): Frame {
    const u = uDir.clone().normalize();
    const n = u.clone().cross(w).normalize();
    const v = n.clone().cross(u).normalize();
    return { o, u, v, n, s };
}

const FRAMES: Record<string, Frame> = {
    'axis-aligned': { o: new Vector3(), u: new Vector3(1, 0, 0), v: new Vector3(0, 1, 0), n: new Vector3(0, 0, 1), s: 1 },
    'skew-rotated, off the origin': tilted(new Vector3(-6, 3.5, 2.25), new Vector3(0.8, 0.5, -0.3), new Vector3(-0.2, 0.7, 0.6), 1),
    'building scale, tilted, off the origin': tilted(new Vector3(1375, -622.5, 417.5), new Vector3(0.3, -0.8, 0.2), new Vector3(0.5, 0.3, 0.8), 30),
};

const at = (f: Frame, x: number, y: number, z: number): Vector3 =>
    f.o.clone().addScaledVector(f.u, x * f.s).addScaledVector(f.v, y * f.s).addScaledVector(f.n, z * f.s);

const EVERY_OPT_IN = {
    checkRotationClosure: true,
    checkCoplanarFold: true,
    checkLoopMembership: true,
    checkFaceLiveness: true,
    checkPlanarFlatness: true,
    checkRotationRing: true,
    checkRadialRing: true,
} as const;

const RULE_29 = /^Radial ring at half-edge /;

const vertexAt = (mesh: HalfEdgeMesh, p: Vector3): Vertex => {
    const tol = 1e-9 * Math.max(1, p.length());
    const v = [...mesh.vertices.values()].find((x) => x.position.distanceTo(p) <= tol);
    if (!v) throw new Error('no vertex at the point');
    return v;
};

/** The half-edges spanning `a`–`b`, in the mesh's order. */
const spanning = (mesh: HalfEdgeMesh, a: Vertex, b: Vertex): HalfEdge[] =>
    [...mesh.halfEdges.values()].filter((h) =>
        (h.vertex === b && h.twin?.vertex === a) || (h.vertex === a && h.twin?.vertex === b));

/** A fin standing on the box's upright x = y = 2, turned `deg` from +x toward −y (outside the box). */
function finCorners(f: Frame, deg: number): Vector3[] {
    const t = (deg * Math.PI) / 180;
    const dx = 1.2 * Math.cos(t), dy = -1.2 * Math.sin(t);
    return [at(f, 2, 2, 0), at(f, 2, 2, 2), at(f, 2 + dx, 2 + dy, 2), at(f, 2 + dx, 2 + dy, 0)];
}

interface Fixture {
    mesh: HalfEdgeMesh;
    /** The box's use of the upright: `a` in the face y = 2, `b` in the face x = 2. */
    a: HalfEdge;
    b: HalfEdge;
    /** Each fin's use: `c` has the fin's face, `c.twin` is free. */
    fins: HalfEdge[];
}

/**
 * A box [0, 2]³ with one fin (or more) on its upright x = y = 2. Each fin
 * is built as a free sheet with its own four vertices, then joined onto
 * the box's two vertices through the save format (its base corners'
 * ids replaced by the box's), so each vertex has the box's fan and one fan
 * per fin. The radial ring is NOT written: `withRing` does that.
 */
function boxWithFins(f: Frame, degs: number[]): Fixture {
    const box = new HalfEdgeMesh();
    addOrientedCuboidShell(box, [at(f, 0, 0, 0), at(f, 2, 0, 0), at(f, 2, 2, 0), at(f, 0, 2, 0)], 2 * f.s);
    const lo = vertexAt(box, at(f, 2, 2, 0));
    const hi = vertexAt(box, at(f, 2, 2, 2));
    const data = box.toJSON();
    for (const deg of degs) {
        const sheet = new HalfEdgeMesh();
        const vs = finCorners(f, deg).map((p) => sheet.addVertex(p));
        for (let i = 0; i < 4; i++) sheet.makeFaceEdge(vs[i], vs[(i + 1) % 4]);
        if (sheet.faces.size !== 1) throw new Error(`the fin sheet has ${sheet.faces.size} faces`);
        const part = sheet.toJSON();
        const join = new Map([[vs[0].id, lo.id], [vs[1].id, hi.id]]);
        for (const v of part.vertices) if (!join.has(v.id)) data.vertices.push(v);
        for (const h of part.halfEdges) data.halfEdges.push({ ...h, vertex: join.get(h.vertex) ?? h.vertex });
        for (const face of part.faces) data.faces.push(face);
    }
    const mesh = new HalfEdgeMesh();
    mesh.fromJSON(data);
    const lo2 = mesh.vertices.get(lo.id)!;
    const hi2 = mesh.vertices.get(hi.id)!;
    const all = spanning(mesh, lo2, hi2);
    const boxFaceIds = new Set(box.faces.keys());
    const onBox = all.filter((h) => h.face && boxFaceIds.has(h.face.id));
    const yFace = (h: HalfEdge) =>
        Math.abs(calculateNewellVector(mesh, mesh.getFaceVertices(h.face!)).normalize().dot(f.v)) > 0.99;
    const a = onBox.find(yFace)!;
    const b = a.twin!;
    const fins = all.filter((h) => h.face && !boxFaceIds.has(h.face.id));
    if (!a || fins.length !== degs.length) throw new Error('fixture: unexpected half-edges on the upright');
    return { mesh, a, b, fins };
}

/** Link `members` as a radial ring, in order. */
function link(members: HalfEdge[]): void {
    for (let i = 0; i < members.length; i++) members[i].radialNext = members[(i + 1) % members.length];
}

/**
 * The box with one fin and its ring stored in radial order about the
 * upright (z up): the face y = 2 leaves toward −x, the face x = 2 toward
 * −y, the fin between −y and +x.
 */
function finFixture(f: Frame): Fixture {
    const fx = boxWithFins(f, [20]);
    link([fx.a, fx.b, fx.fins[0]]);
    return fx;
}

// Rule 30 (on by default since 2026-11-25) reads the same rings for the
// complex's counts, and a member met twice or a use left out of its ring
// changes them; that report is rule 30's (RadialGuards.test.ts), so
// these read the ring's own rule with it off.
const onlyRule29 = (mesh: HalfEdgeMesh): string[] => {
    const errors = validateMesh(mesh, undefined, { ...EVERY_OPT_IN, checkComplexCounts: false });
    expect(errors.length).toBeGreaterThan(0);
    for (const e of errors) expect(e).toMatch(RULE_29);
    expect(validateMesh(mesh, undefined, { ...EVERY_OPT_IN, checkRadialRing: false, checkComplexCounts: false })).toEqual([]);
    return errors;
};

describe('the default reader: a one-use edge stores nothing', () => {
    for (const [name, f] of Object.entries(FRAMES)) {
        it(`${name}: a box edge reads its twin, a sheet's boundary reads itself, a free half and a wire read null`, () => {
            const { mesh, a, b, fins } = boxWithFins(f, [20]);
            // The complex of ADR-110 D5: V 10, E 15 (the upright once), F 7;
            // the cover holds the upright twice.
            expect([mesh.vertices.size, mesh.halfEdges.size / 2, mesh.faces.size]).toEqual([10, 16, 7]);
            // Two fans at each end of the upright: the box's and the fin's.
            const bound = mesh.loopWalkBound();
            for (const v of [a.vertex, b.vertex]) {
                const boxFan = collectVertexRing(v, bound, 'test');
                expect(boxFan.length).toBe(3);
                const finOut = fins[0].vertex === v ? fins[0].twin! : fins[0];
                expect(boxFan).not.toContain(finOut);
                expect(collectVertexRing(v, bound, 'test', finOut).length).toBe(2);
            }
            for (const h of mesh.halfEdges.values()) expect(h.radialNext).toBeNull();
            expect(radialNextOf(a)).toBe(b);
            expect(radialNextOf(b)).toBe(a);
            expect(collectRadialRing(a, mesh.loopWalkBound(), 'test')).toEqual([a, b]);
            expect(usesOfEdge(a, mesh.loopWalkBound(), 'test')).toEqual([a]);
            const c = fins[0];
            expect(radialNextOf(c)).toBe(c);
            expect(radialNextOf(c.twin!)).toBeNull();
            expect(collectRadialRing(c.twin!, mesh.loopWalkBound(), 'test')).toEqual([c]);
            expect(hasStoredRadialRing(a)).toBe(false);
            // A wire: no face on either side, no ring.
            const w = new HalfEdgeMesh();
            const p = w.addVertex(at(f, 0, 0, 0));
            const q = w.addVertex(at(f, 1, 0, 0));
            const wire = w.makeFaceEdge(p, q);
            expect(radialNextOf(wire)).toBeNull();
            expect(collectRadialRing(wire, w.loopWalkBound(), 'test')).toEqual([]);
            // Without a stored ring the fixture is two separate uses that
            // rule 29 has nothing to say about.
            expect(validateMesh(mesh, undefined, EVERY_OPT_IN)).toEqual([]);
        });
    }
});

describe('rule 29 passes a well-formed ring, and no other rule reports the fin', () => {
    for (const [name, f] of Object.entries(FRAMES)) {
        it(`${name}: a box edge with a fin`, () => {
            const { mesh, a, b, fins } = finFixture(f);
            const c = fins[0];
            expect(checkRadialRings(mesh)).toEqual([]);
            expect(validateMesh(mesh, undefined, EVERY_OPT_IN)).toEqual([]);
            expect(validateMesh(mesh)).toEqual([]);
            expect(collectRadialRing(a, mesh.loopWalkBound(), 'test')).toEqual([a, b, c]);
            expect(collectRadialRing(c.twin!, mesh.loopWalkBound(), 'test')).toEqual([c, a, b]);
            // One half-edge per use, running the way the asked one runs.
            const uses = usesOfEdge(a, mesh.loopWalkBound(), 'test');
            expect(uses.length).toBe(2);
            expect(uses[0]).toBe(a);
            expect(uses.every((u) => u.vertex === a.vertex)).toBe(true);
            expect(new Set(uses.flatMap((u) => [u, u.twin]))).toEqual(new Set([a, b, c, c.twin]));
            expect(usesOfEdge(c.twin!, mesh.loopWalkBound(), 'test').length).toBe(2);
            expect(hasStoredRadialRing(c.twin!)).toBe(true);
        });

        it(`${name}: a box edge with two fins, each use's faces radially next to each other`, () => {
            // Radial order about the upright: y = 2 face (−x), x = 2 face
            // (−y), the 60° fin, the 20° fin.
            const { mesh, a, b, fins } = boxWithFins(f, [20, 60]);
            link([a, b, fins[1], fins[0]]);
            expect(validateMesh(mesh, undefined, EVERY_OPT_IN)).toEqual([]);
            expect(usesOfEdge(b, mesh.loopWalkBound(), 'test').length).toBe(3);
        });
    }
});

describe('rule 29 reports a broken ring, and no other rule does', () => {
    for (const [name, f] of Object.entries(FRAMES)) {
        describe(name, () => {
            it('a member on another edge', () => {
                const { mesh, a, fins } = finFixture(f);
                // The next half-edge round the face y = 2: another edge.
                fins[0].radialNext = a.next!;
                const errors = onlyRule29(mesh);
                expect(errors.join('\n')).toMatch(/spans .* not the edge's two vertices/);
            });

            it('a ring that does not close', () => {
                const { mesh, b } = finFixture(f);
                b.radialNext = null;
                expect(onlyRule29(mesh).join('\n')).toMatch(/stores no successor \(the ring does not close\)/);
            });

            it('a member met twice', () => {
                const { mesh, b, fins } = finFixture(f);
                fins[0].radialNext = b; // a → b → c → b
                expect(onlyRule29(mesh).join('\n')).toMatch(/is met twice/);
            });

            it("a use whose other face is not in the ring", () => {
                const { mesh, a, b, fins } = finFixture(f);
                b.radialNext = null;
                link([a, fins[0]]);
                expect(onlyRule29(mesh).join('\n')).toMatch(/has a face but is not in the ring/);
            });

            it("a use whose two faces are not radially next to each other", () => {
                const { mesh, a, b, fins } = boxWithFins(f, [20, 60]);
                link([a, fins[0], b, fins[1]]);
                expect(onlyRule29(mesh).join('\n')).toMatch(/not radially next to each other/);
            });

            it('a free half in the ring', () => {
                const { mesh, a, fins } = finFixture(f);
                fins[0].twin!.radialNext = a;
                expect(onlyRule29(mesh).join('\n')).toMatch(/a free half-edge stores radialNext/);
            });

            it('a free half as a member', () => {
                const { mesh, b, fins } = finFixture(f);
                // a → b → c′ (free) → … : the walk meets the free half.
                b.radialNext = fins[0].twin;
                expect(onlyRule29(mesh).join('\n')).toMatch(/has no face \(a free half is in no ring\)/);
            });

            it('a stored ring with one use', () => {
                const { mesh, a, b } = boxWithFins(f, []);
                link([a, b]);
                expect(onlyRule29(mesh).join('\n')).toMatch(/the stored ring has one use/);
            });

            it('a successor that is not in the mesh', () => {
                const { mesh, b } = finFixture(f);
                const stray = { ...b, id: 'stray' } as HalfEdge;
                b.radialNext = stray;
                expect(onlyRule29(mesh).join('\n')).toMatch(/is not a half-edge of the mesh/);
            });
        });
    }
});

describe('save and load carry a stored ring, and only a stored one', () => {
    for (const [name, f] of Object.entries(FRAMES)) {
        it(`${name}: the key is written on the ring's three members and read back`, () => {
            const { mesh, a, b, fins } = finFixture(f);
            const saved = mesh.toJSON();
            const keyed = (saved.halfEdges as Array<Record<string, unknown>>).filter((h) => 'radialNext' in h);
            expect(new Set(keyed.map((h) => h.id))).toEqual(new Set([a.id, b.id, fins[0].id]));
            expect(keyed.find((h) => h.id === a.id)!.radialNext).toBe(b.id);
            const loaded = new HalfEdgeMesh();
            loaded.fromJSON(saved);
            const la = loaded.halfEdges.get(a.id)!;
            expect(collectRadialRing(la, loaded.loopWalkBound(), 'test').map((h) => h.id)).toEqual([a.id, b.id, fins[0].id]);
            expect(validateMesh(loaded, undefined, EVERY_OPT_IN)).toEqual([]);
            expect(JSON.stringify(loaded.toJSON())).toBe(JSON.stringify(saved));
            // The clone the snapshot command and the composer use.
            expect(JSON.stringify(mesh.clone().toJSON())).toBe(JSON.stringify(saved));
        });

        it(`${name}: a one-use mesh writes no key`, () => {
            const { mesh } = boxWithFins(f, [20]);
            const saved = JSON.stringify(mesh.toJSON());
            expect(saved).not.toContain('radialNext');
        });
    }
});

describe('a copy carries the ring', () => {
    for (const [name, f] of Object.entries(FRAMES)) {
        it(`${name}: Duplicate of the box with its fin keeps both uses; of the box alone, one`, () => {
            const { mesh } = finFixture(f);
            const all = new Set(mesh.vertices.keys());
            const before = new Set(mesh.halfEdges.keys());
            const map = mesh.duplicateEntitiesMapped(all);
            const copies = [...mesh.halfEdges.values()].filter((h) => !before.has(h.id));
            const stored = copies.filter((h) => h.radialNext);
            expect(stored.length).toBe(3);
            const ring = collectRadialRing(stored[0], mesh.loopWalkBound(), 'test');
            expect(ring.length).toBe(3);
            expect(ring.every((h) => !before.has(h.id))).toBe(true);
            expect(map.vertices.size).toBe(all.size);
            expect(validateMesh(mesh, undefined, EVERY_OPT_IN)).toEqual([]);

            // The box alone: its eight corners copy the box (the fin's base
            // pair comes along as a wire with no face, so it is no use).
            const fx = finFixture(f);
            const boxCorners = new Set([...fx.mesh.vertices.values()]
                .filter((v) => [...fx.mesh.halfEdges.values()].some((h) => h.vertex === v && h.face && h.face !== fx.fins[0].face))
                .map((v) => v.id));
            const before2 = new Set(fx.mesh.halfEdges.keys());
            fx.mesh.duplicateEntitiesMapped(boxCorners);
            const copies2 = [...fx.mesh.halfEdges.values()].filter((h) => !before2.has(h.id));
            expect(copies2.length).toBeGreaterThan(0);
            expect(copies2.some((h) => h.radialNext)).toBe(false);
            expect(checkRadialRings(fx.mesh)).toEqual([]);
        });

        it(`${name}: copyRadialRings restricts a ring to the members that keep a face`, () => {
            const { mesh, a, b, fins } = boxWithFins(f, [20, 60]);
            link([a, b, fins[1], fins[0]]);
            // Copies stand in for a duplicate: the box's use and the 20° fin keep faces, the 60° fin's face is dropped.
            const copy = new HalfEdgeMesh();
            copy.fromJSON(mesh.toJSON());
            for (const h of copy.halfEdges.values()) h.radialNext = null;
            const pairs = new Map<HalfEdge, HalfEdge>();
            for (const h of mesh.halfEdges.values()) pairs.set(h, copy.halfEdges.get(h.id)!);
            pairs.get(fins[1])!.face = null;
            copyRadialRings(pairs, mesh.loopWalkBound());
            const ca = pairs.get(a)!;
            expect(collectRadialRing(ca, copy.loopWalkBound(), 'test')).toEqual([ca, pairs.get(b), pairs.get(fins[0])]);
            expect(pairs.get(fins[1])!.radialNext).toBeNull();
        });

        it(`${name}: a closed shell split off alone keeps one use per edge`, () => {
            const { mesh, a, fins } = finFixture(f);
            const boxFaces = new Set([...mesh.faces.keys()].filter((id) => id !== fins[0].face!.id));
            const [shell] = solidShellsKeepingIds(mesh, [boxFaces]);
            expect([...shell.halfEdges.values()].some((h) => h.radialNext)).toBe(false);
            expect(radialNextOf(shell.halfEdges.get(a.id)!)).toBe(shell.halfEdges.get(a.twin!.id));
            expect(validateMesh(shell, '+1', { ...EVERY_OPT_IN, expectClosed: true })).toEqual([]);
        });
    }
});

describe('before the lazy module has loaded', () => {
    it('a stored ring is reported as unchecked, a one-use mesh as nothing, and the load registers it again', async () => {
        const f = FRAMES['axis-aligned'];
        const { mesh } = finFixture(f);
        const plain = boxWithFins(f, [20]).mesh;
        registerRadialRingImpl(null);
        try {
            expect(validateMesh(mesh, undefined, { checkRadialRing: true }))
                .toEqual(['Radial ring: a half-edge stores radialNext, and rule 29 is not loaded yet']);
            expect(validateMesh(plain, undefined, { checkRadialRing: true })).toEqual([]);
        } finally {
            registerRadialRingImpl(RADIAL_RING_IMPL);
        }
        await loadRadialRing();
        expect(radialRingImplOrNull()).toBe(RADIAL_RING_IMPL);
        expect(validateMesh(mesh, undefined, { checkRadialRing: true })).toEqual([]);
    });
});
