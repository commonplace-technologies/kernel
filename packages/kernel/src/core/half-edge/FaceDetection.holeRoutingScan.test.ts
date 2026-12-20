/**
 * `detectFace`'s ADR-006 H2 enclosing-face scan — count-based scaling gate
 * and the soundness contract of its box prefilter.
 *
 * The scan used to call `pointInFaceTrimmed` on every face in the mesh for
 * every closed loop, so authoring N disjoint faces made ~N²/2 containment
 * tests (measured 2026-09-16: 500 / 1k / 2k / 4k quads = 0.1 / 0.36 / 1.4 /
 * 5.8 s, ~90% of it inside the containment predicate). `faceMayContainPoint`
 * now drops faces that provably cannot contain the sample point first.
 *
 * Counts, not wall-clock (the count-gate precedent): deterministic on a
 * loaded runner, and they isolate the narrowing from every other cost.
 */
import { describe, it, expect } from 'vitest';
import { Vector3 } from '../math/linear';
import { HalfEdgeMesh, type Face, type HalfEdge } from './HalfEdgeMesh';
import type { ArcCurve } from './EdgeCurve';
import { addCuboidShell, closeBottomFromNullFaceLoop } from './CuboidBuilder';
import { getHoleRoutingScanStats, _resetHoleRoutingScanStats } from './FaceDetection';
import { faceMayContainPoint } from './FacePrefilter';
import { sampleHalfEdgeUniform } from './EdgeTessellation';

function addQuad(mesh: HalfEdgeMesh, corners: Vector3[]): void {
    const v0 = mesh.addVertex(corners[0]);
    let prev = v0;
    for (let i = 1; i < corners.length; i++) {
        prev = mesh.makeEdgeVertex(prev, corners[i]).vertex;
    }
    mesh.makeFaceEdge(prev, v0); // closes the loop → detectFace fires
}

/** Same layout as `buildDisjointQuads` in `HalfEdgeMesh.bulkPerf.test.ts`. */
function buildDisjointQuads(count: number): HalfEdgeMesh {
    const mesh = new HalfEdgeMesh();
    for (let i = 0; i < count; i++) {
        const x0 = (i % 100) * 2;
        const y0 = Math.floor(i / 100) * 2;
        addQuad(mesh, [
            new Vector3(x0, y0, 0), new Vector3(x0 + 1, y0, 0),
            new Vector3(x0 + 1, y0 + 1, 0), new Vector3(x0, y0 + 1, 0),
        ]);
    }
    return mesh;
}

describe('detectFace H2 enclosing-face scan — containment tests stay bounded per loop', () => {
    it('disjoint quads: containment tests per scan do not grow with the face count', () => {
        const perSize: { n: number; scans: number; tests: number }[] = [];
        for (const n of [100, 200, 400, 800]) {
            _resetHoleRoutingScanStats();
            const mesh = buildDisjointQuads(n);
            expect(mesh.faces.size).toBe(n);
            const { scans, containmentTests } = getHoleRoutingScanStats();
            perSize.push({ n, scans, tests: containmentTests });
        }
        for (const { n, scans, tests } of perSize) {
            // One scan per closed loop.
            expect(scans).toBe(n);
            // No quad's box reaches its neighbor (1-unit gaps), so no scan
            // needs a containment test at all. Unnarrowed, this is
            // n·(n−1)/2 — 4 950 at n = 100, 319 600 at n = 800.
            expect(tests).toBeLessThanOrEqual(scans);
        }
        // Linear: 8× the quads costs at most 8× the tests.
        const small = perSize[0];
        const large = perSize[perSize.length - 1];
        expect(large.tests).toBeLessThanOrEqual(8 * small.tests + large.n);
    });

    it('quads inside one host face: each scan tests only the host, and every loop still hole-routes', () => {
        const N = 40;
        _resetHoleRoutingScanStats();
        const mesh = new HalfEdgeMesh();
        addQuad(mesh, [
            new Vector3(-1, -1, 0), new Vector3(2 * N + 1, -1, 0),
            new Vector3(2 * N + 1, 2, 0), new Vector3(-1, 2, 0),
        ]);
        const host = Array.from(mesh.faces.values())[0];
        for (let i = 0; i < N; i++) {
            addQuad(mesh, [
                new Vector3(2 * i, 0, 0), new Vector3(2 * i + 1, 0, 0),
                new Vector3(2 * i + 1, 1, 0), new Vector3(2 * i, 1, 0),
            ]);
        }
        const { scans, containmentTests } = getHoleRoutingScanStats();
        expect(scans).toBe(N + 1);
        // The host is the first face iterated and contains every sample, so
        // each scan stops after exactly one test. Unnarrowed this is the
        // same — the ordering already favored the host — so this case
        // pins semantics (first match unchanged), not the speed-up.
        expect(containmentTests).toBe(N);
        expect(host.innerLoops.length).toBe(N);
    });
});

