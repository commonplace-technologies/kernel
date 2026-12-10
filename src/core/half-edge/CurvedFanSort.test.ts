/**
 * The fan sort places a straight segment drawn from a vertex between two
 * faces, at least one of them curved, by each face's own tangent plane
 * there (`CurvedFanSort.ts`).
 *
 * Every case runs in three frames: axis-aligned; rotated and off-origin;
 * building scale, tilted and off-origin.
 */
import { beforeAll, describe, expect, it } from 'vitest';
import { Quaternion, Vector3 } from '../math/linear';
import { HalfEdgeMesh, type Face, type HalfEdge } from './HalfEdgeMesh';
import { validateMesh } from './MeshValidator';
import { tessellateHalfEdge } from './EdgeTessellation';
import { loadDevelopedArcEvaluator } from './DevelopedArcCore';
import { curvedFanOrder, isCurvedFaceForFanSort } from './CurvedFanSort';
import { monogonHost, localBox, refit } from '../bsp/TrimmedRailRefit.testutil';
import { meshDifference } from '../bsp/MeshBoolean';
import { emptyRefitReport } from '../bsp/TrimmedRailRefit';
import { addCuboidShell } from './CuboidBuilder';
import { isDetachedWire } from './VertexRing';
import { faceOfWire } from './FaceRegion.testutil';
import { kernelLine } from './KernelLine.testutil';
import { withLinesOnSurface } from './LinesOnSurface';

beforeAll(async () => { await loadDevelopedArcEvaluator(); });

interface Frame {
    name: string;
    /** Model units per fixture unit. */
    s: number;
    rot: Quaternion;
    at: Vector3;
}

const FRAMES: Frame[] = [
    { name: 'axis-aligned', s: 1, rot: new Quaternion(), at: new Vector3() },
    {
        name: 'rotated, off-origin', s: 1,
        rot: new Quaternion().setFromAxisAngle(new Vector3(1, 2, 3).normalize(), 0.7),
        at: new Vector3(40, -25, 12),
    },
    {
        name: 'building scale, tilted, off-origin', s: 8,
        rot: new Quaternion().setFromAxisAngle(new Vector3(-2, 1, 0.5).normalize(), 0.45),
        at: new Vector3(1400, -800, 300),
    },
];

const point = (f: Frame, x: number, y: number, z: number) =>
    new Vector3(x, y, z).multiplyScalar(f.s).applyQuaternion(f.rot).add(f.at);
const direction = (f: Frame, x: number, y: number, z: number) =>
    new Vector3(x, y, z).applyQuaternion(f.rot).normalize();
const toLocal = (f: Frame, p: Vector3) =>
    p.clone().sub(f.at).applyQuaternion(f.rot.clone().invert()).divideScalar(f.s);

/** The fan sort's own result for the fan at `v`: the order its relink left. */
function fanOrder(mesh: HalfEdgeMesh, v: HalfEdge['vertex']): HalfEdge[] {
    const out: HalfEdge[] = [];
    let h = v.halfEdge!;
    do { out.push(h); h = h.twin!.next!; } while (h !== v.halfEdge && out.length <= mesh.halfEdges.size);
    return out;
}

// ─── Two crossed cylinders: a line from a point of the shared curve ───

/**
 * A cylinder (R 5, H 8) less a crossing one (R 1.5 along local x through
 * (·, 0.4, 4.2)), kept curved by the re-fit (ADR-106 Phase 3): the big
 * wall with two holes, and the tunnel between them, meet along
 * `surface-intersection` curves. One curve is split a quarter of the way
 * along.
 */
function crossed(f: Frame) {
    const big = monogonHost('big', { radius: 5 * f.s, height: 8 * f.s, center: point(f, 0, 0, 0), axis: direction(f, 0, 0, 1) });
    const small = monogonHost('small', {
        radius: 1.5 * f.s, height: 16 * f.s, center: point(f, -8, 0.4, 4.2), axis: direction(f, 1, 0, 0),
    });
    const r = meshDifference(big.mesh, small.mesh, { refitCurvedFaces: true, refitReport: emptyRefitReport() });
    if (!r.ok) throw new Error('Boolean failed');
    const mesh = r.mesh;
    const h = [...mesh.halfEdges.values()].find((x) => x.curve.type === 'surface-intersection')!;
    const wall = [h.face!, h.twin!.face!].find((x) => x.innerLoops.length === 2)!;
    const tunnel = [h.face!, h.twin!.face!].find((x) => x !== wall)!;
    const pts = tessellateHalfEdge(h, 1e-3 * f.s, mesh);
    const p = pts[Math.floor(pts.length * 0.25)];
    const m = mesh.splitEdge(h, p);
    expect(validateMesh(mesh, '+1', { expectClosed: true })).toEqual([]);
    return { mesh, wall, tunnel, m, local: toLocal(f, m.position) };
}

