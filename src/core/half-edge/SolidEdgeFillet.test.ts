/**
 * ADR-108 K9 row 3 — a fillet on an edge of a closed solid
 * (`SolidEdgeFillet.ts`).
 *
 * Truth never comes from the code under test:
 *
 * - **Volume** is the closed form (the prism less, or plus, the
 *   cross-section `r²·(cot(α/2) − (π − α)/2)` times the edge's length),
 *   compared with an independent divergence-theorem sum over the mesh's
 *   faces, each curved boundary walked at 4,000 points from the arc's own
 *   numbers.
 * - **On the cylinder:** every point of the rounded face (the kernel's
 *   strip and its rails) is at distance `r` from the axis the closed form
 *   gives.
 * - **Tangency:** the rounded face's normal along each tangent line (the
 *   kernel's `normalAt` at `u = 0` and `u = 1`) is the flat neighbor's
 *   normal, to `1e-9`.
 *
 * Three frames: axis-aligned; rotated about a skew axis and off the
 * origin; building scale, rotated and off the origin.
 */
import { describe, expect, it } from 'vitest';
import { Euler, Quaternion, Vector3 } from '../math/linear';
import { HalfEdgeMesh, type Face, type HalfEdge } from './HalfEdgeMesh';
import { addPolygonPrismShell } from './CuboidBuilder';
import { computeEulerPoincareCounts, validateMesh } from './MeshValidator';
import { normalAt, tessellateRuledFace } from './RuledSurface';
import { sampleHalfEdgeAtParameters } from './EdgeTessellation';
import type { ArcCurve, EllipseCurve } from './EdgeCurve';
import {
    ellipseRailsSupported,
    filletSolidEdge,
    readSolidFilletEdge,
    type SolidFilletRefusal,
    type SolidFilletResult,
} from './SolidEdgeFillet';
import { calculateNewellVector } from './MeshNormals';

interface Frame {
    name: string;
    s: number;
    map: (p: Vector3) => Vector3;
    /** The linear part only (directions). */
    dir: (p: Vector3) => Vector3;
}

const rigid = (euler: Euler, t: Vector3, s: number): Pick<Frame, 'map' | 'dir'> => {
    const q = new Quaternion().setFromEuler(euler);
    return {
        map: (p) => p.clone().multiplyScalar(s).applyQuaternion(q).add(t),
        dir: (p) => p.clone().applyQuaternion(q).normalize(),
    };
};

const FRAMES: Frame[] = [
    { name: 'axis-aligned', s: 1, map: (p) => p.clone(), dir: (p) => p.clone().normalize() },
    { name: 'skew-rotated, off-origin', s: 1, ...rigid(new Euler(0.7, -0.4, 1.1), new Vector3(137.5, -62.25, 41.125), 1) },
    { name: 'building scale, tilted, off-origin', s: 40, ...rigid(new Euler(-0.3, 0.9, 2.2), new Vector3(-820, 1400, 260), 40) },
];

/** Every opt-in rule on (20 coplanar fold, 22 loop membership, 23 face liveness, 11 rotation closure). */
const STRICT = {
    expectClosed: true,
    checkRotationClosure: true,
    checkCoplanarFold: true,
    checkLoopMembership: true,
    checkFaceLiveness: true,
} as const;

/** A closed prism over a local base polygon (z = 0), raised `h` along local +z. */
function prism(frame: Frame, base: ReadonlyArray<readonly [number, number]>, h: number): HalfEdgeMesh {
    const mesh = new HalfEdgeMesh();
    addPolygonPrismShell(mesh, base.map(([x, y]) => frame.map(new Vector3(x, y, 0))), h * frame.s);
    return mesh;
}

function edgeBetween(mesh: HalfEdgeMesh, frame: Frame, a: [number, number, number], b: [number, number, number]): HalfEdge {
    const tol = 1e-7 * frame.s;
    const va = mesh.findVertexAt(frame.map(new Vector3(...a)), tol);
    const vb = mesh.findVertexAt(frame.map(new Vector3(...b)), tol);
    if (!va || !vb) throw new Error('fixture: corner missing');
    const he = mesh.findHalfEdge(va, vb);
    if (!he) throw new Error('fixture: edge missing');
    return he;
}