// ---------------------------------------------------------------------------
// Soundness: the prefilter never rejects a face the predicate accepts.
// ---------------------------------------------------------------------------

/** Deterministic LCG so a failure is reproducible. */
function rng(seed: number): () => number {
    let s = seed >>> 0;
    return () => {
        s = (Math.imul(s, 1664525) + 1013904223) >>> 0;
        return s / 0x1_0000_0000;
    };
}

function digonCylinder(r: number, h: number): HalfEdgeMesh {
    const mesh = new HalfEdgeMesh();
    const v1 = mesh.addVertex(new Vector3(r, 0, h));
    const v2 = mesh.addVertex(new Vector3(-r, 0, h));
    const arc = (s: number): ArcCurve => ({
        type: 'arc', center: new Vector3(0, 0, h), normal: new Vector3(0, 0, 1),
        radius: r, startAngle: s, sweepAngle: Math.PI, refAxis: new Vector3(1, 0, 0),
    });
    mesh.makeArcEdge(v1, v2, arc(0));
    mesh.makeArcEdge(v1, v2, arc(Math.PI), false, true);
    const disk = Array.from(mesh.faces.values())[0];
    const bot = disk.outerLoop!.twin!;
    mesh.extrudeFace(disk, -h);
    closeBottomFromNullFaceLoop(mesh, bot);
    return mesh;
}

function monogonCylinder(r: number, h: number): HalfEdgeMesh {
    const mesh = new HalfEdgeMesh();
    const { face: disk } = mesh.makeCircleEdge(new Vector3(0, 0, 0), r, new Vector3(0, 0, 1));
    const bot = disk.outerLoop!.twin!;
    mesh.extrudeFace(disk, h);
    closeBottomFromNullFaceLoop(mesh, bot);
    return mesh;
}

/**
 * Candidate query points for a face: its boundary samples, points on its
 * surface (rail blends for ruled faces, corner blends otherwise), and those
 * jittered by a few containment tolerances — the band where a too-tight
 * box would first go wrong — plus points scattered around its bounds.
 */
function probePoints(mesh: HalfEdgeMesh, face: Face, rand: () => number): Vector3[] {
    const boundary: Vector3[] = [];
    for (const he of mesh.getFaceHalfEdges(face, 'outer')) {
        boundary.push(...sampleHalfEdgeUniform(he, 9));
    }
    const onSurface: Vector3[] = [...boundary];
    const s = face.surface as { kind: string; railA?: HalfEdge; railB?: HalfEdge };
    for (let i = 0; i < 60; i++) {
        if (s.railA && s.railB) {
            const a = sampleHalfEdgeUniform(s.railA, 33);
            const b = sampleHalfEdgeUniform(s.railB, 33);
            const k = Math.floor(rand() * 33);
            onSurface.push(a[k].clone().lerp(b[32 - k], rand()));
            onSurface.push(a[k].clone().lerp(b[k], rand()));
        }
        const p = boundary[Math.floor(rand() * boundary.length)];
        const q = boundary[Math.floor(rand() * boundary.length)];
        onSurface.push(p.clone().lerp(q, rand()));
    }
    const lo = new Vector3(Infinity, Infinity, Infinity);
    const hi = new Vector3(-Infinity, -Infinity, -Infinity);
    for (const p of boundary) { lo.min(p); hi.max(p); }
    const size = hi.clone().sub(lo);
    // Jitter at the flag-OFF absolute tolerance, and at the flag-ON
    // scale-relative bands (a percent or so of the face's extent).
    const reach = Math.max(size.x, size.y, size.z);
    const jitter = [1e-7, 1e-6, 3e-6, 3e-3 * reach, 1e-2 * reach, 3e-2 * reach];
    const out: Vector3[] = [];
    for (const p of onSurface) {
        out.push(p);
        for (const eps of jitter) {
            out.push(p.clone().add(new Vector3(rand() - 0.5, rand() - 0.5, rand() - 0.5).multiplyScalar(2 * eps)));
        }
    }
    // Around the face's bounds, then well clear of them.
    for (let i = 0; i < 80; i++) {
        const spread = i < 40 ? 0.2 : 3;
        out.push(new Vector3(
            lo.x - spread * reach + rand() * (size.x + 2 * spread * reach),
            lo.y - spread * reach + rand() * (size.y + 2 * spread * reach),
            lo.z - spread * reach + rand() * (size.z + 2 * spread * reach),
        ));
    }
    return out;
}

