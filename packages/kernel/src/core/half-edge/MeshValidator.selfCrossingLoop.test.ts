/**
 * `validateMesh` rule 8g: a face without holes whose outer loop crosses
 * itself is invalid.
 *
 * Rule 8e tests loop crossings only on faces with holes. A push that slid
 * a wall's edge past the wall's far side (the verb fuzzer, 2026-11-17:
 * a triangle beside a wall pulled 1.5 down through the wall's bottom
 * edge) left a figure-eight wall loop that every rule passed. Its tab
 * winds against the rest of the wall, so the soup `halfEdgeToMeshGL`
 * builds from it encloses 6.84 where the solid's corner fan reads 4.03.
 */
import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { Matrix4, Quaternion, Vector3 } from '../math/linear';
import { HalfEdgeMesh } from './HalfEdgeMesh';
import { addCuboidShell, addPolygonPrismShell } from './CuboidBuilder';
import { selfCrossingOuterLoops } from './SelfCrossingLoop';
import { validateMesh } from './MeshValidator';
import { applySolidEdgeFillet, planSolidEdgeFilletFor } from './SolidEdgeFillet';
import { consistentArcs, reconcileArcs } from '../commands/CurveReconciler';
import { draw, MeshHistory } from '../../kernel';
import { meshVerbContext } from '../kernelApi';
import { normalizeArcBasis } from './ArcBasis';

const FIXTURE = join(__dirname, '..', '..', '..', '..', '..', 'test-models', 'kernel', 'verb-fuzz-tab-wall.json');

function load(m = new Matrix4()): HalfEdgeMesh {
    const mesh = new HalfEdgeMesh();
    mesh.fromJSON(JSON.parse(readFileSync(FIXTURE, 'utf8')));
    for (const v of mesh.vertices.values()) v.position.applyMatrix4(m);
    return mesh;
}

const FRAMES: [string, Matrix4][] = [
    ['as built', new Matrix4()],
    [
        'turned, off-origin, scaled',
        new Matrix4().compose(
            new Vector3(312.5, -48.1, 1027.0),
            new Quaternion().setFromAxisAngle(new Vector3(0.3, -0.8, 0.5).normalize(), 1.1),
            new Vector3(40, 40, 40),
        ),
    ],
];

