/**
 * Closing edges drawn between two wire rails ("ladder
 * rungs") must form faces in ANY plane, not only on the z=0 sketch plane.
 *
 * Root cause: when a rung lands on a rail vertex that already carries two
 * rail edges, that vertex becomes a degree-3 ALL-WIRE fan. With no face to
 * inherit an orientation from, `legacyTangentPlaneSortAndRelink` took the
 * fan's reference normal from the cross product of the first non-collinear
 * pair of outgoing edges the rotation walk surfaced. The plane was right;
 * the SIGN was an accident of edge order — a bottom-rail vertex crosses
 * (−x, +y) and a top-rail vertex crosses (−x, −y), so the two ends of a
 * rung rotated in opposite senses. With an inconsistent rotation system
 * the `.next` walk from the rung goes round the outside of the ladder
 * instead of round the cell, and the quad never closes. `validateMesh`
 * was clean throughout (nothing is corrupt — the faces are just missing).
 *
 * Fix: an all-wire fan's edge-pair normal is oriented canonically, as a
 * function of the plane alone (`canonicalizePlaneNormal`), so every wire
 * fan in a plane rotates the same way.
 *
 * The matrix: n = 1…4 cells × five frames (XY at z=0, XY at z=6.1, tilted
 * about X, the vertical XZ plane, a rotated off-origin frame) × both entry
 * points (`makeFaceEdgeWithCrossings` = the legacy cascade;
 * `sketchDrawSegment` = the line tool entry, which routes z=0 draws to the
 * ADR-080 arrangement sync and declines to legacy elsewhere) × several draw
 * orders.
 */
import { describe, it, expect } from 'vitest';
import { Vector3 } from '../math/linear';
import { HalfEdgeMesh } from './HalfEdgeMesh';
import type { Vertex } from './HalfEdgeMesh';
import { validateMesh } from './MeshValidator';
import { sketchDrawSegment } from '../arrangement/ArrangementFaceSync';
import { canonicalizePlaneNormal } from '../math/CanonicalPlaneOrientation';
import { kernelLine } from './KernelLine.testutil';
import { calculateNewellVector } from './MeshNormals';

type Frame = { name: string; map: (x: number, y: number) => Vector3 };

const FRAMES: Frame[] = [
    { name: 'XY z=0', map: (x, y) => new Vector3(x, y, 0) },
    { name: 'XY z=6.1', map: (x, y) => new Vector3(x, y, 6.1) },
    { name: 'tilted about X (0.4 rad)', map: (x, y) => new Vector3(x, y * Math.cos(0.4), y * Math.sin(0.4)) },
    { name: 'vertical XZ', map: (x, y) => new Vector3(x, 0, y) },
    {
        // Orthonormal axes (cos, 0.6·sin, 0.8·sin) and (0, 0.8, −0.6),
        // offset from the origin — no axis-aligned component anywhere.
        name: 'rotated off-origin',
        map: (x, y) => {
            const c = Math.cos(0.7);
            const s = Math.sin(0.7);
            return new Vector3(3 + x * c, -2 + 0.6 * s * x + 0.8 * y, 4 + 0.8 * s * x - 0.6 * y);
        },
    },
];

function frameNormal(f: Frame): Vector3 {
    const o = f.map(0, 0);
    return f.map(1, 0).sub(o).cross(f.map(0, 1).sub(o)).normalize();
}

type Draw = (mesh: HalfEdgeMesh, a: Vertex, b: Vertex) => void;
const ENTRY_POINTS: Array<{ name: string; draw: Draw }> = [
    { name: 'kernelLine', draw: (m, a, b) => { kernelLine(m, a, b); } },
    { name: 'sketchDrawSegment', draw: (m, a, b) => { sketchDrawSegment(m, a, b); } },
];

/** A step of a draw order: a rail segment, a rung, or a diagonal. */
type Step =
    | { kind: 'bot' | 'top'; i: number; reversed?: boolean }
    | { kind: 'rung'; i: number; reversed?: boolean }
    | { kind: 'diag'; i: number };

interface Order {
    name: string;
    steps: (n: number) => Step[];
    /**
     * Does the FIRST face close through an all-wire degree-3 fan? Then its
     * winding comes from the fan orientation and must be canonical. When
     * the first loop closes through degree-2 vertices only (n = 1, or the
     * outline of a two-cell strip), both sides of the closing edge are
     * equally short and the winding follows its draw direction instead —
     * still consistent across the sheet, which every case asserts.
     */
    canonicalWinding: (n: number) => boolean;
}

const rails = (n: number, reversed = false): Step[] =>
    Array.from({ length: n }, (_, i) => [
        { kind: 'bot' as const, i, reversed },
        { kind: 'top' as const, i, reversed },
    ]).flat();
const rungs = (idx: number[], reversed = false): Step[] => idx.map((i) => ({ kind: 'rung' as const, i, reversed }));
const diags = (n: number): Step[] => Array.from({ length: n }, (_, i) => ({ kind: 'diag' as const, i }));
const range = (k: number): number[] => Array.from({ length: k }, (_, i) => i);

