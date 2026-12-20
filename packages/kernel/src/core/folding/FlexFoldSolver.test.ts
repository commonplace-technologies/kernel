import { describe, expect, it } from 'vitest';
import { FlexFoldSolver } from './FlexFoldSolver';
import { greenStrain } from './FlexFoldParts';
import { RigidFoldSolver } from './RigidFoldSolver';
import { drawPattern, halvedSquare, singleVertex } from './FoldSheet.testutil';
import { Vector3 } from '../math/linear';
import { HalfEdgeMesh, type Vertex } from '../half-edge/HalfEdgeMesh';
import { kernelQuery } from '../half-edge/KernelQuery';
import { readFoldSheet } from './FoldSheet';

/**
 * A pleated hypar bay of `n` concentric squares on a unit sheet, each
 * trapezoid split by an unmarked diagonal (alternating), rings marked
 * mountain and valley in turn from the outermost, each spoke segment as
 * its inner ring, every mark 180° (the canopy study, 2026-12-06).
 */
function hyparBay(n: number, diagonals = true) {
    const mesh = new HalfEdgeMesh();
    const add = (x: number, y: number) => mesh.addVertex(new Vector3(x, y, 0));
    const center = add(0, 0);
    const corner: Vertex[][] = [];
    for (let k = n; k >= 1; k--) corner[k] = [[1, 1], [-1, 1], [-1, -1], [1, -1]].map(([x, y]) => add((x * k) / (2 * n), (y * k) / (2 * n)));
    const marked: [ReturnType<HalfEdgeMesh['makeFaceEdge']>, 'mountain' | 'valley'][] = [];
    for (let j = 0; j < 4; j++) mesh.makeFaceEdge(corner[n][j], corner[n][(j + 1) % 4]);
    for (let k = n - 1; k >= 1; k--) {
        const kind = (n - 1 - k) % 2 === 0 ? 'mountain' : 'valley';
        for (let j = 0; j < 4; j++) marked.push([mesh.makeFaceEdge(corner[k + 1][j], corner[k][j]), kind]);
        for (let j = 0; j < 4; j++) marked.push([mesh.makeFaceEdge(corner[k][j], corner[k][(j + 1) % 4]), kind]);
        for (let j = 0; j < 4 && diagonals; j++) {
            if ((k + j) % 2 === 1) mesh.makeFaceEdge(corner[k + 1][j], corner[k][(j + 1) % 4]);
            else mesh.makeFaceEdge(corner[k][j], corner[k + 1][(j + 1) % 4]);
        }
    }
    for (let j = 0; j < 4; j++) mesh.makeFaceEdge(corner[1][j], center);
    for (const [h, kind] of marked) { h.crease = { kind, angle: 180 }; h.twin!.crease = { kind, angle: 180 }; }
    const q = kernelQuery(mesh)!;
    const read = readFoldSheet(q, q.faceIds());
    if (!read.ok) throw new Error(read.reason);
    const sheet = read.sheet;
    const ground = sheet.panelVertices.findIndex((l) => l.includes(sheet.vertexIds.indexOf(center.id)));
    const corners = corner[n].map((v) => sheet.vertexIds.indexOf(v.id));
    return { sheet, ground, corners };
}

/** The shorter of the bay's two corner-to-corner distances. */
function closure(x: Float64Array, c: number[]): number {
    const d = (a: number, b: number) => Math.hypot(x[a * 3] - x[b * 3], x[a * 3 + 1] - x[b * 3 + 1], x[a * 3 + 2] - x[b * 3 + 2]);
    return Math.min(d(c[0], c[2]), d(c[1], c[3]));
}

/** A square of four triangles round an off-center vertex: with one of its creases held flat, rigid panels cannot fold it at all. */
function threeCreaseVertex() {
    return drawPattern(
        [[-1, -1], [1, -1], [1, 1], [-1, 1], [0.1, 0.2]],
        [0, 1, 2, 3],
        [[4, 0], [4, 1], [4, 2], [4, 3]],
    );
}

type Inner = { angleParts(c: number, g: Float64Array | null): [number, number]; x: Float64Array; planeValue(i: number, g: Float64Array): number };

