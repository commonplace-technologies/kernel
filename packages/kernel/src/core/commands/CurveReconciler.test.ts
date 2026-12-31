/**
 * ADR-091 — a direct edit reconciles the curve it moved.
 *
 * ADR-091's load-bearing rule: derivation is never the only path, and a
 * direct edit always wins and breaks the link. An arc's `center` /
 * `radius` / `sweepAngle` IS a derivation — points derived from
 * parameters — so moving an endpoint must either RE-FIT the parameters
 * to the geometry or DEMOTE the curve to something honest. What must
 * never happen is the third thing, which is what happened before this:
 * keep an exact description that no longer describes the geometry.
 *
 * Measured before the fix, dragging a circle's rim from r=5 to r=7:
 *   arcLength reported   31.4159   (2π×5 — the stale stored radius)
 *   the drawn polyline   34.6557
 *   a true circle at r=7 43.9823
 * with `validateMesh` reporting CLEAN throughout.
 *
 * Which arc a re-fit gives (decision 2026-10-03): the same circle
 * when an end slid along it, otherwise the same included angle on the
 * new chord. A line only when the two ends of an open arc have met, and
 * never for a full circle. And the pass sees a command that restores the
 * mesh from a snapshot first, which every gizmo command does: its
 * baseline holds arc values, not curve objects.
 */
import { afterAll, beforeAll, describe, it, expect } from 'vitest';
import { Vector3 } from '../math/linear';
import { HalfEdgeMesh, type HalfEdge, type Vertex } from '../half-edge/HalfEdgeMesh';
import type { ArcCurve } from '../half-edge/EdgeCurve';
import { tessellateHalfEdge } from '../half-edge/EdgeTessellation';
import { perpendicular } from '../half-edge/DevelopedArcTrim.testutil';
import { validateMesh } from '../half-edge/MeshValidator';
import { arcFromThreePoints, arcLength, pointOnArc } from '../math/ArcMath';
import { MeshHistory } from './MeshHistory';
import { _resetMeshPostconditionGate, setMeshPostconditionGate } from './MeshPostconditionGate';
import { SnapshotCommand } from './MeshCommands';
import { rewriteEdgeCurve } from '../half-edge/EdgeCurveCopy';
import {
    consistentArcs,
    reconcileArcs,
    setCurveReconciliationHandler,
    type CurveReconciliation,
} from './CurveReconciler';

function circleMesh(radius: number) {
    const mesh = new HalfEdgeMesh();
    const { vertex } = mesh.makeCircleEdge(new Vector3(0, 0, 0), radius, new Vector3(0, 0, 1));
    const he = [...mesh.halfEdges.values()].find((h) => h.curve.type !== 'line')!;
    return { mesh, vertex, he };
}

/** Length of what is actually drawn — the ground truth any readout must match. */
function drawnLength(he: Parameters<typeof tessellateHalfEdge>[0]) {
    const pts = tessellateHalfEdge(he);
    let total = 0;
    for (let i = 1; i < pts.length; i++) total += pts[i].distanceTo(pts[i - 1]);
    return total;
}

// These commands edit the mesh by hand, and some leave what the
// postcondition gate refuses (an arc's ends brought together, an arc
// rewritten off its ends). The file reads the reconciler, not the gate, so
// the gate is off here whatever the suite's settings.
beforeAll(() => { setMeshPostconditionGate(false); });
afterAll(() => { _resetMeshPostconditionGate(); });