// --- Independent volume ----------------------------------------------------

/** A point of an arc, from its own numbers. */
function arcPoint(arc: ArcCurve, t: number): Vector3 {
    const th = arc.startAngle + t * arc.sweepAngle;
    const bi = arc.normal.clone().cross(arc.refAxis);
    return arc.center.clone()
        .addScaledVector(arc.refAxis, arc.radius * Math.cos(th))
        .addScaledVector(bi, arc.radius * Math.sin(th));
}

/** A point of an ellipse, from its own numbers: `c + U cos θ + V sin θ`. */
function ellipsePoint(e: EllipseCurve, t: number): Vector3 {
    const th = e.startAngle + t * e.sweepAngle;
    return e.center.clone().addScaledVector(e.axisU, Math.cos(th)).addScaledVector(e.axisV, Math.sin(th));
}

const DENSE = 4000;

/** A half-edge's points from its origin to its destination, arcs at DENSE points. */
function densePath(he: HalfEdge): Vector3[] {
    const o = he.twin!.vertex.position;
    const d = he.vertex.position;
    if (he.curve.type === 'line') return [o.clone(), d.clone()];
    let at: (t: number) => Vector3;
    if (he.curve.type === 'arc') {
        const arc = he.curve;
        at = (t) => arcPoint(arc, t);
    } else if (he.curve.type === 'ellipse') {
        const e = he.curve;
        at = (t) => ellipsePoint(e, t);
    } else {
        throw new Error(`volume: unexpected curve ${he.curve.type}`);
    }
    const forward = at(0).distanceTo(o) < at(1).distanceTo(o);
    const pts: Vector3[] = [];
    for (let i = 0; i <= DENSE; i++) pts.push(at(forward ? i / DENSE : 1 - i / DENSE));
    return pts;
}

function loopEdges(start: HalfEdge): HalfEdge[] {
    const out: HalfEdge[] = [];
    let h = start;
    do {
        out.push(h);
        h = h.next!;
    } while (h !== start && out.length < 10_000);
    return out;
}

const tri = (a: Vector3, b: Vector3, c: Vector3) => a.dot(b.clone().cross(c)) / 6;

/**
 * Σ over a triangulated, consistently wound closed surface of
 * `a·(b × c)/6`. Flat faces: a fan over each densified loop (exact for any
 * simple polygon, signed). A four-sided face with two arcs opposite: the
 * strip between them (rulings straight).
 */
function denseVolume(mesh: HalfEdgeMesh): number {
    let vol = 0;
    for (const face of mesh.faces.values()) {
        const edges = loopEdges(face.outerLoop!);
        const conic = (e: HalfEdge) => e.curve.type === 'arc' || e.curve.type === 'ellipse';
        const arcs = edges.filter(conic);
        const twoRails = edges.length === 4 && arcs.length === 2 && conic(edges[0]) === conic(edges[2]);
        const flat = !twoRails || (() => {
            // Coplanar arcs (a flat annular strip) are flat.
            if (arcs[0].curve.type !== 'arc' || arcs[1].curve.type !== 'arc') return false;
            const a = arcs[0].curve;
            const b = arcs[1].curve;
            return a.normal.clone().cross(b.normal).length() < 1e-9
                && Math.abs(a.center.clone().sub(b.center).dot(a.normal)) < 1e-9;
        })();
        if (!flat) {
            const i0 = conic(edges[0]) ? 0 : 1;
            const ra = densePath(edges[i0]);
            const rb = densePath(edges[i0 + 2]).reverse();
            for (let i = 0; i < ra.length - 1; i++) {
                vol += tri(ra[i], ra[i + 1], rb[i + 1]) + tri(ra[i], rb[i + 1], rb[i]);
            }
            continue;
        }
        for (const start of [face.outerLoop!, ...face.innerLoops]) {
            const pts: Vector3[] = [];
            for (const e of loopEdges(start)) pts.push(...densePath(e).slice(0, -1));
            for (let i = 1; i < pts.length - 1; i++) vol += tri(pts[0], pts[i], pts[i + 1]);
        }
    }
    return vol;
}