describe('CurvedFanSort — a line from a point of the curve two curved walls share', () => {
    for (const f of FRAMES) {
        it(`${f.name}: along the big wall's ruling, away from the hole, it lands in the big wall`, () => {
            const { mesh, wall, m, local } = crossed(f);
            const end = mesh.addVertex(point(f, local.x, local.y, local.z < 4.2 ? 0.8 : 7.2));
            kernelLine(mesh, m, end);
            const wire = [...mesh.halfEdges.values()].find((x) => x.vertex === end)!;
            // ADR-109 phase 4: a wire in a face is detached; the ring says
            // which face it lies in.
            expect(isDetachedWire(wire)).toBe(true);
            expect(faceOfWire(mesh, wire)).toBe(wall);
            expect(validateMesh(mesh, '+1', { expectClosed: true })).toEqual([]);
        }, 120_000);

        it(`${f.name}: along the tunnel's ruling, into the solid, it lands in the tunnel`, () => {
            const { mesh, tunnel, m, local } = crossed(f);
            // Halfway to the big cylinder's axis, on the tunnel's surface.
            const end = mesh.addVertex(point(f, local.x / 2, local.y, local.z));
            kernelLine(mesh, m, end);
            const wire = [...mesh.halfEdges.values()].find((x) => x.vertex === end)!;
            expect(isDetachedWire(wire)).toBe(true);
            expect(faceOfWire(mesh, wire)).toBe(tunnel);
            expect(validateMesh(mesh, '+1', { expectClosed: true })).toEqual([]);
        }, 120_000);
    }
});

// ─── A chord from a notch jamb on a curved wall ───

/** Cylinder R 5, H 8, a box notch through its top rim: jambs at local x = ±1.5. */
function notchedWall(f: Frame) {
    const R = 5, H = 8;
    const host = monogonHost('cylinder', { radius: R * f.s, height: H * f.s, center: point(f, 0, 0, 0), axis: direction(f, 0, 0, 1) });
    // `localBox` reads in the host's own frame, whose x runs through the
    // seam; the notch is placed in it.
    const { mesh, report } = refit(host, localBox(host,
        new Vector3(-0.3 * R, 0.6 * R, 0.6 * H).multiplyScalar(f.s),
        new Vector3(0.3 * R, 1.4 * R, 1.3 * H).multiplyScalar(f.s)));
    const wall = mesh.faces.get(report.refitted[0].faceId)!;
    const inv = host.frame.clone().invert();
    const loc = (p: Vector3) => p.clone().applyMatrix4(inv).divideScalar(f.s);
    const on = (theta: number, z: number) =>
        new Vector3(R * Math.cos(theta), R * Math.sin(theta), z).multiplyScalar(f.s).applyMatrix4(host.frame);
    const jamb = mesh.getFaceHalfEdges(wall, 'outer').find((h) =>
        h.curve.type === 'line'
        && Math.abs(loc(h.vertex.position).x - 0.3 * R) < 1e-9 && Math.abs(loc(h.twin!.vertex.position).x - 0.3 * R) < 1e-9)!;
    expect(jamb).toBeTruthy();
    return { mesh, wall, flat: jamb.twin!.face!, jamb, on, loc };
}

describe('CurvedFanSort — a chord drawn from a notch jamb on a curved wall', () => {
    for (const f of FRAMES) {
        it(`${f.name}: the chord goes in the wall, not the flat jamb face, and the closing chord cuts a face out of the wall`, () => {
            const { mesh, wall, flat, jamb, on, loc } = notchedWall(f);
            const t1 = Math.acos(0.3), t2 = 0.8;
            const a = mesh.splitEdge(jamb, on(t1, 5.2));
            const upper = mesh.getFaceHalfEdges(wall, 'outer').find((h) =>
                h.curve.type === 'line' && h.twin!.face === flat
                && Math.min(loc(h.vertex.position).z, loc(h.twin!.vertex.position).z) < 6.5
                && Math.max(loc(h.vertex.position).z, loc(h.twin!.vertex.position).z) > 6.5)!;
            const d = mesh.splitEdge(upper, on(t1, 6.5));
            const b = mesh.addVertex(on(t2, 5.2));
            const c = mesh.addVertex(on(t2, 6.5));
            // Drawn on the wall, as the Line tool draws on a host.
            const first = withLinesOnSurface(() => kernelLine(mesh, a, b));
            // The first chord is a slit of the wall: a detached wire lying in it.
            for (const h of first) {
                expect(isDetachedWire(h)).toBe(true);
                expect(faceOfWire(mesh, h)).toBe(wall);
            }
            const chain = [...first, ...withLinesOnSurface(() => [...kernelLine(mesh, b, c), ...kernelLine(mesh, c, d)])];
            expect(chain.length).toBe(3);
            for (const h of chain) {
                expect(h.face === wall || h.twin!.face === wall).toBe(true);
                expect(h.face).not.toBe(flat);
                expect(h.twin!.face).not.toBe(flat);
            }
            // The flat face only gained the two split vertices.
            expect(mesh.getFaceVertices(flat)).toContain(a);
            expect(mesh.getFaceVertices(flat)).toContain(d);
            expect(flat.surface.kind).toBe('planar');
        }, 120_000);
    }
});