describe('moving a vertex reconciles its curve', () => {
    it('a circle whose rim is dragged out RE-FITS to the new radius', () => {
        const { mesh, vertex, he } = circleMesh(5);
        const cmds = new MeshHistory();

        cmds.execute(new SnapshotCommand(mesh, () => {
            vertex.position.add(new Vector3(2, 0, 0));   // r=5 → r=7
        }, 'drag rim'));

        const arc = he.curve as ArcCurve;
        expect(arc.type, 'a circle stays an arc — the re-fit is available').toBe('arc');
        expect(arc.radius).toBeCloseTo(7, 6);
        expect(vertex.position.distanceTo(arc.center)).toBeCloseTo(arc.radius, 6);
    });

    it('THE SYMPTOM — the readout now agrees with the drawing', () => {
        const { mesh, vertex, he } = circleMesh(5);
        const cmds = new MeshHistory();
        cmds.execute(new SnapshotCommand(mesh, () => {
            vertex.position.add(new Vector3(2, 0, 0));
        }, 'drag rim'));

        const reported = arcLength(he.curve as ArcCurve);
        const drawn = drawnLength(he);
        // Before the fix these were 31.4159 vs 34.6557 — 9.3% apart.
        expect(reported).toBeCloseTo(drawn, 1);
        expect(reported).toBeCloseTo(2 * Math.PI * 7, 1);
    });

    it('an UNTOUCHED arc is left exactly alone', () => {
        const { mesh, he } = circleMesh(5);
        const before = { ...(he.curve as ArcCurve) };
        const cmds = new MeshHistory();
        cmds.execute(new SnapshotCommand(mesh, () => {
            mesh.addVertex(new Vector3(99, 99, 0));      // unrelated edit
        }, 'unrelated'));

        const after = he.curve as ArcCurve;
        expect(after.type).toBe('arc');
        expect(after.radius).toBeCloseTo(before.radius, 12);
        expect(after.startAngle).toBeCloseTo(before.startAngle, 12);
        expect(after.sweepAngle).toBeCloseTo(before.sweepAngle, 12);
    });

    it('a full circle whose vertex is lifted OFF its plane keeps its center and tilts; it is never a line', () => {
        // A straight self-loop has no length, so there is nothing to
        // demote a circle to. It keeps its center, and its rim goes
        // through the vertex: it turns and resizes about the center.
        const { mesh, vertex, he } = circleMesh(5);
        const cmds = new MeshHistory();
        cmds.execute(new SnapshotCommand(mesh, () => {
            vertex.position.add(new Vector3(0, 0, 3));   // lift off z=0
        }, 'lift off-plane'));

        const arc = he.curve as ArcCurve;
        expect(arc.type).toBe('arc');
        expect(arc.center.length()).toBeLessThan(1e-12);
        expect(arc.radius).toBeCloseTo(Math.hypot(5, 3), 12);
        expect(Math.abs(arc.sweepAngle)).toBeCloseTo(2 * Math.PI, 12);
        expect(pointOnArc(arc, 0).distanceTo(vertex.position)).toBeLessThan(1e-12);
        // The vertex is in the circle's plane.
        expect(Math.abs(arc.normal.dot(vertex.position))).toBeLessThan(1e-12);
        expect(validateMesh(mesh)).toEqual([]);
    });

    it('a full circle whose vertex is put ON its center goes with the vertex as it is', () => {
        const { mesh, vertex, he } = circleMesh(5);
        new MeshHistory().execute(new SnapshotCommand(mesh, () => {
            vertex.position.set(0, 0, 0);
        }, 'onto the center'));
        const arc = he.curve as ArcCurve;
        expect(arc.type).toBe('arc');
        expect(arc.radius).toBe(5);
        expect(arc.center.distanceTo(new Vector3(-5, 0, 0))).toBeLessThan(1e-12);
        expect(pointOnArc(arc, 0).distanceTo(vertex.position)).toBeLessThan(1e-12);
    });
});

// ---------------------------------------------------------------------------
// Which arc, and which commands (2026-10-03)
// ---------------------------------------------------------------------------

interface Plane {
    name: string;
    center: Vector3;
    axis: Vector3;
    R: number;
}
const PLANES: Plane[] = [
    { name: 'XY at the origin', center: new Vector3(), axis: new Vector3(0, 0, 1), R: 5 },
    { name: 'tilted, off-origin', center: new Vector3(13.7, -4.2, 6.9), axis: new Vector3(0.31, -0.52, 0.79).normalize(), R: 5 },
    {
        name: 'building scale, tilted, off-origin',
        center: new Vector3(250, -130, 12), axis: new Vector3(-0.4, 0.3, 0.86).normalize(), R: 40,
    },
];

