/**
 * Kernel output must not depend on the random uuids.
 *
 * Half-edge ids are `uuidv4()`, random per run. Canonical-half picks used
 * to compare them (`he.id > he.twin.id`), so which half of a pair a scan
 * kept was a per-run coin flip, and where the algorithm was orientation-
 * or order-sensitive the OUTPUT flipped with it (a circle across a rectangle edge came out F=2 or
 * F=3 at random). The picks now go through `CanonicalHalfEdge.ts`.
 *
 * The A/B: the uuid module is pinned to a counter, and each fixture is
 * authored twice — once with ids ASCENDING in creation order, once
 * DESCENDING. Every `a.id > b.id` comparison therefore answers opposite
 * ways in the two runs while nothing else changes. The signatures below
 * read only geometry and creation order (never an id's value), so they
 * must come out identical. Each fixture here differed between the two
 * streams before the fix (verified by reverting it).
 */
import { describe, it, expect, vi } from 'vitest';
import { Vector3 } from '../math/linear';
import { HalfEdgeMesh, type HalfEdge } from './HalfEdgeMesh';
import { validateMesh } from './MeshValidator';
import { mergeTriangles } from './MergeTriangles';
import { canonicalHalfByPosition, isFirstHalfOfPair } from './CanonicalHalfEdge';
import { sketchDrawSegment } from '../arrangement/ArrangementFaceSync';
import { arcFromThreePoints } from '../math/ArcMath';

const uuidState = vi.hoisted(() => ({ n: 0, descending: false }));
// New kernel ids come from `EntityId.ts` (ADR-122 P3); they draw on the
// same pinned stream, so the ids interleave as they did under `uuidv4`.
vi.mock('./EntityId', async (importOriginal) => {
    const v4 = () => {
        const n = uuidState.n++;
        const key = uuidState.descending ? 1e12 - n : n;
        return `id1740-${key.toString(36).padStart(10, '0')}`;
    };
    return { ...await importOriginal<typeof import('./EntityId')>(), newEntityId: () => v4(), randomUuid: () => v4() };
});

/** Creation index of an id minted by the mock — the same in both streams. */
function creationIndex(id: string): number {
    const key = parseInt(id.slice('id1740-'.length), 36);
    return uuidState.descending ? 1e12 - key : key;
}

/** Author with ids ascending, then descending; return both signatures. */
function underBothStreams(build: () => string): [string, string] {
    uuidState.n = 0;
    uuidState.descending = false;
    const asc = build();
    uuidState.n = 0;
    uuidState.descending = true;
    const desc = build();
    uuidState.descending = false;
    return [asc, desc];
}

// ── Frames: the XY plane, and a rotated off-origin plane ──────────────
type Frame = (x: number, y: number) => Vector3;
const XY: Frame = (x, y) => new Vector3(x, y, 0);
const ROTATED: Frame = (() => {
    const o = new Vector3(13.7, -4.2, 6.1);
    const u = new Vector3(0.36, 0.48, -0.8).normalize();
    const w = new Vector3(0.8, -0.6, 0).cross(u).normalize();
    const v = w.clone().cross(u).normalize();
    return (x, y) => o.clone().addScaledVector(u, x).addScaledVector(v, y);
})();
const FRAMES: [string, Frame][] = [['XY plane', XY], ['rotated off-origin plane', ROTATED]];

const fmt = (x: number) => (Math.abs(x) < 5e-7 ? 0 : x).toFixed(6);
const pt = (v: { x: number; y: number; z?: number }) =>
    `${fmt(v.x)},${fmt(v.y)}${v.z === undefined ? '' : `,${fmt(v.z)}`}`;

/**
 * Everything observable about a mesh that does not read an id's value:
 * per-face loops as position cycles (start-normalized, direction kept),
 * each face's creation index (which face SURVIVES an op is observable),
 * the validator's findings with ids masked, and the half-edge map in
 * iteration order as origin→destination positions (which half an op
 * split or created is observable).
 */
function meshSignature(mesh: HalfEdgeMesh): string {
    const faces: string[] = [];
    for (const f of mesh.faces.values()) {
        const loops = [f.outerLoop, ...f.innerLoops].filter((l): l is HalfEdge => !!l).map((start) => {
            const pts: string[] = [];
            let h: HalfEdge | null = start;
            let steps = 0;
            do {
                pts.push(pt(h.vertex.position));
                h = h.next;
            } while (h && h !== start && ++steps < 10_000);
            let lo = 0;
            for (let i = 1; i < pts.length; i++) if (pts[i] < pts[lo]) lo = i;
            return pts.slice(lo).concat(pts.slice(0, lo)).join(' ');
        });
        faces.push(`#${creationIndex(f.id)} ${f.surface.kind} [${loops.join(' | ')}]`);
    }
    faces.sort();
    const errors = validateMesh(mesh).map((e) => e.replace(/id1740-[0-9a-z]+/g, '<id>')).sort();
    const halfEdges = [...mesh.halfEdges.values()]
        .map((h) => `${h.twin ? pt(h.twin.vertex.position) : '-'}>${pt(h.vertex.position)}`);
    return [
        `V=${mesh.vertices.size} E=${mesh.halfEdges.size / 2} F=${mesh.faces.size}`,
        ...faces,
        `errors: ${errors.join(' ; ')}`,
        `half-edges: ${halfEdges.join(' ')}`,
    ].join('\n');
}

// ── Fixtures ──────────────────────────────────────────────────────────
function rectangle(mesh: HalfEdgeMesh, F: Frame): void {
    const rect = [[-2, -1], [1, -1], [1, 1], [-2, 1]].map(([x, y]) => mesh.addVertex(F(x, y)));
    for (let i = 0; i < 4; i++) sketchDrawSegment(mesh, rect[i], rect[(i + 1) % 4]);
}