/** The cross-section a fillet of radius r takes off (or adds) at angle α. */
const section = (r: number, alpha: number) => r * r * (1 / Math.tan(alpha / 2) - (Math.PI - alpha) / 2);

// --- Shared checks --------------------------------------------------------

function faceNormal(mesh: HalfEdgeMesh, face: Face): Vector3 {
    return calculateNewellVector(mesh, mesh.getFaceVertices(face)).normalize();
}

/**
 * Validator-clean, counts, the rounded face on the cylinder, tangent to
 * both neighbors, its rails arcs of radius r.
 */
function expectGoodFillet(
    mesh: HalfEdgeMesh,
    result: SolidFilletResult | SolidFilletRefusal,
    axisPoint: Vector3,
    axisDir: Vector3,
    r: number,
    scale: number,
): SolidFilletResult {
    if ('ok' in result) throw new Error(`refused: ${result.message}`);
    expect(validateMesh(mesh, '+1', STRICT)).toEqual([]);
    const face = result.face;
    expect(face.surface.kind).toBe('ruled');
    const surf = face.surface as Extract<Face['surface'], { kind: 'ruled' }>;
    expect(['arc', 'ellipse']).toContain(surf.railA.curve.type);
    expect(['arc', 'ellipse']).toContain(surf.railB.curve.type);

    const offAxis = (p: Vector3) => {
        const d = p.clone().sub(axisPoint);
        return d.sub(axisDir.clone().multiplyScalar(d.dot(axisDir))).length();
    };
    const tol = 1e-9 * scale;
    // Rails: on the cylinder.
    const params = Array.from({ length: 33 }, (_, i) => i / 32);
    for (const rail of [surf.railA, surf.railB]) {
        if (rail.curve.type === 'arc') expect(rail.curve.radius).toBeCloseTo(r, 9);
        for (const p of sampleHalfEdgeAtParameters(rail, params)) expect(Math.abs(offAxis(p) - r)).toBeLessThan(tol);
    }
    // The kernel's own strip: on the cylinder.
    const strip = tessellateRuledFace(face, 1e-4 * scale);
    expect(strip).not.toBeNull();
    const pos = strip!.positions;
    for (let i = 0; i < pos.length; i += 3) {
        expect(Math.abs(offAxis(new Vector3(pos[i], pos[i + 1], pos[i + 2])) - r)).toBeLessThan(tol);
    }
    // Tangency: along each ruling (u = 0, u = 1) the normal is the
    // neighbor's, at both ends and the middle.
    const neighbors = [...new Set(loopEdges(face.outerLoop!).map((e) => e.twin!.face!))]
        .filter((f) => f !== face);
    const rulings = loopEdges(face.outerLoop!).filter((e) => e.curve.type === 'line');
    expect(rulings).toHaveLength(2);
    for (const u of [0, 1]) {
        const pu = sampleHalfEdgeAtParameters(surf.railA, [u])[0];
        const ruling = rulings.find((e) => e.vertex.position.distanceTo(pu) < tol
            || e.twin!.vertex.position.distanceTo(pu) < tol);
        expect(ruling).toBeDefined();
        const flat = ruling!.twin!.face!;
        expect(neighbors).toContain(flat);
        const nf = faceNormal(mesh, flat);
        for (const v of [0, 0.5, 1]) {
            const n = normalAt(mesh, face, u, v);
            expect(n.clone().cross(nf).length()).toBeLessThan(1e-9);
            expect(n.dot(nf)).toBeGreaterThan(0);
        }
        // Implicit: from the axis to the tangent line is the plane's normal.
        for (const p of [ruling!.vertex.position, ruling!.twin!.vertex.position]) {
            const radial = p.clone().sub(axisPoint);
            radial.sub(axisDir.clone().multiplyScalar(radial.dot(axisDir))).divideScalar(r);
            expect(radial.clone().cross(nf).length()).toBeLessThan(1e-9);
        }
    }
    return result;
}

// --- Fixtures ---------------------------------------------------------------

const W = 3;
const D = 2;
const H = 1.5;
const BOX: ReadonlyArray<readonly [number, number]> = [[0, 0], [W, 0], [W, D], [0, D]];