/** An open arc of `plane`'s circle from `fromDeg` to `toDeg`, as a wire between two vertices. */
function openArc(plane: Plane, fromDeg: number, toDeg: number) {
    const u = perpendicular(plane.axis);
    const v = new Vector3().crossVectors(plane.axis, u);
    const at = (deg: number, r = plane.R): Vector3 => plane.center.clone()
        .addScaledVector(u, r * Math.cos((deg * Math.PI) / 180))
        .addScaledVector(v, r * Math.sin((deg * Math.PI) / 180));
    const mesh = new HalfEdgeMesh();
    const a = mesh.addVertex(at(fromDeg));
    const b = mesh.addVertex(at(toDeg));
    mesh.makeArcEdge(a, b, arcFromThreePoints(at(fromDeg), at((fromDeg + toDeg) / 2), at(toDeg)));
    return { mesh, a, b, u, v, at, scale: plane.R + plane.center.length() };
}

/** The arc joining two vertices, read again by its ends (a reload makes new objects). */
function arcOf(mesh: HalfEdgeMesh, a: Vertex, b: Vertex): { he: HalfEdge; arc: ArcCurve } {
    for (const he of mesh.halfEdges.values()) {
        if (he.vertex.id === a.id && he.twin?.vertex.id === b.id) return { he, arc: he.curve as ArcCurve };
    }
    throw new Error('arcOf: no edge joins those vertices');
}

/** Run `edit` as a command; `reload` restores the mesh from a snapshot first, as every gizmo command does. */
function asCommand(mesh: HalfEdgeMesh, reload: boolean, edit: () => void): CurveReconciliation[] {
    const events: CurveReconciliation[] = [];
    setCurveReconciliationHandler((batch) => events.push(...batch));
    const start = mesh.toJSON();
    try {
        new MeshHistory().execute(new SnapshotCommand(mesh, () => {
            if (reload) mesh.fromJSON(start);
            edit();
        }, 'edit'));
    } finally {
        setCurveReconciliationHandler(null);
    }
    return events;
}

/** How far the arc's own endpoints are from its vertices. */
function gap(mesh: HalfEdgeMesh, a: Vertex, b: Vertex): number {
    const { arc } = arcOf(mesh, a, b);
    const [pa, pb] = [mesh.vertices.get(a.id)!.position, mesh.vertices.get(b.id)!.position];
    const [s, e] = [pointOnArc(arc, 0), pointOnArc(arc, 1)];
    return Math.min(s.distanceTo(pa) + e.distanceTo(pb), s.distanceTo(pb) + e.distanceTo(pa));
}

