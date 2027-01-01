/**
 * ADR-108 Layer 4 — `SelfCrossing.ts`: a result that crosses itself is
 * found exactly, an open one is cut where it does, a closed one is left
 * and named.
 *
 * Fixtures are built by the kernel operations the tools call (Loft,
 * Revolve, Sweep, the skin's `loftBetweenEdges`), in three frames:
 * axis-aligned at the origin; rotated about a skew axis and off the
 * origin; building scale, tilted and off the origin. Ground truth is
 * closed-form (the meridian crossing of a revolved wire, the symmetry
 * plane of a mirrored loft, the line every ruling of a half-turned skin
 * passes through), never the solver under test.
 */
import { beforeAll, describe, expect, it } from 'vitest';
import { Vector3 } from '../math/linear';
import { HalfEdgeMesh, type Face, type HalfEdge } from './HalfEdgeMesh';
import { loadCommitImprint } from './CommitImprintCore';
import { findSelfCrossings, resolveSelfCrossings } from './SelfCrossing';
import { revolveOpenProfile } from './Revolve';
import { loftFaceToProfile } from './Loft';
import { sweepProfileAlongPath } from './Sweep';
import { computeSignedVolume, validateMesh } from './MeshValidator';
import { planRevolveAcrossAxis, revolveAcrossAxis } from './RevolveAcrossAxis';
import { arcFromThreePoints } from '../math/ArcMath';
import { FRAMES, handFace, type Frame } from '../math/CurveSurfaceIntersection.testutil';
import { OPTS, bytes, toLocal, topo } from './MeshCheck.testutil';

const T = 600_000;
beforeAll(async () => { await loadCommitImprint(); }, T);

const v3 = (x: number, y: number, z: number) => new Vector3(x, y, z);

/** A flat face through `pts` (local), in frame `f`. */
function flat(mesh: HalfEdgeMesh, f: Frame, pts: Vector3[]): Face {
    return handFace(mesh, pts.map((p) => f.map(p)), () => ({ kind: 'planar' }));
}

/**
 * A wire chain (1,0,0) → (3,0,2) → (3,0,0) → (0,1,2) about the local z
 * axis. Its first segment lies in a meridian plane (z = r − 1); its last
 * does not, and in the meridian half-plane it crosses the first where
 * `3t² − 11t + 4 = 0` along `(3 − 3t, t, 2t)`: at height `2t`, radius
 * `2t + 1`. Revolved a full turn, the two bands it sweeps cross along that
 * circle.
 */
const CROSS_T = (11 - Math.sqrt(73)) / 6;
const CROSS_Z = 2 * CROSS_T;
const CROSS_R = CROSS_Z + 1;
function revolvedCrossingWire(f: Frame): { mesh: HalfEdgeMesh; faces: Face[] } {
    const mesh = new HalfEdgeMesh();
    const verts = [v3(1, 0, 0), v3(3, 0, 2), v3(3, 0, 0), v3(0, 1, 2)].map((p) => mesh.addVertex(f.map(p)));
    const r = revolveOpenProfile(mesh, verts, { origin: f.map(v3(0, 0, 0)), direction: f.dir(v3(0, 0, 1)) }, 24, 2 * Math.PI);
    return { mesh, faces: r.sideFaces };
}