// ─── A twisted quad (hypar), its loop broken by the pre-splice ───

describe('CurvedFanSort — a wire from a corner of a twisted sheet', () => {
    for (const f of FRAMES) {
        it(`${f.name}: a wire off the sheet stays off it, and the flap it closes is its own face`, () => {
            const mesh = new HalfEdgeMesh();
            const vs = [point(f, 0, 0, 0), point(f, 4, 0, 0), point(f, 4, 4, 1.5), point(f, 0, 4, 0)].map((p) => mesh.addVertex(p));
            for (let i = 0; i < 4; i++) mesh.makeFaceEdge(vs[i], vs[(i + 1) % 4]);
            const sheet = [...mesh.faces.values()].at(-1)!;
            expect(isCurvedFaceForFanSort(sheet)).toBe(true);
            const c = mesh.addVertex(point(f, 2, -2, 0));
            // From b: the wire leaves the sheet's corner away from it. Its
            // corner-Newell reference, walked along a loop the pre-splice
            // broke, used to orient the sheet's normal backwards and the
            // wire went into the sheet's wedge.
            const [w] = kernelLine(mesh, vs[1], c);
            expect(w.face).toBeNull();
            expect(w.twin!.face).toBeNull();
            mesh.makeFaceEdge(c, vs[0]);
            expect(mesh.faces.size).toBe(2);
            expect(mesh.getFaceHalfEdges(sheet).length).toBe(4);
            expect(validateMesh(mesh)).toEqual([]);
        });
    }
});

// ─── Scope: fans it does not take ───

/** A face's front normal from its corners (Newell), for a flat face. */
function newell(mesh: HalfEdgeMesh, face: Face): Vector3 {
    const vs = mesh.getFaceVertices(face).map((v) => v.position);
    const n = new Vector3();
    for (let i = 0; i < vs.length; i++) {
        const a = vs[i], b = vs[(i + 1) % vs.length];
        n.x += (a.y - b.y) * (a.z + b.z);
        n.y += (a.z - b.z) * (a.x + b.x);
        n.z += (a.x - b.x) * (a.y + b.y);
    }
    return n.normalize();
}

/** A stand-in wire leaving `v` along `t` (only its labels and direction are read). */
const wireAlong = () => ({ face: null, twin: { face: null } }) as unknown as HalfEdge;

describe('CurvedFanSort — scope', () => {
    for (const f of FRAMES) {
        it(`${f.name}: a fan with no curved face is not taken (the existing sorts run, unchanged)`, () => {
            const box = new HalfEdgeMesh();
            addCuboidShell(box, { min: new Vector3(0, 0, 0), max: new Vector3(4, 3, 2) });
            for (const v of box.vertices.values()) v.position.copy(point(f, v.position.x, v.position.y, v.position.z));
            expect([...box.faces.values()].some((x) => isCurvedFaceForFanSort(x))).toBe(false);
            const v = [...box.vertices.values()][0];
            const fan = fanOrder(box, v);
            const wire = wireAlong();
            const order = curvedFanOrder({
                mesh: box, v,
                dir: (h) => (h === wire ? direction(f, 1, 1, 1) : h.vertex.position.clone().sub(v.position).normalize()),
                planeNormal: (x) => newell(box, x),
                cornerArea: () => null,
            }, fan, [wire]);
            expect(order).toBeNull();
        });

        it(`${f.name}: a wire standing off every surface at a curved fan is declined (radially out of the wall)`, () => {
            const { mesh, wall, flat, jamb, on } = notchedWall(f);
            const p = on(Math.acos(0.3), 5.2);
            const a = mesh.splitEdge(jamb, p);
            const axisFoot = on(Math.acos(0.3) + Math.PI, 5.2).add(p).multiplyScalar(0.5);
            const radial = p.clone().sub(axisFoot).normalize();
            const fan = fanOrder(mesh, a);
            expect(new Set(fan.flatMap((h) => [h.face, h.twin!.face]))).toEqual(new Set([wall, flat]));
            const ctx = {
                mesh, v: a,
                dir: (h: HalfEdge) => h.vertex.position.clone().sub(a.position).normalize(),
                planeNormal: (x: Face) => (x === flat ? newell(mesh, flat) : null),
                // The wall is a `trimmed-rail` face: its front is S_u × S_v.
                cornerArea: () => null,
            };
            const out = wireAlong();
            expect(curvedFanOrder({ ...ctx, dir: (h) => (h === out ? radial : ctx.dir(h)) }, fan, [out])).toBeNull();
            // Control: along the wall's section (the tangent there, away from
            // the notch) the same fan places the wire, in the wall's sector.
            const along = wireAlong();
            const tangent = on(Math.acos(0.3) - 1e-3, 5.2).sub(p).normalize();
            const order = curvedFanOrder({ ...ctx, dir: (h) => (h === along ? tangent : ctx.dir(h)) }, fan, [along]);
            expect(order).not.toBeNull();
            const at = order!.indexOf(along);
            expect(order![(at - 1 + order!.length) % order!.length].face).toBe(wall);
        }, 120_000);
    }
});
