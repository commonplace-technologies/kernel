/**
 * ADR-110 Q6 with ADR-108 K3 — a Boolean whose cutter has an edge lying in
 * a sheet's plane cuts the sheet there, in every frame.
 *
 * A box [0, 2]³ carries a fin on its top edge y = z = 2, leaning `α` up
 * from +y. The cutter is a prism along x over [x0, x1] whose square cross
 * section has one corner V on the fin, a distance `t` out from the box's
 * edge, and opens back toward the box: the fin's line enters the square
 * at V at an angle `β` from one side. So the prism's edge through V lies
 * in the fin's plane (and, at `β = 45°`, the opposite edge too), and the
 * fin is cut along it.
 *
 * Before the fix the face × face solver clipped the line where the fin's
 * plane meets each of the prism's two faces at that edge by which side of
 * the edge the line's last bit fell on, which depends on the frame; the
 * cut along the edge came back short or in pieces, the piece inside the
 * prism was not divided off, and the fin was kept or removed whole.
 *
 * The sweep: `α` × `β` × `t` × the x range, in three frames (axis-aligned;
 * rotated, off the origin; building scale, tilted, off the origin). Each
 * cell checks the fin's remaining area in closed form and the result
 * against validator rules 1–30.
 */
import { beforeAll, describe, expect, it } from 'vitest';
import { HalfEdgeMesh } from '../half-edge/HalfEdgeMesh';
import { addOrientedCuboidShell } from '../half-edge/CuboidBuilder';
import { validateMesh } from '../half-edge/MeshValidator';
import { loadRadialRing } from '../half-edge/RadialRingCore';
import {
    RADIAL_FRAMES, addQuadSheet, at, halfFromTo, joinUse, vertexAt, type RadialFrame,
} from '../half-edge/RadialFixtures.testutil';
import { computeFaceSurfaceArea } from '../half-edge/FaceArea';
import { loadCommitImprint } from '../half-edge/CommitImprintCore';
import { loadKernel } from '../kernelLoad';
import { meshDifference } from './MeshBoolean';

beforeAll(async () => {
    await loadKernel();
    await loadCommitImprint();
    await loadRadialRing();
}, 120_000);

const EVERY_RULE = {
    checkRotationClosure: true,
    checkCoplanarFold: true,
    checkLoopMembership: true,
    checkFaceLiveness: true,
    checkRotationRing: true,
    checkRadialRing: true,
    checkComplexCounts: true,
} as const;

const DEG = Math.PI / 180;
/** The fin's width out from the box's edge. */
const W = 1.2;

type P2 = [number, number];
const rot = (v: P2, g: number): P2 => [v[0] * Math.cos(g) - v[1] * Math.sin(g), v[0] * Math.sin(g) + v[1] * Math.cos(g)];

/** The box [0, 2]³ with a fin on its top edge y = z = 2, leaning `alpha` up from +y. */
function boxWithLeaningFin(f: RadialFrame, alpha: number): HalfEdgeMesh {
    const mesh = new HalfEdgeMesh();
    addOrientedCuboidShell(mesh, [at(f, 0, 0, 0), at(f, 2, 0, 0), at(f, 2, 2, 0), at(f, 0, 2, 0)], 2 * f.s);
    const dy = W * Math.cos(alpha), dz = W * Math.sin(alpha);
    const p = vertexAt(mesh, at(f, 0, 2, 2));
    const q = vertexAt(mesh, at(f, 2, 2, 2));
    const { vs } = addQuadSheet(mesh, [at(f, 0, 2, 2), at(f, 2, 2, 2), at(f, 2, 2 + dy, 2 + dz), at(f, 0, 2 + dy, 2 + dz)]);
    joinUse(mesh, halfFromTo(mesh, p, q), halfFromTo(mesh, vs[0], vs[1]));
    return mesh;
}

interface Cell { alpha: number; beta: number; t: number; reach: number; x0: number; x1: number }

/**
 * The prism: its square section has a corner V on the fin at `t` from the
 * box's edge, its sides at V turned `−β` and `90° − β` from the fin's
 * line back toward the box, and reaches `reach` back along that line.
 */
function cutter(f: RadialFrame, c: Cell): { mesh: HalfEdgeMesh; exit: number } {
    const fin: P2 = [Math.cos(c.alpha), Math.sin(c.alpha)];
    const back: P2 = [-fin[0], -fin[1]];
    const d1 = rot(back, -c.beta), d2 = rot(back, Math.PI / 2 - c.beta);
    // The fin's line leaves the square at `reach` back from V.
    const a = c.reach * Math.max(Math.cos(c.beta), Math.sin(c.beta));
    const V: P2 = [2 + c.t * fin[0], 2 + c.t * fin[1]];
    const sq: P2[] = [V, [V[0] + a * d1[0], V[1] + a * d1[1]], [V[0] + a * (d1[0] + d2[0]), V[1] + a * (d1[1] + d2[1])], [V[0] + a * d2[0], V[1] + a * d2[1]]];
    const mesh = new HalfEdgeMesh();
    addOrientedCuboidShell(mesh, sq.map(([y, z]) => at(f, c.x0, y, z)) as [ReturnType<typeof at>, ReturnType<typeof at>, ReturnType<typeof at>, ReturnType<typeof at>], (c.x1 - c.x0) * f.s);
    return { mesh, exit: c.reach };
}

/** The area of every face with a free side (the fin's pieces), in the frame's units. */
function sheetArea(m: HalfEdgeMesh, f: RadialFrame): number {
    let s = 0;
    for (const face of m.faces.values()) {
        if (m.getFaceEdges(face).some((h) => !h.twin!.face)) s += computeFaceSurfaceArea(m, face);
    }
    return s / (f.s * f.s);
}

const CELLS: Cell[] = [];
for (const alpha of [30, 45, 60]) {
    for (const beta of [30, 45, 70]) {
        for (const t of [0.4, 0.8]) {
            for (const [x0, x1] of [[0.5, 1.6], [1.2, 2.6]] as const) {
                CELLS.push({ alpha: alpha * DEG, beta: beta * DEG, t, reach: t + 0.3, x0, x1 });
            }
        }
    }
}

const label = (c: Cell): string =>
    `α ${Math.round(c.alpha / DEG)}°, β ${Math.round(c.beta / DEG)}°, t ${c.t}, x [${c.x0}, ${c.x1}]`;

for (const [name, f] of Object.entries(RADIAL_FRAMES)) {
    describe(`a cutter's edge in a fin's plane cuts the fin (${name})`, () => {
        it.each(CELLS.map((c) => [label(c), c] as const))('%s', (_l, c) => {
            const { mesh: cut, exit } = cutter(f, c);
            const r = meshDifference(boxWithLeaningFin(f, c.alpha), cut);
            expect(r.ok).toBe(true);
            if (!r.ok) return;
            const xs = Math.max(0, Math.min(c.x1, 2) - Math.max(c.x0, 0));
            const ws = Math.min(c.t, W) - Math.max(0, c.t - exit);
            expect(sheetArea(r.mesh, f)).toBeCloseTo(2 * W - xs * ws, 6);
            expect(validateMesh(r.mesh, '+1', { expectClosed: true, ...EVERY_RULE })).toEqual([]);
        });
    });
}