function fixtures(): { name: string; mesh: HalfEdgeMesh }[] {
    const list: { name: string; mesh: HalfEdgeMesh }[] = [];
    for (const [scale, offset] of [[1, 0], [1e-3, 0], [50, 1e4]] as const) {
        const mesh = new HalfEdgeMesh();
        const P = (x: number, y: number, z: number) =>
            new Vector3(offset + scale * x, offset + scale * y, scale * z);
        addQuad(mesh, [P(0, 0, 0), P(1, 0, 0), P(1, 1, 0), P(0, 1, 0)]);
        // Tilted, non-axis-aligned quad.
        addQuad(mesh, [P(3, 0, 0), P(4, 0.3, 0.5), P(3.7, 1.3, 1.2), P(2.7, 1, 0.7)]);
        // Non-convex L.
        addQuad(mesh, [P(6, 0, 0), P(8, 0, 0), P(8, 1, 0), P(7, 1, 0), P(7, 2, 0), P(6, 2, 0)]);
        // Host with a routed hole.
        addQuad(mesh, [P(10, 0, 0), P(14, 0, 0), P(14, 4, 0), P(10, 4, 0)]);
        addQuad(mesh, [P(11, 1, 0), P(12, 1, 0), P(12, 2, 0), P(11, 2, 0)]);
        list.push({ name: `planar sketch faces ×${scale} @${offset}`, mesh });
    }
    const shell = new HalfEdgeMesh();
    addCuboidShell(shell, { min: new Vector3(0, 0, 0), max: new Vector3(10, 10, 5) });
    list.push({ name: 'cuboid shell', mesh: shell });
    list.push({ name: 'digon cylinder', mesh: digonCylinder(5, 8) });
    list.push({ name: 'monogon cylinder', mesh: monogonCylinder(3, 4) });
    list.push({ name: 'monogon cylinder at building scale', mesh: monogonCylinder(20, 30) });
    const disk = new HalfEdgeMesh();
    disk.makeCircleEdge(new Vector3(2, -1, 0.5), 1.5, new Vector3(0.3, 0.2, 1).normalize());
    list.push({ name: 'tilted circle', mesh: disk });
    return list;
}

describe('faceMayContainPoint — never rejects a face pointInFaceTrimmed accepts', () => {
    it('holds on planar, holed, shell, arc-bounded and ruled faces across scales', () => {
        const rand = rng(1600);
        let accepted = 0;
        let rejected = 0;
        const rejectedBy = new Map<string, number>();
        for (const { name, mesh } of fixtures()) {
            for (const face of mesh.faces.values()) {
                for (const p of probePoints(mesh, face, rand)) {
                    const inside = mesh.pointInFaceTrimmed(p, face);
                    const maybe = faceMayContainPoint(p, face);
                    if (inside && !maybe) {
                        throw new Error(
                            `${name}: face ${face.id} (${face.surface.kind}) accepts ` +
                            `(${p.x}, ${p.y}, ${p.z}) but the prefilter rejected it`,
                        );
                    }
                    if (inside) accepted++;
                    if (!maybe) {
                        rejected++;
                        rejectedBy.set(name, (rejectedBy.get(name) ?? 0) + 1);
                    }
                }
            }
        }
        // Both sides of the implication are exercised, so it is not vacuous.
        expect(accepted).toBeGreaterThan(1000);
        expect(rejected).toBeGreaterThan(1000);
        // …and on every fixture family, so the box is exercised on arc and
        // ruled faces rather than gated off everywhere but plain polygons.
        for (const { name } of fixtures()) expect(rejectedBy.get(name) ?? 0).toBeGreaterThan(0);
    });

    it('rejects every other face of a disjoint grid for a far sample point', () => {
        const mesh = buildDisjointQuads(50);
        const probe = new Vector3(0.5, 0.5, 0);
        const kept = Array.from(mesh.faces.values()).filter((f) => faceMayContainPoint(probe, f));
        expect(kept.length).toBe(1);
        expect(mesh.pointInFaceTrimmed(probe, kept[0])).toBe(true);
    });

    it('rejects a point far off the face, as the predicate does', () => {
        // The near-collinear-triple pentagon: before that fix the
        // orient3d escape accepted a point 500 units below this 2 × 2
        // face, which kept the prefilter off. Now the
        // escape only fires against the face's own plane, so both agree.
        const mesh = new HalfEdgeMesh();
        addQuad(mesh, [
            new Vector3(0, 0, 0), new Vector3(1, 0, 0), new Vector3(2, 0, 1e-7),
            new Vector3(2, 2, 0), new Vector3(0, 2, 0),
        ]);
        const face = Array.from(mesh.faces.values())[0];
        const far = new Vector3(0.5, 0, -500);
        expect(mesh.pointInFaceTrimmed(far, face)).toBe(false);
        expect(faceMayContainPoint(far, face)).toBe(false);
        // The near point on the face is kept by both.
        const near = new Vector3(0.5, 0.5, 0);
        expect(mesh.pointInFaceTrimmed(near, face)).toBe(true);
        expect(faceMayContainPoint(near, face)).toBe(true);
    });
});
