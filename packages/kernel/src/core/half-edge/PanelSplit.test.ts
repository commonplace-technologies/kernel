/**
 * The exact panel split ("panel fidelity"): a
 * panel of a rail-pair face is the parent's own surface over its cell,
 * with deviation 0 to rounding, keeps the parent's face kind, and passes
 * the validator.
 */
import { describe, it, expect } from 'vitest';
import { Vector3 } from '../math/linear';
import { HalfEdgeMesh, type Face, type HalfEdge } from './HalfEdgeMesh';
import { LINE_CURVE, type ArcCurve, type EdgeCurve } from './EdgeCurve';
import { faceOnWireLoop } from './WireLoopFace';
import { sampleHalfEdgeAtParameters } from './EdgeTessellation';
import { validateMesh } from './MeshValidator';
import { ruledChainRails } from './RuledChain';
import {
    PanelSplitRefusal,
    panelBreakpoints,
    panelParentOf,
    panelParentPoint,
    splitPanel,
    type PanelParent,
} from './PanelSplit';

/** A one-face mesh on `corners` with `curves[i]` from corner i to i + 1. */
function loopFace(corners: Vector3[], curves: EdgeCurve[]): { mesh: HalfEdgeMesh; face: Face } {
    const mesh = new HalfEdgeMesh();
    const verts = corners.map((p) => mesh.addVertex(p.clone()));
    for (let i = 0; i < verts.length; i++) mesh.makeArcEdge(verts[i], verts[(i + 1) % verts.length], curves[i], true);
    return { mesh, face: faceOnWireLoop(mesh, verts, 'test') };
}

function arc(center: Vector3, radius: number, start: number, sweep: number): ArcCurve {
    return {
        type: 'arc', center, normal: new Vector3(0, 0, 1), radius, startAngle: start, sweepAngle: sweep,
        refAxis: new Vector3(1, 0, 0),
    };
}

const at = (c: Vector3, r: number, th: number) => new Vector3(c.x + r * Math.cos(th), c.y + r * Math.sin(th), c.z);

/** A ruled face between an arc of radius `r0` at z = 0 and `r1` at z = h. */
function frustum(r0: number, r1: number, h: number, sweep: number) {
    const c0 = new Vector3(0, 0, 0);
    const c1 = new Vector3(0, 0, h);
    return loopFace(
        [at(c0, r0, 0), at(c0, r0, sweep), at(c1, r1, sweep), at(c1, r1, 0)],
        [arc(c0, r0, 0, sweep), LINE_CURVE, arc(c1, r1, 0, sweep), LINE_CURVE],
    );
}

/** The panel's own surface at its (s, t): the blend of its rails. */
function panelSurfacePoint(face: Face, s: number, t: number): Vector3 {
    const surf = face.surface;
    if (surf.kind !== 'ruled' && surf.kind !== 'developable-bezier') throw new Error(`not a rail pair: ${surf.kind}`);
    const [a] = sampleHalfEdgeAtParameters(surf.railA, [s]);
    const [b] = sampleHalfEdgeAtParameters(surf.railB, [1 - s]);
    return a.lerp(b, t);
}

/** Max distance between the panel's surface and the parent's over the cell. */
function panelDeviation(parent: PanelParent, panel: HalfEdgeMesh, cell: { u0: number; u1: number; v0: number; v1: number }): number {
    const face = [...panel.faces.values()][0];
    let worst = 0;
    for (let i = 0; i <= 8; i++) {
        for (let j = 0; j <= 4; j++) {
            const s = i / 8, t = j / 4;
            const u = cell.u0 + s * (cell.u1 - cell.u0);
            const v = cell.v0 + t * (cell.v1 - cell.v0);
            worst = Math.max(worst, panelSurfacePoint(face, s, t).distanceTo(panelParentPoint(parent, u, v)));
        }
    }
    return worst;
}

function grid(n: number, m: number) {
    const cells = [];
    for (let i = 0; i < n; i++) for (let j = 0; j < m; j++) cells.push({ u0: i / n, u1: (i + 1) / n, v0: j / m, v1: (j + 1) / m });
    return cells;
}