describe('solid-edge fillet — a box edge', () => {
    for (const frame of FRAMES) {
        const s = frame.s;

        it(`${frame.name}: the top front edge becomes a quarter-round, volume and topology exact`, () => {
            const mesh = prism(frame, BOX, H);
            expect(validateMesh(mesh, '+1', STRICT)).toEqual([]);
            const r = 0.4;
            const edge = edgeBetween(mesh, frame, [0, 0, H], [W, 0, H]);
            const result = filletSolidEdge(mesh, edge, r * s);
            expectGoodFillet(
                mesh, result,
                frame.map(new Vector3(0, r, H - r)), frame.dir(new Vector3(1, 0, 0)),
                r * s, s,
            );
            expect(computeEulerPoincareCounts(mesh)).toEqual({ V: 10, E: 15, F: 7, H: 0, C: 1, G: 0 });
            const truth = (W * D * H - W * section(r, Math.PI / 2)) * s ** 3;
            expect(Math.abs(denseVolume(mesh) - truth) / truth).toBeLessThan(1e-8);
        });

        it(`${frame.name}: a vertical edge, then all four (a rounded-rectangle prism)`, () => {
            const mesh = prism(frame, BOX, H);
            const r = 0.5;
            const corners: Array<[number, number, number, number]> = [
                // corner x, y, axis offset signs
                [0, 0, 1, 1], [W, 0, -1, 1], [W, D, -1, -1], [0, D, 1, -1],
            ];
            corners.forEach(([x, y, sx, sy], k) => {
                const edge = edgeBetween(mesh, frame, [x, y, 0], [x, y, H]);
                expectGoodFillet(
                    mesh, filletSolidEdge(mesh, edge, r * s),
                    frame.map(new Vector3(x + sx * r, y + sy * r, 0)), frame.dir(new Vector3(0, 0, 1)),
                    r * s, s,
                );
                const truth = (W * D * H - (k + 1) * H * section(r, Math.PI / 2)) * s ** 3;
                expect(Math.abs(denseVolume(mesh) - truth) / truth).toBeLessThan(1e-8);
            });
            expect(computeEulerPoincareCounts(mesh)).toEqual({ V: 16, E: 24, F: 10, H: 0, C: 1, G: 0 });
            // Top and bottom are four lines and four arcs each.
            const caps = [...mesh.faces.values()].filter((f) => loopEdges(f.outerLoop!).length === 8);
            expect(caps).toHaveLength(2);
        });

        it(`${frame.name}: every one of the twelve edges, one at a time`, () => {
            const corners = [[0, 0], [W, 0], [W, D], [0, D]] as const;
            const edges: Array<[[number, number, number], [number, number, number], Vector3, Vector3]> = [];
            const r = 0.3;
            for (let i = 0; i < 4; i++) {
                const [x0, y0] = corners[i];
                const [x1, y1] = corners[(i + 1) % 4];
                const inward = new Vector3(-(y1 - y0), x1 - x0, 0).normalize();
                for (const z of [0, H]) {
                    const up = z === 0 ? 1 : -1;
                    edges.push([[x0, y0, z], [x1, y1, z],
                        new Vector3(x0, y0, z).addScaledVector(inward, r).add(new Vector3(0, 0, up * r)),
                        new Vector3(x1 - x0, y1 - y0, 0)]);
                }
                const out = new Vector3();
                const prev = corners[(i + 3) % 4];
                const toPrev = new Vector3(prev[0] - x0, prev[1] - y0, 0).normalize();
                const toNext = new Vector3(x1 - x0, y1 - y0, 0).normalize();
                out.set(x0, y0, 0).addScaledVector(toPrev, r).addScaledVector(toNext, r);
                edges.push([[x0, y0, 0], [x0, y0, H], out, new Vector3(0, 0, 1)]);
            }
            expect(edges).toHaveLength(12);
            for (const [a, b, axisLocal, dirLocal] of edges) {
                const mesh = prism(frame, BOX, H);
                const edge = edgeBetween(mesh, frame, a, b);
                expectGoodFillet(
                    mesh, filletSolidEdge(mesh, edge, r * s),
                    frame.map(axisLocal), frame.dir(dirLocal), r * s, s,
                );
                const len = new Vector3(...a).distanceTo(new Vector3(...b));
                const truth = (W * D * H - len * section(r, Math.PI / 2)) * s ** 3;
                expect(Math.abs(denseVolume(mesh) - truth) / truth).toBeLessThan(1e-8);
            }
        });

        it(`${frame.name}: two parallel edges of the top, one after the other`, () => {
            const mesh = prism(frame, BOX, H);
            const r = 0.35;
            filletSolidEdge(mesh, edgeBetween(mesh, frame, [0, 0, H], [W, 0, H]), r * s);
            const back = edgeBetween(mesh, frame, [W, D, H], [0, D, H]);
            expectGoodFillet(
                mesh, filletSolidEdge(mesh, back, r * s),
                frame.map(new Vector3(0, D - r, H - r)), frame.dir(new Vector3(1, 0, 0)), r * s, s,
            );
            expect(computeEulerPoincareCounts(mesh)).toEqual({ V: 12, E: 18, F: 8, H: 0, C: 1, G: 0 });
            const truth = (W * D * H - 2 * W * section(r, Math.PI / 2)) * s ** 3;
            expect(Math.abs(denseVolume(mesh) - truth) / truth).toBeLessThan(1e-8);
        });

        it(`${frame.name}: save and load give back the same mesh`, () => {
            const mesh = prism(frame, BOX, H);
            const built = filletSolidEdge(mesh, edgeBetween(mesh, frame, [0, 0, H], [W, 0, H]), 0.4 * s);
            if ('ok' in built) throw new Error(built.message);
            const json = JSON.stringify(mesh.toJSON());
            const copy = new HalfEdgeMesh();
            copy.fromJSON(JSON.parse(json));
            expect(validateMesh(copy, '+1', STRICT)).toEqual([]);
            expect(JSON.stringify(copy.toJSON())).toBe(json);
            expect(denseVolume(copy)).toBeCloseTo(denseVolume(mesh), 9);
        });
    }
});