for (const reload of [false, true]) {
    describe(`an open arc whose end moved${reload ? ', in a command that restores the mesh first' : ''}`, () => {
        for (const plane of PLANES) {
            describe(plane.name, () => {
                const sweep = (100 * Math.PI) / 180;

                it('moved off its circle, in its plane: the same angle on the new chord', () => {
                    const f = openArc(plane, 10, 110);
                    const events = asCommand(f.mesh, reload, () => {
                        f.mesh.vertices.get(f.b.id)!.position.copy(f.at(125, plane.R * 1.4));
                    });
                    const { he, arc } = arcOf(f.mesh, f.a, f.b);
                    expect(arc.type).toBe('arc');
                    expect(gap(f.mesh, f.a, f.b)).toBeLessThan(1e-9 * f.scale);
                    expect(Math.abs(arc.sweepAngle)).toBeCloseTo(sweep, 12);
                    const chord = f.at(10).distanceTo(f.at(125, plane.R * 1.4));
                    expect(arc.radius / (chord / (2 * Math.sin(sweep / 2)))).toBeCloseTo(1, 12);
                    expect(Math.abs(arc.normal.dot(plane.axis))).toBeCloseTo(1, 12);
                    expect(events).toHaveLength(1);
                    expect(events[0]).toMatchObject({ action: 'refit', rule: 'same-angle' });
                    // The readout agrees with the drawing.
                    const pts = tessellateHalfEdge(he);
                    let drawn = 0;
                    for (let i = 1; i < pts.length; i++) drawn += pts[i].distanceTo(pts[i - 1]);
                    expect(drawn / arcLength(arc)).toBeCloseTo(1, 3);
                });

                it('slid along its circle: the same circle, and the sweep is re-read', () => {
                    const f = openArc(plane, 10, 110);
                    const before = arcOf(f.mesh, f.a, f.b).arc;
                    const [center, radius] = [before.center.clone(), before.radius];
                    const events = asCommand(f.mesh, reload, () => {
                        f.mesh.vertices.get(f.b.id)!.position.copy(f.at(140));
                    });
                    const { arc } = arcOf(f.mesh, f.a, f.b);
                    expect(arc.center.distanceTo(center)).toBeLessThan(1e-9 * f.scale);
                    expect(arc.radius / radius).toBeCloseTo(1, 9);
                    expect(Math.abs(arc.sweepAngle)).toBeCloseTo((130 * Math.PI) / 180, 9);
                    expect(gap(f.mesh, f.a, f.b)).toBeLessThan(1e-9 * f.scale);
                    expect(events[0]).toMatchObject({ action: 'refit', rule: 'same-center' });
                });

                it('lifted out of its plane: the arc tilts with its chord', () => {
                    const f = openArc(plane, 10, 110);
                    const oldNormal = arcOf(f.mesh, f.a, f.b).arc.normal.clone();
                    const oldChord = f.at(110).sub(f.at(10));
                    const lifted = f.at(110).addScaledVector(plane.axis, 0.7 * plane.R);
                    asCommand(f.mesh, reload, () => {
                        f.mesh.vertices.get(f.b.id)!.position.copy(lifted);
                    });
                    const { arc } = arcOf(f.mesh, f.a, f.b);
                    const newChord = lifted.clone().sub(f.at(10));
                    expect(arc.type).toBe('arc');
                    expect(gap(f.mesh, f.a, f.b)).toBeLessThan(1e-9 * f.scale);
                    expect(Math.abs(arc.sweepAngle)).toBeCloseTo(sweep, 12);
                    expect(arc.radius / (newChord.length() / (2 * Math.sin(sweep / 2)))).toBeCloseTo(1, 12);
                    expect(Math.abs(arc.normal.dot(newChord.clone().normalize()))).toBeLessThan(1e-9);
                    expect(arc.normal.angleTo(oldNormal)).toBeLessThanOrEqual(newChord.angleTo(oldChord) + 1e-9);
                });

                it('BOTH ends moved along its axis of symmetry: moved whole, not re-read about the old center', () => {
                    // The two ends land at one distance from the old center.
                    // That is a move, not a slide: the arc goes with them.
                    const f = openArc(plane, 10, 110);
                    const before = arcOf(f.mesh, f.a, f.b).arc;
                    const [center, radius] = [before.center.clone(), before.radius];
                    const along = f.at(60).sub(plane.center).normalize().multiplyScalar(0.3 * plane.R);
                    const events = asCommand(f.mesh, reload, () => {
                        f.mesh.vertices.get(f.a.id)!.position.add(along);
                        f.mesh.vertices.get(f.b.id)!.position.add(along);
                    });
                    const { arc } = arcOf(f.mesh, f.a, f.b);
                    expect(arc.center.distanceTo(center.clone().add(along))).toBeLessThan(1e-9 * f.scale);
                    expect(arc.radius / radius).toBeCloseTo(1, 12);
                    expect(Math.abs(arc.sweepAngle)).toBeCloseTo(sweep, 12);
                    expect(events[0]).toMatchObject({ action: 'refit', rule: 'same-angle' });
                });

                it('the two ends brought together: no arc is left, and it says so', () => {
                    const f = openArc(plane, 10, 110);
                    const events = asCommand(f.mesh, reload, () => {
                        f.mesh.vertices.get(f.b.id)!.position.copy(f.at(10));
                    });
                    expect(arcOf(f.mesh, f.a, f.b).he.curve.type).toBe('line');
                    expect(events[0]).toMatchObject({ action: 'demoted' });
                });
            });
        }
    });
}