const EXACT = 1e-12;

describe('splitPanel — rail-pair parents', () => {
    it('half-cylinder r = 1 split 4 × 1: arc rails, deviation 0 (was the 0.076 sagitta)', () => {
        const { mesh, face } = frustum(1, 1, 2, Math.PI);
        const parent = panelParentOf(mesh, face);
        for (const cell of grid(4, 1)) {
            const panel = splitPanel(parent, cell);
            const pf = [...panel.faces.values()][0];
            expect(pf.surface.kind).toBe('ruled');
            if (pf.surface.kind !== 'ruled') return;
            expect(pf.surface.railA.curve.type).toBe('arc');
            expect(pf.surface.railB.curve.type).toBe('arc');
            expect(panelDeviation(parent, panel, cell)).toBeLessThan(EXACT);
            expect(validateMesh(panel)).toEqual([]);
        }
    });

    it('cylinder iso-lines between the rails are arcs (3 × 3)', () => {
        const { mesh, face } = frustum(1, 1, 2, Math.PI / 2);
        const parent = panelParentOf(mesh, face);
        for (const cell of grid(3, 3)) {
            const panel = splitPanel(parent, cell);
            const pf = [...panel.faces.values()][0];
            if (pf.surface.kind !== 'ruled') throw new Error('kind');
            expect(pf.surface.railA.curve.type).toBe('arc');
            expect(pf.surface.railB.curve.type).toBe('arc');
            expect(panelDeviation(parent, panel, cell)).toBeLessThan(EXACT);
            expect(validateMesh(panel)).toEqual([]);
        }
    });

    it('cone frustum: iso-lines are arcs of the blended radius', () => {
        const { mesh, face } = frustum(2, 1, 3, (2 * Math.PI) / 3);
        const parent = panelParentOf(mesh, face);
        for (const cell of grid(3, 2)) {
            const panel = splitPanel(parent, cell);
            const pf = [...panel.faces.values()][0];
            if (pf.surface.kind !== 'ruled') throw new Error('kind');
            expect(pf.surface.railA.curve.type).toBe('arc');
            expect(panelDeviation(parent, panel, cell)).toBeLessThan(EXACT);
            expect(validateMesh(panel)).toEqual([]);
        }
    });

    it('two arcs in different planes through the same angle: elliptic iso-lines', () => {
        // Rail B is a circle of radius 1 tilted about x: the blend is an ellipse.
        const c0 = new Vector3(0, 0, 0);
        const c1 = new Vector3(0, 0, 2);
        const n1 = new Vector3(0, -Math.sin(0.5), Math.cos(0.5));
        const tilted: ArcCurve = { type: 'arc', center: c1, normal: n1, radius: 1, startAngle: 0, sweepAngle: Math.PI / 2, refAxis: new Vector3(1, 0, 0) };
        const bin = new Vector3().crossVectors(n1, new Vector3(1, 0, 0));
        const b0 = c1.clone().add(new Vector3(1, 0, 0));
        const b1 = c1.clone().add(bin);
        const { mesh, face } = loopFace(
            [at(c0, 1.5, 0), at(c0, 1.5, Math.PI / 2), b1, b0],
            [arc(c0, 1.5, 0, Math.PI / 2), LINE_CURVE, tilted, LINE_CURVE],
        );
        const parent = panelParentOf(mesh, face);
        const cell = { u0: 0.25, u1: 0.75, v0: 0.3, v1: 0.6 };
        const panel = splitPanel(parent, cell);
        const pf = [...panel.faces.values()][0];
        if (pf.surface.kind !== 'ruled') throw new Error('kind');
        expect(pf.surface.railA.curve.type).toBe('ellipse');
        expect(panelDeviation(parent, panel, cell)).toBeLessThan(EXACT);
        expect(validateMesh(panel)).toEqual([]);
    });

    it('hyperbolic paraboloid (straight twisted rails): straight panels, exact', () => {
        const { mesh, face } = loopFace(
            [new Vector3(0, 0, 0), new Vector3(2, 0, 1), new Vector3(2, 2, 0), new Vector3(0, 2, 1)],
            [LINE_CURVE, LINE_CURVE, LINE_CURVE, LINE_CURVE],
        );
        const parent = panelParentOf(mesh, face);
        for (const cell of grid(3, 2)) {
            const panel = splitPanel(parent, cell);
            const pf = [...panel.faces.values()][0];
            expect(pf.surface.kind).toBe('ruled');
            expect(panelDeviation(parent, panel, cell)).toBeLessThan(EXACT);
        }
    });

    it('cubic Bézier rails (a ruled quad): panels on cubic rails, exact', () => {
        const ctrlA = [new Vector3(0, 0, 0), new Vector3(1, 1, 0), new Vector3(2, -1, 0), new Vector3(3, 0, 0)];
        const ctrlB = [new Vector3(0, 0, 2), new Vector3(1, 2, 2.5), new Vector3(2, 1, 2), new Vector3(3.5, 0, 2)];
        const { mesh, face } = loopFace(
            [ctrlA[0], ctrlA[3], ctrlB[3], ctrlB[0]],
            [{ type: 'bezier-cubic', controls: [ctrlA[0], ctrlA[1], ctrlA[2], ctrlA[3]] }, LINE_CURVE,
                { type: 'bezier-cubic', controls: [ctrlB[0], ctrlB[1], ctrlB[2], ctrlB[3]] }, LINE_CURVE],
        );
        const parent = panelParentOf(mesh, face);
        for (const cell of grid(3, 3)) {
            const panel = splitPanel(parent, cell);
            const pf = [...panel.faces.values()][0];
            if (pf.surface.kind !== 'ruled') throw new Error('kind');
            expect(pf.surface.railA.curve.type).toBe('bezier-cubic');
            expect(panelDeviation(parent, panel, cell)).toBeLessThan(EXACT);
            expect(validateMesh(panel)).toEqual([]);
        }
    });

    it('a rational cubic against a line: a rational iso-line, exact', () => {
        const ctrl = [new Vector3(0, 0, 0), new Vector3(1, 2, 0), new Vector3(2, 2, 0), new Vector3(3, 0, 0)];
        const { mesh, face } = loopFace(
            [ctrl[0], ctrl[3], new Vector3(3, 0, 2), new Vector3(0, 0, 2)],
            [{ type: 'rational-bezier-cubic', controls: [ctrl[0], ctrl[1], ctrl[2], ctrl[3]], weights: [1, 0.5, 2, 1] }, LINE_CURVE,
                LINE_CURVE, LINE_CURVE],
        );
        const parent = panelParentOf(mesh, face);
        const cell = { u0: 0.2, u1: 0.7, v0: 0.25, v1: 0.75 };
        const panel = splitPanel(parent, cell);
        const pf = [...panel.faces.values()][0];
        if (pf.surface.kind !== 'ruled') throw new Error('kind');
        // (1 − v)·L + v·P/w = [(1 − v)·L·w + v·P] / w: degree 1 + 3.
        expect(pf.surface.railA.curve.type).toBe('rational-bezier-general');
        if (pf.surface.railA.curve.type === 'rational-bezier-general') expect(pf.surface.railA.curve.controls.length).toBe(5);
        expect(panelDeviation(parent, panel, cell)).toBeLessThan(EXACT);
        expect(validateMesh(panel)).toEqual([]);
    });

    it('developable-bezier parent: panels stay developable-bezier', () => {
        // A general cylinder over a cubic: rail B = rail A + d, so every rung is coplanar.
        const d = new Vector3(0.3, 0.2, 2);
        const ctrlA = [new Vector3(0, 0, 0), new Vector3(1, 1, 0), new Vector3(2, -1, 0), new Vector3(3, 0, 0)];
        const ctrlB = ctrlA.map((p) => p.clone().add(d));
        const { mesh, face } = loopFace(
            [ctrlA[0], ctrlA[3], ctrlB[3], ctrlB[0]],
            [{ type: 'bezier-cubic', controls: [ctrlA[0], ctrlA[1], ctrlA[2], ctrlA[3]] }, LINE_CURVE,
                { type: 'bezier-cubic', controls: [ctrlB[0], ctrlB[1], ctrlB[2], ctrlB[3]] }, LINE_CURVE],
        );
        if (face.surface.kind !== 'ruled') throw new Error('fixture');
        face.surface = { kind: 'developable-bezier', railA: face.surface.railA, railB: face.surface.railB };
        const parent = panelParentOf(mesh, face);
        expect(parent.kind).toBe('developable-bezier');
        for (const cell of grid(2, 2)) {
            const panel = splitPanel(parent, cell);
            const pf = [...panel.faces.values()][0];
            expect(pf.surface.kind).toBe('developable-bezier');
            expect(panelDeviation(parent, panel, cell)).toBeLessThan(EXACT);
            expect(validateMesh(panel)).toEqual([]);
        }
    });

    it('refuses an iso-line no edge curve represents (an arc against a line), never facets', () => {
        const c0 = new Vector3(0, 0, 0);
        const { mesh, face } = loopFace(
            [at(c0, 1, 0), at(c0, 1, Math.PI / 2), new Vector3(0, 1, 2), new Vector3(1, 0, 2)],
            [arc(c0, 1, 0, Math.PI / 2), LINE_CURVE, LINE_CURVE, LINE_CURVE],
        );
        const parent = panelParentOf(mesh, face);
        // On the rails: exact.
        const onRails = splitPanel(parent, { u0: 0, u1: 0.5, v0: 0, v1: 1 });
        expect(panelDeviation(parent, onRails, { u0: 0, u1: 0.5, v0: 0, v1: 1 })).toBeLessThan(EXACT);
        // Between them: refused.
        let err: unknown = null;
        try { splitPanel(parent, { u0: 0, u1: 0.5, v0: 0, v1: 0.5 }); } catch (e) { err = e; }
        expect(err).toBeInstanceOf(PanelSplitRefusal);
        expect((err as PanelSplitRefusal).reason).toBe('iso-curve-not-exact');
    });

    it('refuses a planar face as not-ruled', () => {
        const { mesh, face } = loopFace(
            [new Vector3(0, 0, 0), new Vector3(1, 0, 0), new Vector3(0, 1, 0)],
            [LINE_CURVE, LINE_CURVE, LINE_CURVE],
        );
        expect(() => panelParentOf(mesh, face)).toThrow(PanelSplitRefusal);
    });
});