describe.each(FRAMES)('SelfCrossing — $name', (f: Frame) => {
    it('a revolved wire whose turns cross: every crossing found on the meridian circle, each open band cut there', () => {
        const { mesh, faces } = revolvedCrossingWire(f);
        const t0 = topo(mesh);
        const found = findSelfCrossings(mesh, faces);
        // Each of the 24 facets of the first band crosses two facets of the
        // third (the third band's facets are turned against the first's).
        expect(found).toHaveLength(48);
        for (const c of found) {
            expect(c.kind).toBe('crossing');
            expect(c.closed).toBe(false);
            const p = toLocal(f, c.at);
            // On the crossing circle, to within a facet: the height is the
            // circle's, the radius at most the 24-gon's sagitta inside it.
            expect(Math.abs(p.z - CROSS_Z)).toBeLessThan(1e-3);
            const r = Math.hypot(p.x, p.y);
            expect(r).toBeLessThanOrEqual(CROSS_R + 1e-9);
            expect(r).toBeGreaterThan(CROSS_R * Math.cos(Math.PI / 24) - 1e-9);
        }
        const res = resolveSelfCrossings(mesh, faces);
        expect(res.cutFaces).toBe(48);
        expect(res.reported).toEqual([]);
        // 48 facets each divided once by a new edge with two new vertices:
        // V + 96, E + 48 · 3 (one edge across, two boundary splits), F + 48.
        expect(topo(mesh)).toEqual({ ...t0, V: t0.V + 96, E: t0.E + 144, F: t0.F + 48 });
        expect(validateMesh(mesh, undefined, OPTS)).toEqual([]);
        // Every new edge lies at the crossing circle's height, to within
        // the facets' departure from the true bands.
        for (const h of res.edges) {
            for (const v of [h.vertex, h.twin!.vertex]) expect(Math.abs(toLocal(f, v.position).z - CROSS_Z)).toBeLessThan(0.02);
        }
    }, T);

    it('a loft whose corners pair the wrong way round: two closed crossings on its symmetry plane, resolved as the solid its surface encloses', () => {
        const mesh = new HalfEdgeMesh();
        const src = flat(mesh, f, [v3(-1, -1, -1), v3(1, -1, -1), v3(1, 1, -1), v3(-1, 1, -1)]);
        const loop = mesh.getFaceVertices(src).map((v) => toLocal(f, v.position));
        // Corner 0 ↔ 0, 1 ↔ 3, 2 ↔ 2, 3 ↔ 1: the top square walked the other way.
        const target = [loop[0], loop[3], loop[2], loop[1]].map((p) => f.map(p.clone().setZ(1)));
        loftFaceToProfile(mesh, src, target);
        const before = bytes(mesh);
        const found = findSelfCrossings(mesh, [...mesh.faces.values()]);
        expect(found).toHaveLength(2);
        // The loft is symmetric in the vertical plane through the two
        // corners paired with themselves (loop corners 0 and 2), and
        // halfway up: both crossings lie there.
        const across = (p: Vector3) => (loop[2].x - loop[0].x) * (p.y - loop[0].y) - (loop[2].y - loop[0].y) * (p.x - loop[0].x);
        for (const c of found) {
            expect(c.kind).toBe('crossing');
            expect(c.closed).toBe(true);
            const p = toLocal(f, c.at);
            expect(Math.abs(across(p))).toBeLessThan(1e-9);
            expect(Math.abs(p.z)).toBeLessThan(1e-9);
        }
        const res = resolveSelfCrossings(mesh, [...mesh.faces.values()]);
        expect(res.resolvedShells).toBe(1);
        expect(res.reported).toEqual([]);
        expect(bytes(mesh)).not.toBe(before);
        // Two lobes meeting along the crossing, each enclosing volume 2.
        expect(validateMesh(mesh)).toEqual([]);
        expect(mesh.faces.size).toBe(10);
        expect(computeSignedVolume(mesh) / f.k ** 3).toBeCloseTo(4, 9);
        expect(findSelfCrossings(mesh, [...mesh.faces.values()])).toEqual([]);
    }, T);

    it('two such lofts beside a revolved wire that crosses itself: both shells resolved, the cut bands kept, every face and edge returned live (review)', () => {
        // Resolving a shell rebuilds the mesh from its JSON, so the second
        // shell, the cut bands' pieces and their new edges were read from
        // dead objects: the second shell was left reported, the pieces and
        // edges dropped or stale.
        const { mesh, faces: band } = revolvedCrossingWire(f);
        for (const dx of [20, 30]) {
            const src = flat(mesh, f, [v3(dx - 1, -1, -1), v3(dx + 1, -1, -1), v3(dx + 1, 1, -1), v3(dx - 1, 1, -1)]);
            const loop = mesh.getFaceVertices(src).map((v) => toLocal(f, v.position));
            loftFaceToProfile(mesh, src, [loop[0], loop[3], loop[2], loop[1]].map((p) => f.map(p.clone().setZ(1))));
        }
        const res = resolveSelfCrossings(mesh, [...mesh.faces.values()]);
        expect(res.resolvedShells).toBe(2);
        expect(res.cutFaces).toBe(48);
        expect(res.reported).toEqual([]);
        expect(validateMesh(mesh, undefined, OPTS)).toEqual([]);
        // Every face now standing is returned, as the live object.
        expect(res.faces).toHaveLength(mesh.faces.size);
        for (const x of res.faces) expect(mesh.faces.get(x.id)).toBe(x);
        expect(res.faces.length).toBe(band.length + 48 + 2 * 10);
        expect(res.edges.length).toBeGreaterThanOrEqual(48);
        for (const h of res.edges) expect(mesh.halfEdges.get(h.id)).toBe(h);
    }, T);

    it('a sweep round a U-turn narrower than its profile: closed crossings, reported', () => {
        const mesh = new HalfEdgeMesh();
        const prof = flat(mesh, f, [v3(-1, -1, 0), v3(1, -1, 0), v3(1, 1, 0), v3(-1, 1, 0)]);
        const a = mesh.addVertex(f.map(v3(0, 0, 0)));
        const b = mesh.makeEdgeVertex(a, f.map(v3(0, 0, 10)));
        const c = mesh.makeEdgeVertex(b.vertex, f.map(v3(1, 0, 10)));
        const d = mesh.makeEdgeVertex(c.vertex, f.map(v3(1, 0, 0)));
        const facesBefore = new Set(mesh.faces.keys());
        sweepProfileAlongPath(mesh, prof, [b.edge, c.edge, d.edge], { tightPath: 'one-shell' });
        expect(validateMesh(mesh, '+1')).toEqual([]);
        const made = [...mesh.faces.values()].filter((x) => !facesBefore.has(x.id) || x.id === prof.id);
        const found = findSelfCrossings(mesh, made);
        expect(found.length).toBeGreaterThan(0);
        expect(found.every((x) => x.closed)).toBe(true);
        // Every crossing lies inside the swept tube: within the profile's
        // half-diagonal (√2) of the path.
        const path = [v3(0, 0, 0), v3(0, 0, 10), v3(1, 0, 10), v3(1, 0, 0)];
        const toPath = (p: Vector3) => Math.min(...path.slice(1).map((q, i) => {
            const a = path[i], ab = q.clone().sub(a);
            const t = Math.max(0, Math.min(1, p.clone().sub(a).dot(ab) / ab.lengthSq()));
            return p.distanceTo(a.clone().addScaledVector(ab, t));
        }));
        for (const x of found) expect(toPath(toLocal(f, x.at))).toBeLessThanOrEqual(Math.SQRT2 + 1e-9);
    }, T);

    it('a skin whose rails run half a turn apart: its rulings cross on the line they all meet', () => {
        const mesh = new HalfEdgeMesh();
        const a0 = mesh.addVertex(f.map(v3(1, 0, 0))), a1 = mesh.addVertex(f.map(v3(-1, 0, 0)));
        const ra = mesh.makeArcEdge(a0, a1, arcFromThreePoints(a0.position, f.map(v3(0, 1, 0)), a1.position));
        const b0 = mesh.addVertex(f.map(v3(-1, 0, 1))), b1 = mesh.addVertex(f.map(v3(1, 0, 1)));
        const rb = mesh.makeArcEdge(b0, b1, arcFromThreePoints(b0.position, f.map(v3(0, -1, 1)), b1.position));
        // Rail A at angle πu, rail B at π(1 + u): every ruling passes
        // through the axis halfway up, (0, 0, ½) local.
        const face = mesh.loftBetweenEdges(ra, rb.twin as HalfEdge)!;
        expect(face).toBeTruthy();
        const found = findSelfCrossings(mesh, [face]);
        expect(found).toHaveLength(1);
        expect(found[0].kind).toBe('rulings');
        const p = toLocal(f, found[0].at);
        expect(Math.hypot(p.x, p.y)).toBeLessThan(1e-6);
        expect(Math.abs(p.z - 0.5)).toBeLessThan(1e-6);
        // A face cannot be cut against itself: reported, mesh untouched.
        const before = bytes(mesh);
        const res = resolveSelfCrossings(mesh, [face]);
        expect(res.reported.map((x) => x.kind)).toEqual(['rulings']);
        expect(bytes(mesh)).toBe(before);
    }, T);

    it('controls: a plain loft, a plain revolve, a skin whose rails pair the same way, and two solids across an axis find nothing', () => {
        const box = new HalfEdgeMesh();
        const s = flat(box, f, [v3(0, 0, 0), v3(2, 0, 0), v3(2, 2, 0), v3(0, 2, 0)]);
        loftFaceToProfile(box, s, box.getFaceVertices(s).map((v) => f.map(toLocal(f, v.position).add(v3(0.5, 0.2, 3)))));
        expect(findSelfCrossings(box, [...box.faces.values()])).toEqual([]);

        const rev = new HalfEdgeMesh();
        const verts = [v3(1, 0, 0), v3(3, 0, 1), v3(2, 0, 3)].map((p) => rev.addVertex(f.map(p)));
        const r = revolveOpenProfile(rev, verts, { origin: f.map(v3(0, 0, 0)), direction: f.dir(v3(0, 0, 1)) }, 24, 2 * Math.PI);
        expect(findSelfCrossings(rev, r.sideFaces)).toEqual([]);

        const skin = new HalfEdgeMesh();
        const a0 = skin.addVertex(f.map(v3(1, 0, 0))), a1 = skin.addVertex(f.map(v3(-1, 0, 0)));
        const ra = skin.makeArcEdge(a0, a1, arcFromThreePoints(a0.position, f.map(v3(0, 1, 0)), a1.position));
        const b0 = skin.addVertex(f.map(v3(-1, 0, 1))), b1 = skin.addVertex(f.map(v3(1, 0, 1)));
        const rb = skin.makeArcEdge(b0, b1, arcFromThreePoints(b0.position, f.map(v3(0, 1, 1)), b1.position));
        const sk = skin.loftBetweenEdges(ra, rb)!;
        expect(findSelfCrossings(skin, [sk])).toEqual([]);

        const across = new HalfEdgeMesh();
        const g = flat(across, f, [v3(-1, 0, 0), v3(2, 0, 0), v3(2, 0, 1), v3(-1, 0, 1)]);
        const axis = { origin: f.map(v3(0, 0, -1)), direction: f.dir(v3(0, 0, 1)) };
        const pl = planRevolveAcrossAxis(across, { kind: 'face', face: g }, axis);
        if (pl.kind !== 'plan') throw new Error(pl.message);
        const made = revolveAcrossAxis(across, pl.plan, axis, 24, 2 * Math.PI);
        // Two closed shells overlapping: they composite, they do not cross "themselves".
        expect(findSelfCrossings(across, made.faces)).toEqual([]);
    }, T);
});