describe('solid-edge fillet — other dihedral angles, convex and concave', () => {
    for (const frame of FRAMES) {
        const s = frame.s;

        it(`${frame.name}: a 60° edge (a triangular prism)`, () => {
            const side = 4;
            const base: Array<[number, number]> = [[0, 0], [side, 0], [side / 2, side * Math.sqrt(3) / 2]];
            const mesh = prism(frame, base, H);
            const r = 0.5;
            const edge = edgeBetween(mesh, frame, [0, 0, 0], [0, 0, H]);
            const reading = readSolidFilletEdge(mesh, edge);
            expect(reading.ok && reading.convex).toBe(true);
            expectGoodFillet(
                mesh, filletSolidEdge(mesh, edge, r * s),
                frame.map(new Vector3(Math.sqrt(3) * r, r, 0)), frame.dir(new Vector3(0, 0, 1)), r * s, s,
            );
            const area = side * side * Math.sqrt(3) / 4;
            const truth = (area * H - H * section(r, Math.PI / 3)) * s ** 3;
            expect(Math.abs(denseVolume(mesh) - truth) / truth).toBeLessThan(1e-8);
        });

        it(`${frame.name}: a 120° edge (a hexagonal prism)`, () => {
            const R = 2;
            const base: Array<[number, number]> = [];
            for (let k = 0; k < 6; k++) base.push([R * Math.cos(k * Math.PI / 3), R * Math.sin(k * Math.PI / 3)]);
            const mesh = prism(frame, base, H);
            const r = 0.4;
            const edge = edgeBetween(mesh, frame, [R, 0, 0], [R, 0, H]);
            // The axis is on the line to the center, r / sin 60° in.
            const axis = new Vector3(R - r / Math.sin(Math.PI / 3), 0, 0);
            expectGoodFillet(
                mesh, filletSolidEdge(mesh, edge, r * s),
                frame.map(axis), frame.dir(new Vector3(0, 0, 1)), r * s, s,
            );
            const area = 3 * Math.sqrt(3) / 2 * R * R;
            const truth = (area * H - H * section(r, 2 * Math.PI / 3)) * s ** 3;
            expect(Math.abs(denseVolume(mesh) - truth) / truth).toBeLessThan(1e-8);
        });

        it(`${frame.name}: a concave edge (the inside corner of an L) adds material`, () => {
            const base: Array<[number, number]> = [[0, 0], [4, 0], [4, 2], [2, 2], [2, 4], [0, 4]];
            const mesh = prism(frame, base, H);
            const r = 0.5;
            const edge = edgeBetween(mesh, frame, [2, 2, 0], [2, 2, H]);
            const reading = readSolidFilletEdge(mesh, edge);
            expect(reading.ok && !reading.convex).toBe(true);
            expectGoodFillet(
                mesh, filletSolidEdge(mesh, edge, r * s),
                frame.map(new Vector3(2 + r, 2 + r, 0)), frame.dir(new Vector3(0, 0, 1)), r * s, s,
            );
            expect(computeEulerPoincareCounts(mesh)).toEqual({ V: 14, E: 21, F: 9, H: 0, C: 1, G: 0 });
            const truth = (12 * H + H * section(r, Math.PI / 2)) * s ** 3;
            expect(Math.abs(denseVolume(mesh) - truth) / truth).toBeLessThan(1e-8);
        });

        it(`${frame.name}: a concave edge along the top of an L`, () => {
            // The L's step, lying on its side: the L is in the xz-plane
            // (wound so its normal is +y) and raised 2 along +y. The edge
            // is where the low top (z = 1) meets the riser (x = 1).
            const L: Array<[number, number]> = [[0, 3], [1, 3], [1, 1], [4, 1], [4, 0], [0, 0]];
            const mesh = new HalfEdgeMesh();
            addPolygonPrismShell(mesh, L.map(([x, z]) => frame.map(new Vector3(x, 0, z))), 2 * s);
            expect(validateMesh(mesh, '+1', STRICT)).toEqual([]);
            const r = 0.3;
            const edge = edgeBetween(mesh, frame, [1, 0, 1], [1, 2, 1]);
            const reading = readSolidFilletEdge(mesh, edge);
            expect(reading.ok && !reading.convex).toBe(true);
            expectGoodFillet(
                mesh, filletSolidEdge(mesh, edge, r * s),
                frame.map(new Vector3(1 + r, 0, 1 + r)), frame.dir(new Vector3(0, 1, 0)), r * s, s,
            );
            const truth = (6 * 2 + 2 * section(r, Math.PI / 2)) * s ** 3;
            expect(Math.abs(denseVolume(mesh) - truth) / truth).toBeLessThan(1e-8);
        });
    }
});