describe('FlexFoldSolver', () => {
    it('reads each crease at the angle the sheet was read at', () => {
        const f = singleVertex();
        const rigid = new RigidFoldSolver(f.sheet);
        rigid.drive(new Map([[0, 1.0]]));
        const s = new FlexFoldSolver({ ...f.sheet, positions: rigid.positions(), creases: f.sheet.creases.map((c, i) => ({ ...c, angle0: rigid.angle(i) })) }, { allowedStrain: 0.01 });
        f.sheet.creases.forEach((_, i) => expect(s.angle(i)).toBeCloseTo(rigid.angle(i), 9));
    });

    it("gives each crease angle's exact gradient", () => {
        const f = singleVertex();
        const rigid = new RigidFoldSolver(f.sheet);
        rigid.drive(new Map([[0, 1.0]]));
        const s = new FlexFoldSolver({ ...f.sheet, positions: rigid.positions() }, { allowedStrain: 0.01 }) as unknown as Inner;
        const verts = (s as unknown as { creaseVerts: Int32Array }).creaseVerts;
        const g = new Float64Array(30);
        for (let c = 0; c < f.sheet.creases.length; c++) {
            s.angleParts(c, g);
            const num = new Map<number, number>();
            for (let slot = 0; slot < 10; slot++) {
                const v = verts[c * 10 + slot];
                for (let d = 0; d < 3; d++) num.set(v * 3 + d, (num.get(v * 3 + d) ?? 0) + g[slot * 3 + d]);
            }
            for (const [k, analytic] of num) {
                const h = 1e-6, x0 = s.x[k];
                s.x[k] = x0 + h; const [y1, x1] = s.angleParts(c, null);
                s.x[k] = x0 - h; const [y2, x2] = s.angleParts(c, null);
                s.x[k] = x0;
                expect(analytic).toBeCloseTo((Math.atan2(y1, x1) - Math.atan2(y2, x2)) / (2 * h), 6);
            }
        }
    });

    it('folds a crease free to fold as the rigid solver does, with no strain', () => {
        const f = halvedSquare();
        const rigid = new RigidFoldSolver(f.sheet);
        expect(rigid.drive(new Map([[0, Math.PI / 2]])).outcome).toBe('reached');
        const flex = new FlexFoldSolver(f.sheet, { allowedStrain: 0.02 });
        expect(flex.drive(new Map([[0, Math.PI / 2]])).outcome).toBe('reached');
        expect(flex.angle(0)).toBeCloseTo(Math.PI / 2, 10);
        expect(flex.worstStrain()).toBeLessThan(1e-9);
        const a = rigid.positions(), b = flex.positions();
        for (let i = 0; i < a.length; i++) expect(b[i]).toBeCloseTo(a[i], 8);
    });

    it('folds a pattern that locks rigid, within its allowed strain, and back to flat with none', () => {
        const f = threeCreaseVertex();
        const rigid = new RigidFoldSolver(f.sheet);
        const hold = new Map([[0, 0.6], [1, 0]]);
        expect(rigid.drive(hold).outcome).toBe('locked');
        const flex = new FlexFoldSolver(f.sheet, { allowedStrain: 0.03 });
        flex.drive(hold);
        expect(flex.angle(0)).toBeGreaterThan(0.05);
        expect(flex.worstStrain()).toBeLessThanOrEqual(0.03 + 1e-9);
        expect(flex.worstStrain()).toBeGreaterThan(1e-4);
        const back = new Map(f.sheet.creases.map((_, i) => [i, 0] as [number, number]));
        expect(flex.drive(back).outcome).toBe('reached');
        expect(flex.worstStrain()).toBeLessThan(1e-9);
    });

    it('drives a whole state of a pleated hypar bay from flat the way it folds rigid, with no strain', () => {
        // Every crease driven at once: a straight line in angles from flat
        // is no rigid path, and holding it exact strained the sheet to its
        // cap at the first step (the canopy's 3 × 3 grid of 9-ring bays).
        const rigidBay = hyparBay(9);
        const rigid = new RigidFoldSolver(rigidBay.sheet, { ground: rigidBay.ground });
        rigid.foldMarks(0.4);
        expect(rigid.markProgress()!).toBeGreaterThan(0.2);
        const state = new Map(rigidBay.sheet.creases.map((_, i) => [i, rigid.angle(i)] as [number, number]));
        const bay = hyparBay(9);
        const flex = new FlexFoldSolver(bay.sheet, { ground: bay.ground, allowedStrain: 0.05 });
        expect(flex.drive(state).outcome).toBe('reached');
        for (const [c, t] of state) expect(flex.angle(c)).toBeCloseTo(t, 6);
        expect(flex.worstStrain()).toBeLessThan(1e-6);
    });

    it('folds a pleated hypar bay by its marks the way it folds rigid while rigid panels can', () => {
        const rigidBay = hyparBay(6);
        const rigid = new RigidFoldSolver(rigidBay.sheet, { ground: rigidBay.ground });
        expect(rigid.foldMarks(0.5).outcome).toBe('reached');
        const bay = hyparBay(6);
        const flex = new FlexFoldSolver(bay.sheet, { ground: bay.ground, allowedStrain: 0.03 });
        expect(flex.foldMarks(0.5).outcome).toBe('reached');
        expect(flex.worstStrain()).toBeLessThan(0.005);
    });

    it('closes a pleated hypar bay further than rigid panels do', () => {
        const rigidBay = hyparBay(6);
        const rigid = new RigidFoldSolver(rigidBay.sheet, { ground: rigidBay.ground });
        rigid.foldMarks(1);
        const rigidClosure = closure(rigid.positions(), rigidBay.corners);
        let last = rigidClosure;
        for (const eps of [0.03, 0.056]) {
            const bay = hyparBay(6);
            const flex = new FlexFoldSolver(bay.sheet, { ground: bay.ground, allowedStrain: eps });
            flex.foldMarks(1);
            expect(flex.worstStrain()).toBeLessThanOrEqual(eps + 1e-9);
            expect(flex.markProgress()!).toBeGreaterThan(rigid.markProgress()!);
            const c = closure(flex.positions(), bay.corners);
            expect(c).toBeLessThan(rigidClosure * 0.6);
            last = Math.min(last, c);
        }
        // Rigid about 0.40 of the sheet's side. With contact left out, 3 % strain (each panel's principal) already closes it to about 0.12.
        expect(last).toBeLessThan(rigidClosure * 0.6);
    }, 60000);

    it("gives each sample's principal stretch its exact gradient", () => {
        const bay = hyparBay(3, false);
        const s = new FlexFoldSolver(bay.sheet, { ground: bay.ground, allowedStrain: 0.05 }) as unknown as { x: Float64Array; sampO: Int32Array; sampP: Int32Array; sampQ: Int32Array; principal(s: number, which: number, g: Float64Array): number };
        // Off the flat sheet: every vertex moved a little, in 3D.
        for (let i = 0; i < s.x.length; i++) s.x[i] += 0.01 * Math.sin(7 * i + 1);
        const g = new Float64Array(9);
        for (let k = 0; k < s.sampO.length; k++) {
            for (const which of [0, 1]) {
                s.principal(k, which, g);
                const verts = [s.sampO[k], s.sampP[k], s.sampQ[k]];
                verts.forEach((v, slot) => {
                    for (let d = 0; d < 3; d++) {
                        const h = 1e-7, x0 = s.x[v * 3 + d];
                        s.x[v * 3 + d] = x0 + h; const a = s.principal(k, which, new Float64Array(9));
                        s.x[v * 3 + d] = x0 - h; const b = s.principal(k, which, new Float64Array(9));
                        s.x[v * 3 + d] = x0;
                        expect(g[slot * 3 + d]).toBeCloseTo((a - b) / (2 * h), 5);
                    }
                });
            }
        }
    });

    it('reads one number as the same limits every way', () => {
        const a = hyparBay(4, false), b = hyparBay(4, false);
        const one = new FlexFoldSolver(a.sheet, { ground: a.ground, allowedStrain: 0.02 });
        const four = new FlexFoldSolver(b.sheet, { ground: b.ground, allowedStrain: { along: { tension: 0.02, compression: 0.02 }, across: { tension: 0.02, compression: 0.02 } } });
        one.foldMarks(1); four.foldMarks(1);
        expect(four.positions()).toEqual(one.positions());
        expect(one.strainUse()).toBeCloseTo(1, 6);
    }, 60000);

    it('holds limits that differ along and across the grain, in every direction', () => {
        // Stiff across the grain, giving along it: which way the grain runs
        // changes how far the bay folds, and no direction passes its limit.
        const limits = { along: { tension: 0.05, compression: 0.05 }, across: { tension: 0.005, compression: 0.005 } };
        const progress: number[] = [];
        for (const grain of [[1, 0, 0], [1, 1, 0]]) {
            const bay = hyparBay(4, false);
            const f = new FlexFoldSolver(bay.sheet, { ground: bay.ground, allowedStrain: limits, grain });
            f.foldMarks(1);
            expect(f.strainUse()).toBeLessThanOrEqual(1 + 1e-6);
            expect(f.strainUse()).toBeGreaterThan(0.9);
            // Past the stiff limit somewhere, so the grain was read.
            expect(f.worstStrain()).toBeGreaterThan(0.006);
            progress.push(f.markProgress()!);
        }
        const round = hyparBay(4, false);
        const stiff = new FlexFoldSolver(round.sheet, { ground: round.ground, allowedStrain: 0.005 });
        stiff.foldMarks(1);
        for (const p of progress) expect(p).toBeGreaterThan(stiff.markProgress()! + 0.01);
        expect(Math.abs(progress[0] - progress[1])).toBeGreaterThan(0.01);
    }, 60000);

    it("gives each sample's Green strain its exact gradient, smooth through no strain", () => {
        // The energy reads Green strain: a principal stretch's direction
        // turns arbitrarily near no strain, and a crumpled sheet's stages,
        // nearly unstrained, locked on it at the cap (kernel 9989efa).
        const bay = hyparBay(3, false);
        const s = new FlexFoldSolver(bay.sheet, { ground: bay.ground, allowedStrain: 0.05 }) as unknown as { x: Float64Array; sampO: Int32Array; sampP: Int32Array; sampQ: Int32Array; sampB: Float64Array };
        for (const lift of [0, 0.01]) {
            for (let i = 0; i < s.x.length; i++) s.x[i] += lift * Math.sin(7 * i + 1);
            const g = new Float64Array(9);
            for (let k = 0; k < s.sampO.length; k++) {
                for (let comp = 0; comp < 3; comp++) {
                    const e = greenStrain(s.x, s.sampO[k], s.sampP[k], s.sampQ[k], s.sampB, k * 4, comp, g);
                    if (lift === 0) expect(Math.abs(e)).toBeLessThan(1e-12);
                    [s.sampO[k], s.sampP[k], s.sampQ[k]].forEach((v, slot) => {
                        for (let d = 0; d < 3; d++) {
                            const h = 1e-7, x0 = s.x[v * 3 + d];
                            s.x[v * 3 + d] = x0 + h; const a = greenStrain(s.x, s.sampO[k], s.sampP[k], s.sampQ[k], s.sampB, k * 4, comp, new Float64Array(9));
                            s.x[v * 3 + d] = x0 - h; const b = greenStrain(s.x, s.sampO[k], s.sampP[k], s.sampQ[k], s.sampB, k * 4, comp, new Float64Array(9));
                            s.x[v * 3 + d] = x0;
                            expect(g[slot * 3 + d]).toBeCloseTo((a - b) / (2 * h), 5);
                        }
                    });
                }
            }
        }
    });

    it("gives the worst direction's miss its exact gradient", () => {
        const bay = hyparBay(3, false);
        const s = new FlexFoldSolver(bay.sheet, { ground: bay.ground, allowedStrain: { along: { tension: 0.03, compression: 0.01 }, across: { tension: 0.01, compression: 0.02 } }, grain: [1, 0.3, 0] }) as unknown as { x: Float64Array; sampO: Int32Array; sampP: Int32Array; sampQ: Int32Array; capMiss(i: number, g: Float64Array): number };
        for (let i = 0; i < s.x.length; i++) s.x[i] += 0.01 * Math.sin(7 * i + 1);
        const g = new Float64Array(9);
        for (let i = 0; i < 2 * s.sampO.length; i += 3) {
            s.capMiss(i, g);
            [s.sampO[i >> 1], s.sampP[i >> 1], s.sampQ[i >> 1]].forEach((v, slot) => {
                for (let d = 0; d < 3; d++) {
                    const h = 1e-7, x0 = s.x[v * 3 + d];
                    s.x[v * 3 + d] = x0 + h; const a = s.capMiss(i, new Float64Array(9));
                    s.x[v * 3 + d] = x0 - h; const b = s.capMiss(i, new Float64Array(9));
                    s.x[v * 3 + d] = x0;
                    expect(g[slot * 3 + d]).toBeCloseTo((a - b) / (2 * h), 4);
                }
            });
        }
    });

    it('folds the plain pleated hypar, which locks rigid, by twisting its four-sided panels', () => {
        // No diagonals: every panel four-sided. Rigid, it cannot leave flat
        // (Demaine et al. 2011); a twist charged as strain lets it fold the
        // further the more strain is allowed.
        const rigidBay = hyparBay(6, false);
        const rigid = new RigidFoldSolver(rigidBay.sheet, { ground: rigidBay.ground });
        expect(rigid.foldMarks(1).outcome).toBe('locked');
        expect(rigid.markProgress()!).toBeLessThan(1e-4);
        let last = 0;
        for (const eps of [0.02, 0.056]) {
            const bay = hyparBay(6, false);
            const flex = new FlexFoldSolver(bay.sheet, { ground: bay.ground, allowedStrain: eps });
            flex.foldMarks(1);
            expect(flex.worstStrain()).toBeLessThanOrEqual(eps + 1e-9);
            expect(flex.markProgress()!).toBeGreaterThan(last + 0.1);
            last = flex.markProgress()!;
            const twisted = flex.twistedPanels();
            expect(twisted.length).toBeGreaterThan(0);
            for (const t of twisted) {
                expect(Math.abs(t.angle)).toBeGreaterThan(0);
                expect(Math.abs(t.strain)).toBeLessThanOrEqual(eps + 1e-9);
            }
        }
        // About 0.26 of the way at 2 %, 0.48 at 5.6 %.
        expect(last).toBeGreaterThan(0.4);
    }, 60000);
});