describe('delta form by value: only arcs this command moved out from under', () => {
    const plane = PLANES[1];

    it('an arc already stale on the way in is left alone, by a command that restores the mesh first', () => {
        const f = openArc(plane, 10, 110);
        // Stale before any command: nothing reconciles a bare edit.
        f.mesh.vertices.get(f.b.id)!.position.copy(f.at(125, plane.R * 1.4));
        const stale = JSON.stringify(arcOf(f.mesh, f.a, f.b).arc);
        const events = asCommand(f.mesh, true, () => {
            // Moves the stale arc's other end too.
            f.mesh.vertices.get(f.a.id)!.position.add(new Vector3(0.5, 0.25, 0));
        });
        expect(events).toEqual([]);
        expect(JSON.stringify(arcOf(f.mesh, f.a, f.b).arc)).toBe(stale);
    });

    it('an arc the command itself re-wrote is left alone', () => {
        const f = openArc(plane, 10, 110);
        const events = asCommand(f.mesh, true, () => {
            // A tool that writes parameters which do not meet the ends (as
            // the fillet tool's arc does) owns that description.
            rewriteEdgeCurve<ArcCurve>(arcOf(f.mesh, f.a, f.b).he, (c) => { c.radius *= 1.25; });
        });
        expect(events).toEqual([]);
        expect(arcOf(f.mesh, f.a, f.b).arc.radius / plane.R).toBeCloseTo(1.25, 12);
    });

    it('an arc the command drew is left alone', () => {
        const f = openArc(plane, 10, 110);
        let c: Vertex | null = null;
        const events = asCommand(f.mesh, true, () => {
            const b = f.mesh.vertices.get(f.b.id)!;
            c = f.mesh.addVertex(f.at(200));
            // Drawn with a radius that does not reach its ends.
            const drawn = arcFromThreePoints(f.at(110), f.at(155), f.at(200));
            drawn.radius *= 1.1;
            f.mesh.makeArcEdge(b, c, drawn);
        });
        expect(events).toEqual([]);
        expect(arcOf(f.mesh, f.b, c!).arc.radius / plane.R).toBeCloseTo(1.1, 12);
    });

    it('reconciling twice changes nothing the second time', () => {
        const f = openArc(plane, 10, 110);
        const baseline = consistentArcs(f.mesh);
        f.mesh.vertices.get(f.b.id)!.position.copy(f.at(125, plane.R * 1.4));
        expect(reconcileArcs(f.mesh, baseline)).toHaveLength(1);
        const once = JSON.stringify(f.mesh.toJSON());
        expect(reconcileArcs(f.mesh, baseline)).toEqual([]);
        expect(reconcileArcs(f.mesh, consistentArcs(f.mesh))).toEqual([]);
        expect(JSON.stringify(f.mesh.toJSON())).toBe(once);
    });

    it('a baseline taken once holds across a restore of the same state (a preview frame)', () => {
        const f = openArc(plane, 10, 110);
        const start = f.mesh.toJSON();
        const baseline = consistentArcs(f.mesh);
        const frames: string[] = [];
        for (const r of [1.2, 1.4, 1.2]) {
            f.mesh.fromJSON(start);
            f.mesh.vertices.get(f.b.id)!.position.copy(f.at(125, plane.R * r));
            expect(reconcileArcs(f.mesh, baseline, { notify: false })).toHaveLength(1);
            expect(gap(f.mesh, f.a, f.b)).toBeLessThan(1e-9 * f.scale);
            frames.push(JSON.stringify(arcOf(f.mesh, f.a, f.b).arc));
        }
        // The same target gives the same arc, whatever came between.
        expect(frames[2]).toBe(frames[0]);
        expect(frames[1]).not.toBe(frames[0]);
    });

    it('a preview does not report; a commit does', () => {
        const f = openArc(plane, 10, 110);
        const baseline = consistentArcs(f.mesh);
        const start = f.mesh.toJSON();
        const seen: CurveReconciliation[] = [];
        setCurveReconciliationHandler((batch) => seen.push(...batch));
        try {
            f.mesh.vertices.get(f.b.id)!.position.copy(f.at(125, plane.R * 1.4));
            reconcileArcs(f.mesh, baseline, { notify: false });
            expect(seen).toEqual([]);
            f.mesh.fromJSON(start);
            f.mesh.vertices.get(f.b.id)!.position.copy(f.at(125, plane.R * 1.4));
            reconcileArcs(f.mesh, baseline);
            expect(seen).toHaveLength(1);
        } finally {
            setCurveReconciliationHandler(null);
        }
    });
});