const ORDERS: Order[] = [
    {
        name: 'rails, then rungs 0…n, then diagonals (the issue repro)',
        steps: (n) => [...rails(n), ...rungs(range(n + 1)), ...diags(n)],
        canonicalWinding: (n) => n >= 2,
    },
    {
        name: 'rails and rungs reversed in direction',
        steps: (n) => [...rails(n, true), ...rungs(range(n + 1), true), ...diags(n)],
        canonicalWinding: (n) => n >= 2,
    },
    {
        name: 'rungs in scrambled order (outer rungs first, inner rungs split the span)',
        steps: (n) => {
            const idx = range(n + 1);
            const scrambled = [...idx.filter((i) => i % 2 === 0).reverse(), ...idx.filter((i) => i % 2 === 1)];
            return [...rails(n), ...rungs(scrambled), ...diags(n)];
        },
        // n = 2 draws rungs 2, 0 first: that outline closes through the
        // degree-2 middle vertices.
        canonicalWinding: (n) => n >= 3,
    },
    {
        name: 'interleaved: each rung drawn before the rails past it',
        steps: (n) => [
            ...range(n).flatMap((i) => [
                { kind: 'rung' as const, i },
                { kind: 'bot' as const, i },
                { kind: 'top' as const, i },
            ]),
            { kind: 'rung', i: n },
            ...diags(n),
        ],
        // The first cell closes through degree-2 vertices only, so its
        // winding follows the closing edge's draw direction; every later
        // cell inherits it through the face-bound fans. Consistent, but
        // not necessarily canonical.
        canonicalWinding: () => false,
    },
];

function runOrder(frame: Frame, draw: Draw, order: Order, n: number) {
    const mesh = new HalfEdgeMesh();
    const bot: Vertex[] = [];
    const top: Vertex[] = [];
    for (let i = 0; i <= n; i++) {
        bot.push(mesh.addVertex(frame.map(i, 0)));
        top.push(mesh.addVertex(frame.map(i, 1)));
    }
    const drawnRungs = new Set<number>();
    const perRung: Array<{ got: number; want: number }> = [];
    for (const s of order.steps(n)) {
        if (s.kind === 'bot' || s.kind === 'top') {
            const r = s.kind === 'bot' ? bot : top;
            if (s.reversed) draw(mesh, r[s.i + 1], r[s.i]);
            else draw(mesh, r[s.i], r[s.i + 1]);
        } else if (s.kind === 'rung') {
            if (s.reversed) draw(mesh, top[s.i], bot[s.i]);
            else draw(mesh, bot[s.i], top[s.i]);
            drawnRungs.add(s.i);
            // Every order here draws the rails between two rungs before
            // the later of them, so the bounded regions are exactly the
            // gaps between consecutive drawn rungs — k rungs, k − 1 faces
            // (two non-adjacent rungs already enclose the span between
            // them; a rung drawn inside that span then SPLITS it).
            const want = Math.max(0, drawnRungs.size - 1);
            perRung.push({ got: mesh.faces.size, want });
        } else {
            draw(mesh, bot[s.i], top[s.i + 1]);
        }
    }
    return { mesh, perRung };
}

function eulerChi(mesh: HalfEdgeMesh): number {
    let holes = 0;
    for (const f of mesh.faces.values()) holes += f.innerLoops.length;
    return mesh.vertices.size - mesh.halfEdges.size / 2 + mesh.faces.size - holes;
}

describe('rung quads between wire rails close in every plane', () => {
    for (const entry of ENTRY_POINTS) {
        for (const frame of FRAMES) {
            for (const order of ORDERS) {
                describe(`${entry.name} · ${frame.name} · ${order.name}`, () => {
                    for (const n of [1, 2, 3, 4]) {
                        it(`n = ${n}`, () => {
                            const { mesh, perRung } = runOrder(frame, entry.draw, order, n);

                            expect(perRung.map((r) => r.got)).toEqual(perRung.map((r) => r.want));
                            expect(mesh.faces.size).toBe(2 * n);
                            expect(validateMesh(mesh)).toEqual([]);
                            expect(eulerChi(mesh)).toBe(1);

                            const N = frameNormal(frame);
                            const signs = [...mesh.faces.values()].map((f) =>
                                Math.sign(calculateNewellVector(mesh, mesh.getFaceVertices(f)).dot(N)),
                            );
                            expect(signs.every((s) => s !== 0)).toBe(true);
                            // Every face wound the same way: one sheet, one side up.
                            expect(new Set(signs).size).toBe(1);
                            if (order.canonicalWinding(n)) {
                                // …and that way is the plane's canonical orientation.
                                const canonical = canonicalizePlaneNormal(N.clone());
                                expect(signs[0]).toBe(Math.sign(canonical.dot(N)));
                            }
                        });
                    }
                });
            }
        }
    }
});

describe('canonicalizePlaneNormal', () => {
    it('orients by the first significant component in the order Z, Y, X', () => {
        expect(canonicalizePlaneNormal(new Vector3(0, 0, -1)).toArray()).toEqual([-0, -0, 1]);
        expect(canonicalizePlaneNormal(new Vector3(0.6, 0, -0.8)).z).toBeCloseTo(0.8);
        expect(canonicalizePlaneNormal(new Vector3(0, -1, 0)).y).toBe(1);
        expect(canonicalizePlaneNormal(new Vector3(-1, 0, 0)).x).toBe(1);
    });

    it('ignores a roundoff-sized component — a 45° vertical wall orients the same from either noisy side', () => {
        const s = Math.SQRT1_2;
        // Two fans on the same wall, their edge-pair normals pointing
        // opposite ways and carrying opposite-signed roundoff in z.
        const a = canonicalizePlaneNormal(new Vector3(s, -s, 1e-16));
        const b = canonicalizePlaneNormal(new Vector3(-s, s, 3e-17));
        expect(a.x).toBe(b.x);
        expect(a.y).toBe(b.y);
        expect(a.y).toBeGreaterThan(0);
    });

    it('is sign-invariant: n and −n canonicalize to the same vector', () => {
        const n = new Vector3(-0.64, 0.46, 0.61).normalize();
        const a = canonicalizePlaneNormal(n.clone());
        const b = canonicalizePlaneNormal(n.clone().negate());
        expect(a.toArray()).toEqual(b.toArray());
    });
});