describe('splitPanel — ruled-chain parents', () => {
    /** A six-corner ruled chain: chain A bent at u ≈ 0.31 at z = 0, chain B with a breakpoint at u = ½ at z = 2. */
    function chain() {
        const a = [new Vector3(0, 0, 0), new Vector3(0.5, 0.5, 0), new Vector3(2, 0, 0)];
        const b = [new Vector3(0, 0, 2), new Vector3(1, 0, 2), new Vector3(2, 0, 2)];
        // Loop: A(0) → B(0) → B(½) → B(1) → A(1) → A(½).
        const { mesh, face } = loopFace([a[0], b[0], b[1], b[2], a[2], a[1]], new Array(6).fill(LINE_CURVE));
        const loop = mesh.getFaceHalfEdges(face, 'outer');
        const find = (p: Vector3, q: Vector3): HalfEdge => loop.find((h) => h.twin!.vertex.position.equals(p) && h.vertex.position.equals(q))!;
        face.surface = { kind: 'ruled-chain', rulingA: find(a[0], b[0]), rulingB: find(b[2], a[2]) };
        expect(ruledChainRails(mesh, face, face.surface)).not.toBeNull();
        return { mesh, face };
    }

    it('splits along u on the rails: ruled-chain and ruled-quad panels, wound as the parent', () => {
        const { mesh, face } = chain();
        const parent = panelParentOf(mesh, face);
        const rails = ruledChainRails(mesh, face, face.surface as never)!;
        // Spanning both breakpoints: a chain panel; inside one span: a quad.
        const wide = splitPanel(parent, { u0: 0.25, u1: 0.75, v0: 0, v1: 1 });
        expect([...wide.faces.values()][0].surface.kind).toBe('ruled-chain');
        expect(validateMesh(wide)).toEqual([]);
        const narrow = splitPanel(parent, { u0: 0, u1: 0.3, v0: 0, v1: 1 });
        const nf = [...narrow.faces.values()][0];
        expect(nf.surface.kind).toBe('ruled');
        expect(validateMesh(narrow)).toEqual([]);
        // Every panel corner is on the parent.
        for (const v of wide.vertices.values()) {
            const onParent = [0.25, 0.75, ...rails.ta, ...rails.tb].some((u) => [0, 1].some((t) => panelParentPoint(parent, u, t).distanceTo(v.position) < EXACT));
            expect(onParent).toBe(true);
        }
    });

    it('a panel between the rails that spans a breakpoint is refused when the chain is not linear in u', () => {
        const { mesh, face } = chain();
        const parent = panelParentOf(mesh, face);
        expect(() => splitPanel(parent, { u0: 0, u1: 1, v0: 0.5, v1: 1 })).toThrow(/v = 0.5/);
        // Inside one span it is a bilinear quad: exact.
        const quad = splitPanel(parent, { u0: 0, u1: 0.3, v0: 0.5, v1: 1 });
        expect([...quad.faces.values()][0].surface.kind).toBe('ruled');
    });
});

