/**
 * R1 — the inward push of a flat face carved into a solid with curved
 * faces keeps them (`ExactCarve.ts`): a block with a round hole, its holed
 * top pushed in, is the shorter block with the shorter hole, the hole's
 * wall still on its cylinder. The polyhedral composer returned it as flat
 * triangles (NIST FTC 08 AP242-e2: 247 faces → 17,661).
 */
import { afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { meshVerbContext, type MeshHostContext } from '../commands/MeshHistory';
import { Vector3 } from '../math/linear';
import { _resetMeshPostconditionGate, setMeshPostconditionGate, setMeshPostconditionRefusalHandler } from '../commands/MeshPostconditionGate';
import { addCuboidShell, addCurvedPolygonPrismShell } from './CuboidBuilder';
import type { ArcCurve, EdgeCurveJSON, RationalBezierCubic } from './EdgeCurve';
import { HalfEdgeMesh, type Face } from './HalfEdgeMesh';
import { flatFaceNormal } from './FaceRegion';
import { setEdgeCurve } from './RadialRingCore';
import { computeSignedVolume, validateMesh } from './MeshValidator';
import { loadKernel } from '../kernelLoad';
import { exactBoolean } from '../bsp/ExactBoolean';
import { carveCutterExactly, fuseSolidExactly, loadExactCarve } from '../bsp/TrimmedRailDrill';
import { pushFaceVerb } from '../verbs/offsetVerb';
import { activeMesh } from '../verbs/VerbCore';
import { arcFromThreePoints } from '../math/ArcMath';
import { carveCurvedFaceExactly, carveFlatFaceExactly, concentricWallPrism, pushCylinderWallPastReach, extrudedWallPrism, flatFacePrism, hasCurvedFace, solidStandingOn } from './ExactCarve';

const R = 0.5;

/** A round prism of radius `r` about (2, 2), z from `z0` to `z1`: three 120° arcs. */
function roundPrism(z0 = -1, z1 = 3, r = R): HalfEdgeMesh {
    const corners: Vector3[] = [];
    const curves: EdgeCurveJSON[] = [];
    for (let k = 0; k < 3; k++) {
        const a = (2 * Math.PI * k) / 3;
        corners.push(new Vector3(2 + r * Math.cos(a), 2 + r * Math.sin(a), z0));
        curves.push({ type: 'arc', center: [2, 2, z0], normal: [0, 0, 1], radius: r, startAngle: a, sweepAngle: (2 * Math.PI) / 3, refAxis: [1, 0, 0] });
    }
    const m = new HalfEdgeMesh();
    addCurvedPolygonPrismShell(m, corners, curves, z1 - z0);
    return m;
}

/** A 4 × 4 × 2 block with the round hole through it. */
function holedBlock(): HalfEdgeMesh {
    return withBlock(roundPrism(), 'difference');
}

/** The 4 × 4 × 2 block combined with `other`. */
function withBlock(other: HalfEdgeMesh, op: 'difference' | 'union'): HalfEdgeMesh {
    const block = new HalfEdgeMesh();
    addCuboidShell(block, { min: new Vector3(0, 0, 0), max: new Vector3(4, 4, 2) });
    const r = exactBoolean(block, other, op);
    if (r.kind !== 'exact') throw new Error(`block ${op}: ${r.stage} ${r.reason}`);
    return r.mesh;
}

/** A context whose active mesh is `mesh`'s copy. */
function verbContext(mesh: HalfEdgeMesh): MeshHostContext {
    const ctx: MeshHostContext = meshVerbContext(new HalfEdgeMesh());
    activeMesh(ctx).fromJSON(mesh.toJSON());
    return ctx;
}

const top = (mesh: HalfEdgeMesh, z: number): Face => {
    const f = [...mesh.faces.values()].find((g) => !!flatFaceNormal(mesh, g) && mesh.getFaceVertices(g).every((v) => Math.abs(v.position.z - z) < 1e-9));
    if (!f) throw new Error(`no flat face at z = ${z}`);
    return f;
};

const kinds = (mesh: HalfEdgeMesh): string => [...mesh.faces.values()].map((f) => f.surface.kind).sort().join(',');

beforeAll(async () => {
    await Promise.all([loadKernel(), loadExactCarve()]);
}, 60_000);

beforeEach(() => {
    setMeshPostconditionGate(true);
    setMeshPostconditionRefusalHandler(() => {});
});
afterEach(() => { _resetMeshPostconditionGate(); });

describe('ExactCarve — a flat face pushed into a solid with curved faces', () => {
    it('leaves a solid of flat faces alone (the composer carves it exactly)', () => {
        const box = new HalfEdgeMesh();
        addCuboidShell(box, { min: new Vector3(0, 0, 0), max: new Vector3(1, 1, 1) });
        expect(hasCurvedFace(box)).toBe(false);
        expect(carveFlatFaceExactly(box, top(box, 1), -0.5, false, () => { throw new Error('asked'); }, () => { throw new Error('refused'); })).toBe('unused');
    });

    it('sweeps the face with its curves: an arc stays an arc, its wall curved', () => {
        const host = holedBlock();
        const disc = roundPrism();
        const cap = top(disc, 3);
        const prism = flatFacePrism(disc, cap, -1)!;
        expect(validateMesh(prism, '+1', { expectClosed: true })).toEqual([]);
        expect([...prism.halfEdges.values()].some((h) => h.curve.type === 'arc')).toBe(true);
        expect(Math.abs((4 * computeSignedVolume(prism)) / computeSignedVolume(disc) - 1)).toBeLessThan(1e-6);
        expect(hasCurvedFace(host)).toBe(true);
    });

    it('a half circle over a small notch: the prism faces out, though its corners alone wind the other way (ABC 69613)', () => {
        // The outline: a half circle of radius 1 from (1, 0) round to (-1, 0), then along the diameter
        // with a notch up into it at (0, 0.3). The corners' polygon is the notch alone, wound against the outline.
        const sheet = new HalfEdgeMesh();
        const at = (x: number, y: number) => sheet.addVertex(new Vector3(x, y, 0));
        const [east, west, a, tip, b] = [at(1, 0), at(-1, 0), at(-0.2, 0), at(0, 0.3), at(0.2, 0)];
        sheet.makeArcEdge(east, west, arcFromThreePoints(east.position, new Vector3(0, 1, 0), west.position)!);
        sheet.makeFaceEdge(west, a);
        sheet.makeFaceEdge(a, tip);
        sheet.makeFaceEdge(tip, b);
        sheet.makeFaceEdge(b, east);
        expect(sheet.faces.size).toBe(1);
        const prism = flatFacePrism(sheet, [...sheet.faces.values()][0], -1)!;
        expect(validateMesh(prism, '+1', { expectClosed: true })).toEqual([]);
        expect(computeSignedVolume(prism)).toBeCloseTo(Math.PI / 2 - 0.06, 6);
    });

    it('a Bézier dome over a small notch: the prism faces out too, its Bézier pieces cut till the corners agree (ABC 00066670)', () => {
        // As above with the half circle a cubic Bézier (a thread's end face: its outline all Bézier pieces,
        // whose corners alone wind against it). Cutting arcs in quarters left the Bézier piece whole.
        const sheet = new HalfEdgeMesh();
        const at = (x: number, y: number) => sheet.addVertex(new Vector3(x, y, 0));
        const [east, west, a, tip, b] = [at(1, 0), at(-1, 0), at(-0.2, 0), at(0, 0.3), at(0.2, 0)];
        const dome: RationalBezierCubic = {
            type: 'rational-bezier-cubic',
            controls: [new Vector3(1, 0, 0), new Vector3(1, 4 / 3, 0), new Vector3(-1, 4 / 3, 0), new Vector3(-1, 0, 0)],
            weights: [1, 1, 1, 1],
        };
        setEdgeCurve(sheet.makeArcEdge(east, west, arcFromThreePoints(east.position, new Vector3(0, 1, 0), west.position)!), dome);
        sheet.makeFaceEdge(west, a);
        sheet.makeFaceEdge(a, tip);
        sheet.makeFaceEdge(tip, b);
        sheet.makeFaceEdge(b, east);
        expect(sheet.faces.size).toBe(1);
        const prism = flatFacePrism(sheet, [...sheet.faces.values()][0], -1)!;
        expect(prism).not.toBeNull();
        expect(validateMesh(prism, '+1', { expectClosed: true })).toEqual([]);
        // The dome's area (2·(4/3)·(3/5)·… = 1.6 for this cubic) less the notch's 0.06, one deep.
        expect(computeSignedVolume(prism)).toBeCloseTo(1.6 - 0.06, 6);
    });

    it('a holed top pushed in: the shorter block, the hole wall still on its cylinder', async () => {
        const ctx: MeshHostContext = meshVerbContext(new HalfEdgeMesh());
        const mesh = activeMesh(ctx);
        mesh.fromJSON(holedBlock().toJSON());
        const before = kinds(mesh);
        const volume = computeSignedVolume(mesh);
        const face = top(mesh, 2);
        expect(face.innerLoops.length).toBe(1);

        const r = await pushFaceVerb(ctx, { faceId: face.id, distance: -0.5 });
        expect(r.error).toBeUndefined();
        expect(r.ok).toBe(true);
        expect(validateMesh(mesh, '+1', { expectClosed: true })).toEqual([]);
        // Same faces, same kinds: nothing became a facet.
        expect(kinds(mesh)).toBe(before);
        expect(hasCurvedFace(mesh)).toBe(true);
        expect(Math.abs(computeSignedVolume(mesh) / (0.75 * volume) - 1)).toBeLessThan(1e-6);
        expect(top(mesh, 1.5).innerLoops.length).toBe(1);
    }, 60_000);

    it('a push deeper than the block takes all of it: refused as too far, the block unchanged', async () => {
        // DeepCAD 0021, 0051, 0067, 0079: a plate's face pushed in past its
        // far side. Plan 101 Q8: too far, not a carve that could not be exact.
        const ctx: MeshHostContext = meshVerbContext(new HalfEdgeMesh());
        const mesh = activeMesh(ctx);
        mesh.fromJSON(holedBlock().toJSON());
        const before = kinds(mesh);
        const volume = computeSignedVolume(mesh);

        const r = await pushFaceVerb(ctx, { faceId: top(mesh, 2).id, distance: -2.5 });
        expect(r.ok).toBe(false);
        expect(r.error?.code).toBe('too-far');
        expect(r.error?.message).toBe('Too far: that push would remove the whole solid.');
        expect(kinds(mesh)).toBe(before);
        expect(computeSignedVolume(mesh)).toBe(volume);
    }, 60_000);
});

describe('ExactCarve — never the composer on a part with curved faces (R1)', () => {
    it('an outline of two half circles is cut in half: its prism keeps the arcs (DeepCAD 0078)', () => {
        const mesh = new HalfEdgeMesh();
        const v1 = mesh.addVertex(new Vector3(2, 0, 0));
        const v2 = mesh.addVertex(new Vector3(-2, 0, 0));
        const arc = (startAngle: number): ArcCurve => ({ type: 'arc', center: new Vector3(0, 0, 0), normal: new Vector3(0, 0, 1), radius: 2, startAngle, sweepAngle: Math.PI, refAxis: new Vector3(1, 0, 0) });
        mesh.makeArcEdge(v1, v2, arc(0));
        mesh.makeArcEdge(v1, v2, arc(Math.PI), false, true);
        const [disc] = mesh.faces.values();
        expect(mesh.getFaceEdges(disc, 'outer')).toHaveLength(2);

        const prism = flatFacePrism(mesh, disc, -1)!;
        expect(prism).not.toBeNull();
        expect(validateMesh(prism, '+1', { expectClosed: true })).toEqual([]);
        expect(prism.vertices.size).toBe(8);
        expect([...prism.halfEdges.values()].filter((h) => h.curve.type === 'arc')).toHaveLength(16);
        // Measured on its tessellation: against a disc of three arcs cut alike.
        const thirds = (r: number) => Array.from({ length: 3 }, (_, k): EdgeCurveJSON => ({ type: 'arc', center: [0, 0, 0], normal: [0, 0, 1], radius: r, startAngle: (2 * Math.PI * k) / 3, sweepAngle: (2 * Math.PI) / 3, refAxis: [1, 0, 0] }));
        const round = new HalfEdgeMesh();
        addCurvedPolygonPrismShell(round, [0, 1, 2].map((k) => new Vector3(2 * Math.cos((2 * Math.PI * k) / 3), 2 * Math.sin((2 * Math.PI * k) / 3), 0)), thirds(2), 1);
        expect(Math.abs(Math.abs(computeSignedVolume(prism)) / Math.abs(computeSignedVolume(round)) - 1)).toBeLessThan(1e-6);
    });

    it('an outline of two Bézier curves is cut in half too: its prism keeps them (ABC 00063715)', () => {
        const mesh = new HalfEdgeMesh();
        const v1 = mesh.addVertex(new Vector3(2, 0, 0));
        const v2 = mesh.addVertex(new Vector3(-2, 0, 0));
        const bulge = (y: number): RationalBezierCubic => ({
            type: 'rational-bezier-cubic',
            controls: [new Vector3(2, 0, 0), new Vector3(2, y, 0), new Vector3(-2, y, 0), new Vector3(-2, 0, 0)],
            weights: [1, 0.5, 0.5, 1],
        });
        // Made as a disc of two half circles, then each half given its Bézier curve.
        const arc = (startAngle: number): ArcCurve => ({ type: 'arc', center: new Vector3(0, 0, 0), normal: new Vector3(0, 0, 1), radius: 2, startAngle, sweepAngle: Math.PI, refAxis: new Vector3(1, 0, 0) });
        setEdgeCurve(mesh.makeArcEdge(v1, v2, arc(0)), bulge(2));
        setEdgeCurve(mesh.makeArcEdge(v1, v2, arc(Math.PI), false, true), bulge(-2));
        const [lens] = mesh.faces.values();
        expect(mesh.getFaceEdges(lens, 'outer')).toHaveLength(2);

        const prism = flatFacePrism(mesh, lens, -1)!;
        expect(prism).not.toBeNull();
        expect(validateMesh(prism, '+1', { expectClosed: true })).toEqual([]);
        expect(prism.vertices.size).toBe(8);
        expect([...prism.halfEdges.values()].filter((h) => h.curve.type === 'rational-bezier-cubic')).toHaveLength(16);
        // Its volume is the lens's area, sampled finely off the curve, one deep.
        const w = [1, 0.5, 0.5, 1], b = [1, 3, 3, 1];
        const at = (y: number, t: number): [number, number] => {
            const c = [[2, 0], [2, y], [-2, y], [-2, 0]];
            let x = 0, z = 0, d = 0;
            for (let i = 0; i < 4; i++) { const k = b[i] * w[i] * t ** i * (1 - t) ** (3 - i); x += k * c[i][0]; z += k * c[i][1]; d += k; }
            return [x / d, z / d];
        };
        let twice = 0;
        const n = 4000;
        for (let i = 0; i < n; i++) {
            const [x0, y0] = at(-2, i / n), [x1, y1] = at(-2, (i + 1) / n);
            twice += x0 * y1 - x1 * y0;
        }
        const area = Math.abs(twice); // the lens is symmetric about y = 0: twice the lower half
        expect(Math.abs(Math.abs(computeSignedVolume(prism)) / area - 1)).toBeLessThan(1e-3);
    });

    it('a planar face its outline does not hold flat is carved by its prism, not refused (ABC 0007 00070489)', () => {
        // Imported Bézier outlines leave their plane by more than the flatness band (6e-10 on a
        // 4e-4 face): read as curved, the push came here and was refused as no extrusion.
        const mesh = holedBlock();
        const face = top(mesh, 2);
        face.surface = { kind: 'planar' }; // as the reader leaves it
        const volume = computeSignedVolume(mesh);
        const carver = { carveCutterExactly, fuseSolidExactly };
        const refused: string[] = [];
        const carved = carveCurvedFaceExactly(mesh, face, new Vector3(0, 0, 1), -0.5, true, () => carver, (code, _m, detail) => { refused.push(`${code} ${detail}`); });
        expect(refused).toEqual([]);
        expect(carved).toBe(true);
        expect(validateMesh(mesh, '+1', { expectClosed: true })).toEqual([]);
        expect(hasCurvedFace(mesh)).toBe(true);
        expect(Math.abs(computeSignedVolume(mesh) / (0.75 * volume) - 1)).toBeLessThan(1e-6);
    });

    it('a face with a pin standing in it, pushed in: a moat around the pin, not a cut from under it (DeepCAD 0078)', async () => {
        // The outline's prism alone carved the block from beneath the pin and left it standing on nothing.
        const ctx = verbContext(withBlock(roundPrism(1, 3), 'union'));
        const mesh = activeMesh(ctx);
        const face = top(mesh, 2);
        expect(face.innerLoops.length).toBe(1);
        expect(solidStandingOn(mesh, face)).not.toBeNull();
        const volume = computeSignedVolume(mesh);
        const pin = computeSignedVolume(roundPrism(1, 3)) / 4; // a 0.5 slice of the 2 tall pin

        const r = await pushFaceVerb(ctx, { faceId: face.id, distance: -0.5 });
        expect(r.error).toBeUndefined();
        expect(validateMesh(mesh, '+1', { expectClosed: true })).toEqual([]);
        // The ring around the pin went, the pin and the ground under it stayed.
        expect(Math.abs((volume - computeSignedVolume(mesh)) / (0.5 * 16 - pin) - 1)).toBeLessThan(1e-6);
        expect(curvedCount(mesh)).toBeGreaterThanOrEqual(1);
        expect(mesh.faces.size).toBeLessThan(20);
        expect(top(mesh, 1.5).innerLoops.length).toBe(1);
    }, 60_000);

    it.each([['exactly to the back', -2], ['past the back', -2.5]])('pushed %s: the pin is left, with the ground under it', async (_name, distance) => {
        const ctx = verbContext(withBlock(roundPrism(2, 3), 'union'));
        const mesh = activeMesh(ctx);

        const r = await pushFaceVerb(ctx, { faceId: top(mesh, 2).id, distance });
        expect(r.error).toBeUndefined();
        expect(validateMesh(mesh, '+1', { expectClosed: true })).toEqual([]);
        // A round pin 3 tall, from the block's bottom to the pin's top.
        expect(Math.abs(computeSignedVolume(mesh) / computeSignedVolume(roundPrism(0, 3)) - 1)).toBeLessThan(1e-6);
    }, 60_000);

    it('a block with a stepped round hole pushed exactly to its back is removed, and past it refused with that distance (ABC 0007 00072932)', async () => {
        const block = withBlock(roundPrism(1, 3), 'difference'), narrow = roundPrism(-1, 2, R / 2);
        const cut = exactBoolean(block, narrow, 'difference');
        if (cut.kind !== 'exact') throw new Error(cut.reason);
        const past = verbContext(cut.mesh), to = verbContext(cut.mesh);

        const refused = await pushFaceVerb(past, { faceId: top(activeMesh(past), 2).id, distance: -2.5 });
        expect(refused.error?.code).toBe('too-far');
        expect(refused.error?.stops?.[0]).toBeCloseTo(-2, 9);
        expect((await pushFaceVerb(to, { faceId: top(activeMesh(to), 2).id, distance: -2 })).error).toBeUndefined();
        expect(activeMesh(to).faces.size).toBe(0);
    }, 60_000);

    it('a hole in the face goes into the solid: nothing stands on it', () => {
        const mesh = holedBlock();
        expect(solidStandingOn(mesh, top(mesh, 2))).toBeNull();
    });

    it('a hole floor pushed into the hole from the other side: carved exactly or refused, never faceted (DeepCAD 0058)', async () => {
        // Two blind holes on one axis, from the bottom and the top. The bottom one's floor pushed up past
        // the top one's floor: the cutter's wall lies on the top hole's wall. The composer returned the
        // part as facets.
        const holes = withBlock(roundPrism(-1, 0.5), 'difference');
        const ctx = verbContext(holes);
        const mesh = activeMesh(ctx);
        mesh.fromJSON(withBlockOn(mesh, roundPrism(1.5, 3)).toJSON());
        const curved = curvedCount(mesh);
        expect(curved).toBeGreaterThan(0);
        const floor = top(mesh, 0.5);

        const r = await pushFaceVerb(ctx, { faceId: floor.id, distance: -1.2 });
        expect(validateMesh(mesh, '+1', { expectClosed: true })).toEqual([]);
        if (!r.ok) {
            expect(r.error?.code).toBe('removes-solid');
            return;
        }
        // The two holes are one hole through the block, its walls still on their cylinder (pieces of
        // it; the composer's facets numbered in the dozens).
        expect(curvedCount(mesh)).toBeGreaterThanOrEqual(curved);
        expect(mesh.faces.size).toBeLessThan(30);
        expect(Math.abs(computeSignedVolume(mesh) / computeSignedVolume(holedBlock()) - 1)).toBeLessThan(1e-6);
    }, 60_000);
});

/** `mesh` minus `other` by the exact Boolean. */
function withBlockOn(mesh: HalfEdgeMesh, other: HalfEdgeMesh): HalfEdgeMesh {
    const r = exactBoolean(mesh, other, 'difference');
    if (r.kind !== 'exact') throw new Error(`difference: ${r.stage} ${r.reason}`);
    return r.mesh;
}

/** Faces not in a plane. */
const curvedCount = (mesh: HalfEdgeMesh): number => [...mesh.faces.values()].filter((f) => !flatFaceNormal(mesh, f)).length;

describe('ExactCarve — a flat face\'s prism: its caps flat, its walls as swept', () => {
    it('a disc whose seam sits a hair off its circle keeps a curved wall (ABC 00067752)', () => {
        // The cylinder puts its seam on the circle, so no corner of it is the disc's own:
        // read by which corners are the outline's, its wall was a cap and came out `planar`.
        const mesh = new HalfEdgeMesh();
        const { face: disc } = mesh.makeCircleEdge(new Vector3(0.1, 0.2, 0), 0.3, new Vector3(0, 0, 1), new Vector3(1, 0, 0));
        const [seam] = mesh.getFaceVertices(disc, 'outer');
        seam.position.x += 1e-12;
        expect(disc.surface.kind).toBe('planar');
        for (const distance of [0.05, -0.05]) {
            const prism = flatFacePrism(mesh, disc, distance)!;
            expect(prism).not.toBeNull();
            const kinds = [...prism.faces.values()].map((f) => f.surface.kind).sort();
            expect(kinds.filter((k) => k === 'planar')).toHaveLength(2);
            expect(kinds).toHaveLength(3);
        }
    });
});

describe('ExactCarve — the sweep of a curved wall that is an extrusion', () => {
    it('a half-circle wall at NIST size: the region is measured to the chords its two rails are cut into', () => {
        // NIST CTC 03 AP242-e2's slot end: a half circle of radius 2.4 mm, extruded 1.9 mm, pushed in
        // 0.05 square to its rulings. Measured on the composer's triangles the region missed its
        // area by 1.5e-6 (the rail and its moved copy are not cut alike), past APPROXIMATION_REL,
        // and the push was refused carve-not-exact.
        const a = new Vector3(0.044550827635210705, 0.22443322793709602, 0.155187152695492);
        const b = new Vector3(0.041595484070264, 0.226716492064708, 0.15223180913054501);
        const center = new Vector3(0.0430731558527373, 0.225574860000902, 0.153709480913018);
        const axis = new Vector3(Math.SQRT1_2, 0, -Math.SQRT1_2);
        const radius = 0.0023812500000095;
        const rail: EdgeCurveJSON = {
            type: 'arc', center: center.toArray(), normal: axis.toArray(), radius, startAngle: Math.PI, sweepAngle: -Math.PI,
            refAxis: [-0.6205445805637487, 0.47942553860416875, -0.6205445805637689],
        };
        const back = center.clone().add(axis.clone().cross(b.clone().sub(a)).normalize().multiplyScalar(radius));
        const host = new HalfEdgeMesh();
        addCurvedPolygonPrismShell(host, [a.clone(), b.clone(), back], [rail, { type: 'line' }, { type: 'line' }], 0.0019075);
        const wall = [...host.faces.values()].find((f) => f.surface.kind === 'ruled' && host.getFaceEdges(f, 'outer').some((h) => h.curve.type === 'arc'));
        expect(wall).toBeDefined();
        const push = new Vector3(-0.3390050494210772, -0.8775825618903534, -0.3390050494210619);
        const prism = extrudedWallPrism(host, wall!, push, -0.05);
        expect(prism).not.toBeNull();
        // The region between the rail and its moved copy is the chord across the push, whatever the rail.
        const chord = b.clone().sub(a);
        const exact = Math.abs(chord.cross(push.clone().multiplyScalar(-0.05)).dot(axis)) * 0.0019075;
        expect(Math.abs(Math.abs(computeSignedVolume(prism!)) - exact) / exact).toBeLessThan(1e-5);
    });
});

/**
 * A round boss past a half turn: a 3/4 disc of radius `PR` about the
 * origin (its round wall from 0° to 270°, two flat walls to the center),
 * z from 0 to `PH`.
 */
const PR = 1;
const PH = 0.5;
function threeQuarterBoss(): HalfEdgeMesh {
    const m = new HalfEdgeMesh();
    // One chord across the 270° arc turns the corners' polygon against the region: the builder
    // extrudes it down from z 0 to -PH and winds it inside out, so it is turned back.
    addCurvedPolygonPrismShell(m, [new Vector3(PR, 0, 0), new Vector3(0, -PR, 0), new Vector3(0, 0, 0)], [
        { type: 'arc', center: [0, 0, 0], normal: [0, 0, 1], radius: PR, startAngle: 0, sweepAngle: 1.5 * Math.PI, refAxis: [1, 0, 0] },
        { type: 'line' }, { type: 'line' },
    ], PH, { reverseWinding: true });
    return m;
}

const roundWall = (mesh: HalfEdgeMesh): Face => {
    const f = [...mesh.faces.values()].find((g) => (g.surface.kind === 'ruled' || g.surface.kind === 'trimmed-rail') && mesh.getFaceEdges(g, 'outer').some((h) => h.curve.type === 'arc'));
    if (!f) throw new Error('no round wall');
    return f;
};

describe('ExactCarve — a cylinder wall past a half turn pushed in (a slot\'s or a keyhole\'s round end)', () => {
    // ABC 00065397, 00068336, 0007-00070238: the wall's shift folds over itself, so it had no
    // cutter and the push was refused carve-not-exact. Its offset is exact: the circle moves in.
    const d = 0.25;
    const shell = (r: number, h = PH) => 0.75 * Math.PI * Math.abs(PR * PR - r * r) * h;

    it('a boss: the cutter is the ring between the wall and the circle `d` smaller', () => {
        const host = threeQuarterBoss();
        expect(validateMesh(host, '+1', { expectClosed: true })).toEqual([]);
        expect(host.boundingBox()!.min.z).toBeCloseTo(-PH, 12);
        const arc = host.getFaceEdges(roundWall(host), 'outer').find((h) => h.curve.type === 'arc')!.curve;
        expect(arc.type === 'arc' && Math.abs(arc.sweepAngle)).toBeCloseTo(1.5 * Math.PI, 9);
        expect(Math.abs(computeSignedVolume(host) / (0.75 * Math.PI * PR * PR * PH) - 1)).toBeLessThan(1e-3);
        const wall = roundWall(host);
        // The shift's cutter folds: none.
        const nn = new Vector3(-Math.SQRT1_2, Math.SQRT1_2, 0); // the 270° arc's bisector, outward
        expect(extrudedWallPrism(host, wall, nn, -d)).toBeNull();
        const prism = concentricWallPrism(host, wall, nn, -d);
        expect(prism).not.toBeNull();
        expect(validateMesh(prism!, '+1', { expectClosed: true })).toEqual([]);
        expect(Math.abs(computeSignedVolume(prism!) / shell(PR - d) - 1)).toBeLessThan(1e-6);
        const box = prism!.boundingBox()!;
        expect(box.min.z).toBeCloseTo(-PH, 12);
        expect(box.max.z).toBeCloseTo(0, 12);
        // Pushed out (a grow, not a carve), or past its axis: no cutter.
        expect(concentricWallPrism(host, wall, nn, d)).toBeNull();
        expect(concentricWallPrism(host, wall, nn, -1.5 * PR)).toBeNull();
    });

    it('a boss pushed in is carved exactly: the smaller boss, its wall still a cylinder', () => {
        const mesh = threeQuarterBoss();
        const volume = computeSignedVolume(mesh);
        const carver = { carveCutterExactly, fuseSolidExactly };
        const refused: string[] = [];
        const carved = carveCurvedFaceExactly(mesh, roundWall(mesh), new Vector3(-Math.SQRT1_2, Math.SQRT1_2, 0), -d, true, () => carver, (code, _m, detail) => { refused.push(`${code} ${detail}`); });
        expect(refused).toEqual([]);
        expect(carved).toBe(true);
        expect(validateMesh(mesh, '+1', { expectClosed: true })).toEqual([]);
        expect(hasCurvedFace(mesh)).toBe(true);
        expect(Math.abs(computeSignedVolume(mesh) / (volume - shell(PR - d)) - 1)).toBeLessThan(1e-6);
    });

    it('a hole: the cutter is the ring out to the circle `d` larger, and the hole grows', () => {
        const boss = threeQuarterBoss();
        const block = new HalfEdgeMesh();
        addCuboidShell(block, { min: new Vector3(-2, -2, -2), max: new Vector3(2, 2, -PH / 2) });
        const cut = exactBoolean(block, boss, 'difference');
        // The boss pokes into the block's top: a pocket PH / 2 deep.
        if (cut.kind !== 'exact') throw new Error(`pocket: ${cut.stage} ${cut.reason}`);
        const mesh = cut.mesh;
        const wall = roundWall(mesh);
        const nn = new Vector3(Math.SQRT1_2, -Math.SQRT1_2, 0); // the hole's wall faces its axis
        const prism = concentricWallPrism(mesh, wall, nn, -d);
        expect(prism).not.toBeNull();
        expect(Math.abs(computeSignedVolume(prism!) / shell(PR + d, PH / 2) - 1)).toBeLessThan(1e-6);
        const volume = computeSignedVolume(mesh);
        const carver = { carveCutterExactly, fuseSolidExactly };
        const refused: string[] = [];
        expect(carveCurvedFaceExactly(mesh, wall, nn, -d, true, () => carver, (code, _m, detail) => { refused.push(`${code} ${detail}`); })).toBe(true);
        expect(refused).toEqual([]);
        expect(validateMesh(mesh, '+1', { expectClosed: true })).toEqual([]);
        expect(Math.abs(computeSignedVolume(mesh) / (volume - shell(PR + d, PH / 2)) - 1)).toBeLessThan(1e-6);
    });
});

describe('ExactCarve — a cylinder wall pushed past the reach of its slide', () => {
    // ABC 00060051, 00060837, 00065312, 00065313 and ~70 more pushes: the slide stops where a wall
    // beside it would run into another part, or an edge beside it would vanish. A flat face is
    // carved or grown past that; the wall is too, by the ring between its radius and the pushed one.
    const d = 0.25;
    const carver = { carveCutterExactly, fuseSolidExactly };

    it('pushed in: the ring is cut out, the wall the smaller cylinder', () => {
        const mesh = threeQuarterBoss();
        const volume = computeSignedVolume(mesh);
        const refused: string[] = [];
        expect(pushCylinderWallPastReach(mesh, roundWall(mesh), -d, () => carver, (code, _m, detail) => { refused.push(`${code} ${detail}`); })).toBe(true);
        expect(refused).toEqual([]);
        expect(validateMesh(mesh, '+1', { expectClosed: true })).toEqual([]);
        expect(hasCurvedFace(mesh)).toBe(true);
        expect(Math.abs(computeSignedVolume(mesh) / (volume - 0.75 * Math.PI * (PR * PR - (PR - d) ** 2) * PH) - 1)).toBeLessThan(1e-6);
    });

    it('pushed out: the ring is fused on, the wall the larger cylinder', () => {
        const mesh = threeQuarterBoss();
        const refused: string[] = [];
        expect(pushCylinderWallPastReach(mesh, roundWall(mesh), d, () => carver, (code, _m, detail) => { refused.push(`${code} ${detail}`); })).toBe(true);
        expect(refused).toEqual([]);
        expect(validateMesh(mesh, '+1', { expectClosed: true })).toEqual([]);
        expect(hasCurvedFace(mesh)).toBe(true);
        expect(Math.abs(computeSignedVolume(mesh) / (0.75 * Math.PI * (PR + d) ** 2 * PH) - 1)).toBeLessThan(1e-6);
    });

    it('a flat face, or a boss pushed in past its axis: not its to push', () => {
        const mesh = threeQuarterBoss();
        const flat = [...mesh.faces.values()].find((f) => f.surface.kind === 'planar')!;
        const never = () => { throw new Error('no refusal expected'); };
        expect(pushCylinderWallPastReach(mesh, flat, -d, () => carver, never)).toBe('unused');
        expect(pushCylinderWallPastReach(mesh, roundWall(mesh), -1.5 * PR, () => carver, never)).toBe('unused');
    });
});