/**
 * End faces not square to the edge cut the cylinder in ellipses, and the
 * rounded face's rails are those ellipses. That needs ADR-107 slice 2
 * (an ellipse as a rail of a ruled face); until it is in, the
 * same fixtures are refused (`end-face-not-square`, below).
 */
const OBLIQUE = ellipseRailsSupported(new HalfEdgeMesh());

/**
 * Centroid offset along y of the section a 90° convex fillet removes at a
 * corner (y = 0 its F2 side): the r × r square less the quarter disc.
 */
const sectionCentroidY = (r: number) => {
    const sq = r * r;
    const quarter = Math.PI * r * r / 4;
    return (sq * (r / 2) - quarter * (r - 4 * r / (3 * Math.PI))) / (sq - quarter);
};

describe.runIf(OBLIQUE)('solid-edge fillet — end faces at an angle (ellipse ends; ADR-107 slice 2)', () => {
    for (const frame of FRAMES) {
        const s = frame.s;

        it(`${frame.name}: both end faces lean: two ellipse ends, volume exact`, () => {
            // Trapezoid: the end walls are the planes x = y/2 and x = 4 − y/2.
            const mesh = prism(frame, [[0, 0], [4, 0], [3, 2], [1, 2]], H);
            const r = 0.4;
            const edge = edgeBetween(mesh, frame, [0, 0, H], [4, 0, H]);
            const res = expectGoodFillet(
                mesh, filletSolidEdge(mesh, edge, r * s),
                frame.map(new Vector3(0, r, H - r)), frame.dir(new Vector3(1, 0, 0)), r * s, s,
            );
            expect(res.arcs.map((h) => h.curve.type)).toEqual(['ellipse', 'ellipse']);
            // Removed: the section times the axial length between the end
            // planes at the section's centroid (4 − y there).
            const area = r * r * (1 - Math.PI / 4);
            const truth = (6 * H - area * (4 - sectionCentroidY(r))) * s ** 3;
            expect(Math.abs(denseVolume(mesh) - truth) / truth).toBeLessThan(1e-8);
            // Each end curve lies in its end face's plane.
            for (const h of res.arcs) {
                const end = h.twin!.face!;
                const n = faceNormal(mesh, end);
                const p0 = end.outerLoop!.vertex.position;
                for (const p of sampleHalfEdgeAtParameters(h, [0, 0.25, 0.5, 0.75, 1])) {
                    expect(Math.abs(p.clone().sub(p0).dot(n))).toBeLessThan(1e-9 * s);
                }
            }
        });

        it(`${frame.name}: one end leans, one is square: an ellipse and an arc`, () => {
            const mesh = prism(frame, [[0, 0], [4, 0], [4, 2], [1, 2]], H);
            const r = 0.4;
            const edge = edgeBetween(mesh, frame, [0, 0, H], [4, 0, H]);
            const res = expectGoodFillet(
                mesh, filletSolidEdge(mesh, edge, r * s),
                frame.map(new Vector3(0, r, H - r)), frame.dir(new Vector3(1, 0, 0)), r * s, s,
            );
            expect(res.arcs.map((h) => h.curve.type).sort()).toEqual(['arc', 'ellipse']);
            const area = r * r * (1 - Math.PI / 4);
            const truth = (7 * H - area * (4 - sectionCentroidY(r) / 2)) * s ** 3;
            expect(Math.abs(denseVolume(mesh) - truth) / truth).toBeLessThan(1e-8);
        });

        it(`${frame.name}: the radius limit reads the slant of the leaning side`, () => {
            // The left wall's side edge on the front face runs from (0,0,H)
            // down to (0,0,0) (square); on the top it slants to (1,2,H): a
            // setback r across the top reaches r·√(1 + 1/4) along it, so
            // that edge (length √5) allows r < 2. The front face's height
            // H = 1.5 binds first.
            const mesh = prism(frame, [[0, 0], [4, 0], [3, 2], [1, 2]], H);
            const edge = edgeBetween(mesh, frame, [0, 0, H], [4, 0, H]);
            const res = filletSolidEdge(mesh, edge, 1.6 * s);
            if (!('ok' in res)) throw new Error('expected a refusal');
            expect(res.reason).toBe('radius-too-large');
            expect(Math.abs(res.maxRadius! - H * s) / (H * s)).toBeLessThan(1e-5);
        });
    }
});

