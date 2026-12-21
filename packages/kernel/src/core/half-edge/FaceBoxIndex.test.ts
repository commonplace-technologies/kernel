/**
 * `FaceBoxIndex.ts`: the enclosing-face scan's candidates, kept between
 * scans. Two contracts: the scan's work per closed loop no longer grows with
 * the face count (counts, not wall-clock, as the other count gates), and the
 * candidates are exactly the faces the full scan would keep, in its order,
 * after any edit.
 */
import { describe, it, expect } from 'vitest';
import { Vector3 } from '../math/linear';
import { HalfEdgeMesh, type Face } from './HalfEdgeMesh';
import type { ArcCurve } from './EdgeCurve';
import { getHoleRoutingScanStats, _resetHoleRoutingScanStats } from './FaceDetection';
import { faceMayContainPoint } from './FacePrefilter';
import { enclosingFaceCandidates } from './FaceBoxIndex';
import { displaceVertices } from '../verbs/VertexPlacement';
import { setEdgeCurve } from './RadialRingCore';

function addLoop(mesh: HalfEdgeMesh, corners: Vector3[]): void {
    const v0 = mesh.addVertex(corners[0]);
    let prev = v0;
    for (let i = 1; i < corners.length; i++) prev = mesh.makeEdgeVertex(prev, corners[i]).vertex;
    mesh.makeFaceEdge(prev, v0);
}

function square(x: number, y: number, size: number, z = 0): Vector3[] {
    return [
        new Vector3(x, y, z), new Vector3(x + size, y, z),
        new Vector3(x + size, y + size, z), new Vector3(x, y + size, z),
    ];
}

/** The faces the full scan keeps for `p`, in its order. */
function fullScan(mesh: HalfEdgeMesh, p: Vector3): Face[] {
    return [...mesh.faces.values()].filter((f) => f.outerLoop && faceMayContainPoint(p, f));
}

/** The faces the indexed scan keeps for `p`, in its order. */
function indexedScan(mesh: HalfEdgeMesh, p: Vector3): Face[] {
    const candidates = enclosingFaceCandidates(mesh, p);
    expect(candidates).not.toBeNull();
    return (candidates ?? []).filter((f) => f.outerLoop && faceMayContainPoint(p, f));
}

/** Deterministic LCG so a failure is reproducible. */
function lcg(seed: number): () => number {
    let s = seed >>> 0;
    return () => {
        s = (Math.imul(s, 1664525) + 1013904223) >>> 0;
        return s / 2 ** 32;
    };
}

function expectSameAsFullScan(mesh: HalfEdgeMesh, rand: () => number, probes: number): number {
    let kept = 0;
    for (let i = 0; i < probes; i++) {
        const p = new Vector3(rand() * 44 - 2, rand() * 44 - 2, rand() < 0.6 ? 0 : Math.floor(rand() * 10));
        const want = fullScan(mesh, p).map((f) => f.id);
        expect(indexedScan(mesh, p).map((f) => f.id)).toEqual(want);
        kept += want.length;
    }
    return kept;
}

describe('FaceBoxIndex: the enclosing-face scan stays bounded per closed loop', () => {
    it('authoring N separate faces walks O(N) face loops, not O(N²)', () => {
        const perSize: { n: number; scans: number; boxTests: number }[] = [];
        for (const n of [100, 400, 1600]) {
            _resetHoleRoutingScanStats();
            const mesh = new HalfEdgeMesh();
            const row = Math.ceil(Math.sqrt(n));
            for (let i = 0; i < n; i++) addLoop(mesh, square((i % row) * 2, Math.floor(i / row) * 2, 1));
            expect(mesh.faces.size).toBe(n);
            const { scans, boxTests } = getHoleRoutingScanStats();
            perSize.push({ n, scans, boxTests });
        }
        for (const { n, scans, boxTests } of perSize) {
            expect(scans).toBe(n);
            // Each scan tests the few faces whose box shares the sample's
            // grid cell. Unindexed this is n·(n−1)/2: 1,279,200 at 1,600.
            expect(boxTests).toBeLessThanOrEqual(4 * n);
        }
    });
});