describe('panelBreakpoints', () => {
    it('by parameter: the fractions as given, ends exact', () => {
        const { mesh, face } = frustum(1, 1, 1, Math.PI);
        const parent = panelParentOf(mesh, face);
        expect(panelBreakpoints(parent, [0, 0.3, 1], { by: 'parameter' })).toEqual([0, 0.3, 1]);
    });

    it('by arc length on a Bézier rail: equal lengths, not equal parameter steps', () => {
        const ctrl = [new Vector3(0, 0, 0), new Vector3(0.2, 1, 0), new Vector3(0.4, 1, 0), new Vector3(3, 0, 0)];
        const { mesh, face } = loopFace(
            [ctrl[0], ctrl[3], new Vector3(3, 0, 1), new Vector3(0, 0, 1)],
            [{ type: 'bezier-cubic', controls: [ctrl[0], ctrl[1], ctrl[2], ctrl[3]] }, LINE_CURVE, LINE_CURVE, LINE_CURVE],
        );
        const parent = panelParentOf(mesh, face);
        const us = panelBreakpoints(parent, [0, 0.25, 0.5, 0.75, 1], { by: 'arc-length', alongV: 0 });
        expect(us[0]).toBe(0);
        expect(us[4]).toBe(1);
        // Measure each piece densely.
        const len = (a: number, b: number) => {
            let s = 0;
            const N = 20000;
            let prev = panelParentPoint(parent, a, 0);
            for (let k = 1; k <= N; k++) {
                const p = panelParentPoint(parent, a + ((b - a) * k) / N, 0);
                s += p.distanceTo(prev);
                prev = p;
            }
            return s;
        };
        const pieces = [0, 1, 2, 3].map((k) => len(us[k], us[k + 1]));
        for (const p of pieces) expect(Math.abs(p - pieces[0]) / pieces[0]).toBeLessThan(1e-7);
        expect(Math.abs(us[2] - 0.5)).toBeGreaterThan(0.01);
    });

    it('by arc length on a cone: measured on the iso-line asked for', () => {
        const { mesh, face } = frustum(2, 1, 1, Math.PI);
        const parent = panelParentOf(mesh, face);
        // Arcs have uniform speed: arc length and parameter agree.
        const us = panelBreakpoints(parent, [0, 1 / 3, 2 / 3, 1], { by: 'arc-length', alongV: 0.5 });
        expect(us[1]).toBeCloseTo(1 / 3, 12);
        expect(us[2]).toBeCloseTo(2 / 3, 12);
    });
});