/** The fixture: a three-arc circle (r = 0.5) across a rectangle edge. */
function circleAcrossRectangleEdge(F: Frame, cx: number, cy: number, phaseDeg: number): HalfEdgeMesh {
    const mesh = new HalfEdgeMesh();
    rectangle(mesh, F);
    const at = (deg: number) => {
        const t = ((deg + phaseDeg) * Math.PI) / 180;
        return F(cx + 0.5 * Math.cos(t), cy + 0.5 * Math.sin(t));
    };
    const starts = [-90, 30, 150];
    const vs = starts.map((d) => mesh.addVertex(at(d)));
    for (let k = 0; k < 3; k++) {
        const arc = arcFromThreePoints(at(starts[k]), at(starts[k] + 60), at(starts[k] + 120));
        if (!arc) throw new Error('degenerate arc fixture');
        mesh.makeArcEdgeWithCrossings(vs[k], vs[(k + 1) % 3], arc, true);
    }
    return mesh;
}

/** A line drawn across a rectangle, crossing two of its edges. */
function lineAcrossRectangle(F: Frame): HalfEdgeMesh {
    const mesh = new HalfEdgeMesh();
    rectangle(mesh, F);
    sketchDrawSegment(mesh, mesh.addVertex(F(-3, 0.2)), mesh.addVertex(F(2, -0.3)));
    return mesh;
}

describe('kernel output does not depend on the uuid stream', () => {
    for (const [frameName, F] of FRAMES) {
        describe(frameName, () => {
            // Pre-fix: right-edge 45° and bottom-edge 0° came out F=3 under
            // one stream and F=2 under the other (the coin flip).
            for (const [where, cx, cy, phase] of [
                ['right edge, phase 45°', 0.8, 0, 45],
                ['right edge, phase 90°', 0.8, 0, 90],
                ['bottom edge, phase 0°', -0.5, -0.8, 0],
                ['bottom edge, phase 30°', -0.5, -0.8, 30],
            ] as const) {
                it(`a circle across a rectangle's ${where} (makeArcEdgeWithCrossings)`, () => {
                    const [asc, desc] = underBothStreams(
                        () => meshSignature(circleAcrossRectangleEdge(F, cx, cy, phase)),
                    );
                    expect(desc).toBe(asc);
                });
            }

            // Pre-fix: same topology, but `splitEdgesByCutter` split the
            // opposite half of each crossed edge under the other stream.
            it('a line across a rectangle (makeFaceEdgeWithCrossings)', () => {
                const [asc, desc] = underBothStreams(() => meshSignature(lineAcrossRectangle(F)));
                expect(desc).toBe(asc);
            });
        });
    }

    // Pre-fix: `findEligibleEdge` took the first pair whose SMALLER-id half
    // it met, so which shared edge KEF dissolved (and which face survived)
    // followed the ids. XY only: the rotated-plane strip does not form its
    // triangles through this authoring path, so it would test nothing.
    it('merging a triangulated strip (mergeTriangles)', () => {
        const build = () => {
            const mesh = new HalfEdgeMesh();
            const n = 4;
            const bot = Array.from({ length: n + 1 }, (_, i) => mesh.addVertex(XY(i, 0)));
            const top = Array.from({ length: n + 1 }, (_, i) => mesh.addVertex(XY(i, 1)));
            for (let i = 0; i < n; i++) {
                sketchDrawSegment(mesh, bot[i], bot[i + 1]);
                sketchDrawSegment(mesh, top[i], top[i + 1]);
            }
            for (let i = 0; i <= n; i++) sketchDrawSegment(mesh, bot[i], top[i]);
            for (let i = 0; i < n; i++) sketchDrawSegment(mesh, bot[i], top[i + 1]);
            expect(mesh.faces.size).toBe(2 * n); // the fixture is really triangles
            mergeTriangles(mesh, new Set(mesh.faces.keys()));
            return meshSignature(mesh);
        };
        const [asc, desc] = underBothStreams(build);
        expect(desc).toBe(asc);
    });
});

describe('CanonicalHalfEdge helpers', () => {
    function segment(a: Vector3, b: Vector3): HalfEdge {
        const mesh = new HalfEdgeMesh();
        return mesh.makeFaceEdge(mesh.addVertex(a), mesh.addVertex(b), true);
    }

    it('canonicalHalfByPosition is antisymmetric and picks the lexicographically-smaller origin', () => {
        for (const [a, b] of [
            [new Vector3(0, 0, 0), new Vector3(1, 0, 0)],
            [new Vector3(2, 5, 1), new Vector3(2, -5, 1)],
            [new Vector3(3, 3, 9), new Vector3(3, 3, -9)],
        ]) {
            for (const descending of [false, true]) {
                uuidState.descending = descending;
                const he = segment(a, b);
                const pick = canonicalHalfByPosition(he);
                expect(canonicalHalfByPosition(he.twin!)).toBe(pick);
                const origin = pick.twin!.vertex.position;
                const dest = pick.vertex.position;
                const lower = origin.x !== dest.x ? origin.x < dest.x
                    : origin.y !== dest.y ? origin.y < dest.y : origin.z < dest.z;
                expect(lower).toBe(true);
            }
        }
        uuidState.descending = false;
    });

    it('isFirstHalfOfPair keeps the half met first, whatever the ids', () => {
        for (const descending of [false, true]) {
            uuidState.descending = descending;
            const he = segment(new Vector3(0, 0, 0), new Vector3(1, 1, 0));
            const seen = new Set<HalfEdge>();
            expect(isFirstHalfOfPair(he.twin!, seen)).toBe(true);
            expect(isFirstHalfOfPair(he, seen)).toBe(false);
        }
        uuidState.descending = false;
    });
});