describe('FaceBoxIndex: the candidates are the full scan\'s, in its order', () => {
    it('on a grid of faces of mixed sizes, nested and overlapping', () => {
        const mesh = new HalfEdgeMesh();
        const rand = lcg(7);
        addLoop(mesh, square(-1, -1, 42)); // a host under everything
        for (let i = 0; i < 120; i++) {
            const size = rand() < 0.1 ? 6 + rand() * 10 : 0.3 + rand() * 1.5;
            addLoop(mesh, square(rand() * 38, rand() * 38, size, rand() < 0.2 ? 1 : 0));
        }
        expect(expectSameAsFullScan(mesh, rand, 400)).toBeGreaterThan(100);
    });

    it('after vertices move, faces are erased, and new faces are drawn', () => {
        const mesh = new HalfEdgeMesh();
        const rand = lcg(11);
        for (let i = 0; i < 80; i++) addLoop(mesh, square((i % 9) * 4, Math.floor(i / 9) * 4, 2));
        expectSameAsFullScan(mesh, rand, 100);
        for (let round = 0; round < 6; round++) {
            // Move one corner of some faces a little, and lift whole faces
            // off the plane and across the grid (their boxes change cells).
            const faces0 = [...mesh.faces.values()].filter((f) => f.outerLoop);
            for (let k = 0; k < 8; k++) {
                const f = faces0[Math.floor(rand() * faces0.length)];
                if (!mesh.faces.has(f.id)) continue;
                const vs = mesh.getFaceVertices(f);
                if (rand() < 0.5) {
                    const v = vs[Math.floor(rand() * vs.length)];
                    displaceVertices(mesh, new Set([v.id]), new Vector3(rand() * 0.6 - 0.3, rand() * 0.6 - 0.3, 0), null);
                } else {
                    const lift = new Vector3(rand() * 20 - 10, rand() * 20 - 10, 3 + round);
                    displaceVertices(mesh, new Set(vs.map((v) => v.id)), lift, null);
                }
            }
            expectSameAsFullScan(mesh, rand, 60);
            // Erase a few faces and draw a few new ones.
            const faces = [...mesh.faces.values()];
            const gone = new Set<string>();
            for (let k = 0; k < 3; k++) gone.add(faces[Math.floor(rand() * faces.length)].id);
            mesh.deleteEntities(gone);
            for (let k = 0; k < 3; k++) addLoop(mesh, square(rand() * 36, rand() * 36, 0.5 + rand() * 3));
            expectSameAsFullScan(mesh, rand, 60);
        }
    });

    it('a face whose edge is bent into an arc is boxed again, arc and all', () => {
        const mesh = new HalfEdgeMesh();
        for (let i = 0; i < 20; i++) addLoop(mesh, square(i * 3, 0, 1));
        // Bend one edge of the last square into an arc bulging well past it.
        const face = [...mesh.faces.values()].at(-1)!;
        const he = face.outerLoop!;
        const a = he.twin!.vertex.position;
        const b = he.vertex.position;
        const mid = a.clone().add(b).multiplyScalar(0.5);
        const radius = a.distanceTo(b) / 2;
        const far = new Vector3(0.5, 0.5, 0);
        expect(enclosingFaceCandidates(mesh, far)).not.toContain(face);
        const arc: ArcCurve = {
            type: 'arc', center: mid, radius, normal: new Vector3(0, 0, 1),
            startAngle: 0, sweepAngle: Math.PI, refAxis: a.clone().sub(mid).normalize(),
        };
        setEdgeCurve(he, arc);
        // Near the arc's apex (a quarter turn from `refAxis`).
        const bulge = mid.clone().add(new Vector3(0, 0, 1).cross(arc.refAxis).multiplyScalar(0.9 * radius));
        expect(enclosingFaceCandidates(mesh, bulge)).toContain(face);
        const rand = lcg(5);
        for (const p of [far, bulge, mid]) {
            expect(indexedScan(mesh, p).map((f) => f.id)).toEqual(fullScan(mesh, p).map((f) => f.id));
        }
        expect(enclosingFaceCandidates(mesh, far)).not.toContain(face);
        expectSameAsFullScan(mesh, rand, 100);
    });

    it('declines (the caller scans every face) when an entity the journal cannot see is in the mesh', () => {
        const mesh = new HalfEdgeMesh();
        addLoop(mesh, square(0, 0, 1));
        const face = [...mesh.faces.values()][0];
        mesh.faces.set('literal', { ...face, id: 'literal' } as Face);
        expect(enclosingFaceCandidates(mesh, new Vector3(0.5, 0.5, 0))).toBeNull();
    });
});