describe('solid-edge fillet — refusals (ADR-108 D9; the mesh is untouched)', () => {
    for (const frame of FRAMES) {
        const s = frame.s;
        const untouched = (mesh: HalfEdgeMesh, run: () => SolidFilletResult | SolidFilletRefusal) => {
            const before = JSON.stringify(mesh.toJSON());
            const res = run();
            expect(JSON.stringify(mesh.toJSON())).toBe(before);
            if (!('ok' in res)) throw new Error('expected a refusal');
            return res;
        };

        it(`${frame.name}: a radius too large names the largest that fits, and just under it works`, () => {
            const mesh = prism(frame, BOX, H);
            const edge = edgeBetween(mesh, frame, [0, 0, H], [W, 0, H]);
            const res = untouched(mesh, () => filletSolidEdge(mesh, edge, 1.6 * s));
            expect(res.reason).toBe('radius-too-large');
            // The front face is H high: the trim runs off it at r = H.
            expect(Math.abs(res.maxRadius! - H * s) / (H * s)).toBeLessThan(1e-5);
            expect(res.message).toMatch(/too large/);
            const ok = filletSolidEdge(mesh, edge, res.maxRadius! * 0.999);
            expect('ok' in ok).toBe(false);
            expect(validateMesh(mesh, '+1', STRICT)).toEqual([]);
        });

        it(`${frame.name}: zero, negative and NaN radii`, () => {
            const mesh = prism(frame, BOX, H);
            const edge = edgeBetween(mesh, frame, [0, 0, H], [W, 0, H]);
            for (const r of [0, -1, Number.NaN, Infinity]) {
                expect(untouched(mesh, () => filletSolidEdge(mesh, edge, r)).reason).toBe('invalid-radius');
            }
        });

        it.runIf(!OBLIQUE)(`${frame.name}: an end face not square to the edge (until ADR-107 slice 2)`, () => {
            const mesh = prism(frame, [[0, 0], [4, 0], [3, 2], [1, 2]], H);
            const edge = edgeBetween(mesh, frame, [0, 0, H], [4, 0, H]);
            const res = untouched(mesh, () => filletSolidEdge(mesh, edge, 0.3 * s));
            expect(res.reason).toBe('end-face-not-square');
            // Its vertical edges are square at both ends (top and bottom).
            const v = edgeBetween(mesh, frame, [0, 0, 0], [0, 0, H]);
            expect('ok' in filletSolidEdge(mesh, v, 0.2 * s)).toBe(false);
            expect(validateMesh(mesh, '+1', STRICT)).toEqual([]);
        });

        it(`${frame.name}: an edge meeting a fillet at its end needs a vertex blend`, () => {
            const mesh = prism(frame, BOX, H);
            filletSolidEdge(mesh, edgeBetween(mesh, frame, [0, 0, H], [W, 0, H]), 0.4 * s);
            // The front-left vertical edge now ends on the rounded face.
            const top = mesh.findVertexAt(frame.map(new Vector3(0, 0, H - 0.4)), 1e-7 * s)!;
            const bottom = mesh.findVertexAt(frame.map(new Vector3(0, 0, 0)), 1e-7 * s)!;
            const edge = mesh.findHalfEdge(bottom, top)!;
            expect(edge).toBeTruthy();
            expect(untouched(mesh, () => filletSolidEdge(mesh, edge, 0.2 * s)).reason).toBe('vertex-blend');
        });

        it(`${frame.name}: an edge of the rounded face is beside a curved face`, () => {
            const mesh = prism(frame, BOX, H);
            const res = filletSolidEdge(mesh, edgeBetween(mesh, frame, [0, 0, H], [W, 0, H]), 0.4 * s);
            if ('ok' in res) throw new Error(res.message);
            expect(untouched(mesh, () => filletSolidEdge(mesh, res.tangentLines[0], 0.1 * s)).reason).toBe('curved-face');
        });

        it(`${frame.name}: a corner where four edges meet, and two faces in one plane`, () => {
            const mesh = prism(frame, BOX, H);
            const a = mesh.findVertexAt(frame.map(new Vector3(0, 0, H)), 1e-7 * s)!;
            const c = mesh.findVertexAt(frame.map(new Vector3(W, D, H)), 1e-7 * s)!;
            const diagonal = mesh.makeFaceEdge(a, c);
            expect(validateMesh(mesh, '+1', STRICT)).toEqual([]);
            const vertical = edgeBetween(mesh, frame, [0, 0, 0], [0, 0, H]);
            expect(untouched(mesh, () => filletSolidEdge(mesh, vertical, 0.2 * s)).reason).toBe('vertex-blend');
            expect(untouched(mesh, () => filletSolidEdge(mesh, diagonal, 0.2 * s)).reason).toBe('flat-edge');
        });

        it(`${frame.name}: a sketch edge and an arc are not solid edges`, () => {
            const mesh = new HalfEdgeMesh();
            const pts = [[0, 0], [2, 0], [2, 1], [0, 1]].map(([x, y]) => mesh.addVertex(frame.map(new Vector3(x, y, 0))));
            for (let i = 0; i < 4; i++) mesh.makeFaceEdge(pts[i], pts[(i + 1) % 4]);
            const edge = mesh.findHalfEdge(pts[0], pts[1])!;
            expect(untouched(mesh, () => filletSolidEdge(mesh, edge, 0.1 * s)).reason).toBe('not-a-solid-edge');
            const box = prism(frame, BOX, H);
            const fr = filletSolidEdge(box, edgeBetween(box, frame, [0, 0, H], [W, 0, H]), 0.4 * s);
            if ('ok' in fr) throw new Error(fr.message);
            expect(untouched(box, () => filletSolidEdge(box, fr.arcs[0], 0.1 * s)).reason).toBe('not-a-line');
        });
    }
});