describe('validateMesh rule 8g: a single-loop face does not cross itself', () => {
    for (const [name, m] of FRAMES) {
        it(`reports the figure-eight wall a push left (${name})`, () => {
            const errors = validateMesh(load(m), '+1', { expectClosed: true });
            const crossing = errors.filter((e) => e.includes('outer edge') && e.includes('crosses'));
            expect(crossing).toHaveLength(1);
            expect(crossing[0]).toMatch(/^Face mwpe1v4o_z:/);
        });
    }

    it('passes a plain box', () => {
        const box = new HalfEdgeMesh();
        addCuboidShell(box, { min: new Vector3(0, 0, 0), max: new Vector3(3, 2, 1) });
        expect(validateMesh(box, '+1', { expectClosed: true })).toEqual([]);
    });

    // Thingi10K 636800 (2026-11-18): the BSP's coplanar merge of a letter's
    // stroke left a loop that runs up to a corner and back down along the
    // same line (the spike is ~1e-5 wide on a 25-unit part) before going on
    // up. Its edges lie along each other: a sliver thinner than the band,
    // not a crossing. The near-parallel pair still yields an intersection
    // point, so rule 8g reported it and the cut was refused.
    it('passes a loop folded back along itself (Thingi10K 636800)', () => {
        const xz: [number, number][] = [
            [-5.749975577905458, 1.4399482512518667],
            [-1.042042220316795, 12.244205145784981],
            [2.54974365234375, 20.48703919897563],
            [1.800769087027797, 18.76819180638533],
            [4.209785989179173, 24.29672846287203],
            [5.082426067566518, 24.29672846287203],
            [3.354278564453125, 20.33077432525762],
            [0.352935791015625, 13.443016070250446],
            [-4.877357808022937, 1.4399482512518667],
        ];
        const mesh = new HalfEdgeMesh();
        addPolygonPrismShell(mesh, xz.map(([x, z]) => new Vector3(x, -15.416965071808846, z)), 2);
        expect(selfCrossingOuterLoops(mesh)).toEqual([]);
    });

    it('still reports a loop that crosses itself at an angle (Thingi10K 112421 push)', () => {
        const xy: [number, number][] = [
            [2.512568950653076, 3.0501813888549805],
            [2.503514289855957, 3.02310848236084],
            [2.5852582454681396, 3.030916690826416],
            [2.444601853671122, 3.030916690826416],
            [2.444601853671122, 2.8679254055023193],
        ];
        const mesh = new HalfEdgeMesh();
        addPolygonPrismShell(mesh, xy.map(([x, y]) => new Vector3(x, y, 0.2663041949272156)), 0.1);
        expect(selfCrossingOuterLoops(mesh).length).toBeGreaterThan(0);
    });

    // Fuzz hunt bucket a339fd7aa8: a box's bottom edge filleted, then the
    // fillet's upper end on the front wall dragged to x = -1, past the
    // wall's far side. The wall's straight edges cross; its loop also holds
    // the fillet's arc, and the rule used to skip any loop with a curved
    // edge, so the crossing passed until a re-fit turned the arc to a line.
    it('reports straight edges that cross in a loop that also has an arc', () => {
        const mesh = new HalfEdgeMesh();
        addCuboidShell(mesh, { min: new Vector3(0, 0, 0), max: new Vector3(1, 1, 1) });
        const at = (p: Vector3, x: number, y: number, z: number): boolean => p.distanceTo(new Vector3(x, y, z)) < 1e-9;
        const edge = [...mesh.halfEdges.values()].find((h) =>
            at(h.twin!.vertex.position, 1, 0, 0) && at(h.vertex.position, 1, 1, 0))!;
        const plan = planSolidEdgeFilletFor(mesh, edge, 0.1);
        if (!plan.ok) throw new Error('fillet refused');
        applySolidEdgeFillet(mesh, plan);
        expect(selfCrossingOuterLoops(mesh)).toEqual([]);
        const v = [...mesh.vertices.values()].find((w) => at(w.position, 1, 0, 0.1))!;
        v.position.set(-1, 0, 0);
        const errors = selfCrossingOuterLoops(mesh);
        expect(errors).toHaveLength(1);
        expect(errors[0]).toMatch(/crosses outer edge .* at \(0\.000, 0\.000, 0\.500\)/);
    });

    // A box's walls are flat `ruled` quads. A corner dragged across one
    // (to y = 0.6, past the wall's far side) crosses its edges. Rule 8g
    // leaves ruled faces alone (a ruled face may cross itself: a loft
    // paired half a turn round is kept), but `flatRuled` holds them to it.
    it('reports a flat ruled wall whose corner was dragged across it, when asked', () => {
        const mesh = new HalfEdgeMesh();
        addCuboidShell(mesh, { min: new Vector3(0, 0, 0), max: new Vector3(0.5, 0.5, 0.5) });
        expect(selfCrossingOuterLoops(mesh, { flatRuled: true })).toEqual([]);
        const v = [...mesh.vertices.values()].find((w) => w.position.lengthSq() === 0)!;
        v.position.set(0, 0.6, 0);
        expect(selfCrossingOuterLoops(mesh)).toEqual([]);
        const errors = selfCrossingOuterLoops(mesh, { flatRuled: true });
        expect(errors.some((e) => e.includes('at (0.000, 0.500, 0.083)'))).toBe(true);
    });

    // Fuzz hunt (makeFaceEdge bucket 1a44a26740, second route): a 4 x 2 box's
    // upright edge at (4, 2) rounded with radius 0.4, then the arc's end at
    // (4, 1.6) on the floor dragged to (0, 0.1). The re-fit keeps the arc's
    // angle on its new chord, and the arc swings below y = 0, through the
    // floor's straight side. Rule 8g used to test straight edges only.
    it('reports a re-fit arc that swings through a straight side of its face', () => {
        const mesh = new HalfEdgeMesh();
        addCuboidShell(mesh, { min: new Vector3(0, 0, 0), max: new Vector3(4, 2, 1) });
        const at = (p: Vector3, x: number, y: number, z: number): boolean => p.distanceTo(new Vector3(x, y, z)) < 1e-9;
        const edge = [...mesh.halfEdges.values()].find((h) =>
            at(h.twin!.vertex.position, 4, 2, 0) && at(h.vertex.position, 4, 2, 1))!;
        const plan = planSolidEdgeFilletFor(mesh, edge, 0.4);
        if (!plan.ok) throw new Error('fillet refused');
        applySolidEdgeFillet(mesh, plan);
        expect(selfCrossingOuterLoops(mesh)).toEqual([]);
        const arcs = consistentArcs(mesh);
        const v = [...mesh.vertices.values()].find((w) => at(w.position, 4, 1.6, 0))!;
        v.position.set(0, 0.1, 0);
        reconcileArcs(mesh, arcs, { notify: false });
        const floor = [...mesh.halfEdges.values()].find((h) => h.vertex === v && h.curve.type === 'arc' && h.face?.surface.kind === 'planar');
        expect(floor).toBeDefined();
        const errors = selfCrossingOuterLoops(mesh);
        // The arc crosses the straight side it leaves from, and the floor's far side.
        expect(errors.some((e) => e.startsWith(`Face ${floor!.face!.id}:`))).toBe(true);
    });

    it('reports a three-edge cap whose arc swings through the side it shares a corner with', () => {
        // A quarter cylinder pushed in to a sliver, its flat side then pulled
        // out round the arc past the sliver's far side (fuzz hunt run 33):
        // each cap is an arc and two lines, the arc crossing one of the lines
        // away from their shared corner.
        const mesh = new HalfEdgeMesh();
        mesh.fromJSON(JSON.parse(readFileSync(join(__dirname, '..', '..', '..', '..', '..', 'test-models', 'kernel', 'push-arc-past-sliver-side.json'), 'utf8')));
        const caps = [...mesh.faces.values()].filter((f) => f.surface.kind === 'planar' && mesh.getFaceHalfEdges(f, 'outer').length === 3);
        expect(caps).toHaveLength(2);
        const errors = selfCrossingOuterLoops(mesh);
        for (const cap of caps) expect(errors.some((e) => e.startsWith(`Face ${cap.id}:`) && / at \(0\.750, -0\.661, /.test(e))).toBe(true);
        expect(validateMesh(mesh).length).toBeGreaterThan(0);
    });

    it('passes pie slices: a straight edge from the end of an arc meets its circle only there', async () => {
        for (const sweepDegrees of [45, 90, 180, 270]) {
            const history = new MeshHistory();
            const mesh = new HalfEdgeMesh();
            const made = await draw.cuboid(meshVerbContext(mesh, history), {
                base: { kind: 'sector', center: [0, 0, 0], rim: [1, 0, 0], normal: [0, 0, 1], sweepDegrees },
                height: 0.5,
            });
            expect(made.ok).toBe(true);
            expect(selfCrossingOuterLoops(mesh)).toEqual([]);
        }
    });
    // (#861): a flat face whose two arcs bulge toward each other until
    // each passes through the other (RuledExtrude's lens with its arcs
    // turned inward) crossed itself, and no rule read two curved edges.
    it('reports two arcs of one face that cross each other', () => {
        const lens = (inward: boolean): HalfEdgeMesh => {
            const mesh = new HalfEdgeMesh();
            const faces = addPolygonPrismShell(mesh, [new Vector3(0, 0, 0), new Vector3(0, 2, 0), new Vector3(4, 2, 0), new Vector3(4, 0, 0)], 1);
            // The prism's caps are flat `ruled` quads; the face a drawn outline closes is `planar`.
            for (const f of faces) if (mesh.getFaceVertices(f).every((v) => v.position.z === 0)) f.surface = { kind: 'planar' };
            const r = Math.sqrt(5);
            // The arc through (ax, ay) and (bx, by) on the circle about (2, cy), the short way.
            const bend = (ax: number, ay: number, bx: number, by: number, cy: number): void => {
                const h = [...mesh.halfEdges.values()].find((e) =>
                    e.twin!.vertex.position.distanceTo(new Vector3(ax, ay, 0)) < 1e-9 &&
                    e.vertex.position.distanceTo(new Vector3(bx, by, 0)) < 1e-9)!;
                const a0 = Math.atan2(ay - cy, ax - 2);
                let sweep = Math.atan2(by - cy, bx - 2) - a0;
                if (sweep > Math.PI) sweep -= 2 * Math.PI;
                if (sweep < -Math.PI) sweep += 2 * Math.PI;
                const arc = normalizeArcBasis({
                    type: 'arc', center: new Vector3(2, cy, 0), normal: new Vector3(0, 0, 1),
                    refAxis: new Vector3(1, 0, 0), radius: r, startAngle: a0, sweepAngle: sweep,
                });
                h.curve = arc;
                h.twin!.curve = arc;
            };
            // Inward, the top arc dips to y = 0.764 and the bottom one rises to y = 1.236.
            bend(0, 2, 4, 2, inward ? 3 : 1);
            bend(4, 0, 0, 0, inward ? -1 : 1);
            return mesh;
        };
        expect(selfCrossingOuterLoops(lens(false))).toEqual([]);
        const errors = selfCrossingOuterLoops(lens(true));
        expect(errors).toHaveLength(1);
        expect(errors[0]).toMatch(/crosses outer edge/);
        expect(validateMesh(lens(true)).join('\n')).toMatch(/crosses outer edge/);
        expect(validateMesh(lens(false)).join('\n')).not.toMatch(/crosses outer edge/);
    });
});
