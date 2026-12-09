/**
 * Fixtures for the curved-edge-is-not-its-chord tests: an arch of each
 * Bezier kind as a free wire, in the XY plane and in a rotated,
 * off-origin frame, and a window drawn on a cylinder wall (its sill and
 * head are `uv-line` surface trims).
 */
import { Matrix4, Vector3 } from '../math/linear';
import { HalfEdgeMesh, type HalfEdge, type Vertex } from './HalfEdgeMesh';
import { isSurfaceTrim } from './EdgeCurve';
import {
    type BezierKindCurve,
    type ParametricCurve,
} from './CurvedEdgeGeometry';
import { nearestOnCurve, parametricCurveOf } from './CurvedEdgeOps';
import { cylinderWall, surfaceAt, TILT_AXIS, TILT_CENTER, type Wall } from '../bsp/TessellationGateway.hostPatch.testutil';
import { sketchDrawSegment } from '../arrangement/ArrangementFaceSync';
import { tagWindowPanesAsHostPatch } from './WindowPaneHostPatch';
import { retagEdgeAsSurfaceTrim } from './MeshSurfaceTrimEdges';

/** @internal */
export const FRAMES: Array<[string, Matrix4]> = [
    ['XY plane', new Matrix4()],
    ['rotated, off-origin', new Matrix4()
        .makeRotationAxis(new Vector3(0.31, -0.52, 0.79).normalize(), 0.83)
        .setPosition(13.7, -4.2, 6.9)],
];

/** @internal */
export type BezierKind = BezierKindCurve['type'];
/** @internal */
export const BEZIER_KINDS: BezierKind[] = ['bezier-cubic', 'rational-bezier-cubic', 'bezier-general', 'rational-bezier-general'];
/**
 * The kinds every fork used to send down the straight branch along with the trim.
 * @internal
 */
export const NEWLY_COVERED: BezierKind[] = ['rational-bezier-cubic', 'bezier-general', 'rational-bezier-general'];

/**
 * An arch from (0,0,0) to (4,0,0), apex well above its chord, in frame `M`.
 * @internal
 */
export function archCurve(kind: BezierKind, M: Matrix4): BezierKindCurve {
    const P = (x: number, y: number) => new Vector3(x, y, 0).applyMatrix4(M);
    switch (kind) {
        case 'bezier-cubic':
            return { type: kind, controls: [P(0, 0), P(1, 2), P(3, 2), P(4, 0)] };
        case 'rational-bezier-cubic':
            return { type: kind, controls: [P(0, 0), P(1, 2), P(3, 2), P(4, 0)], weights: [1, 2, 2, 1] };
        case 'bezier-general':
            return { type: kind, controls: [P(0, 0), P(1, 2), P(2, 3), P(3, 2), P(4, 0)] };
        case 'rational-bezier-general':
            return { type: kind, controls: [P(0, 0), P(1, 2), P(2, 3), P(3, 2), P(4, 0)], weights: [1, 2, 1, 2, 1] };
    }
}

/** @internal */
export function addBezierEdge(mesh: HalfEdgeMesh, a: Vertex, b: Vertex, curve: BezierKindCurve): HalfEdge {
    switch (curve.type) {
        case 'bezier-cubic': return mesh.makeBezierEdge(a, b, curve);
        case 'rational-bezier-cubic': return mesh.makeRationalBezierEdge(a, b, curve);
        case 'bezier-general': return mesh.makeBezierGeneralEdge(a, b, curve);
        case 'rational-bezier-general': return mesh.makeRationalBezierGeneralEdge(a, b, curve);
    }
}

/** @internal */
export interface Arch {
    mesh: HalfEdgeMesh;
    he: HalfEdge;
    a: Vertex;
    b: Vertex;
    /** The curve as authored: a copy the mesh never touches. */
    at: ParametricCurve;
    /** A point of the fixture's own plane coordinates, in the frame. */
    P: (x: number, y: number, z?: number) => Vector3;
    /** Frame coordinates of a world point. */
    local: (p: Vector3) => Vector3;
}

/**
 * A free wire carrying the arch.
 * @internal
 */
export function arch(kind: BezierKind, M: Matrix4): Arch {
    const mesh = new HalfEdgeMesh();
    const curve = archCurve(kind, M);
    const a = mesh.addVertex(curve.controls[0].clone());
    const b = mesh.addVertex(curve.controls[curve.controls.length - 1].clone());
    const he = addBezierEdge(mesh, a, b, curve);
    const inv = M.clone().invert();
    return {
        mesh, he, a, b,
        at: parametricCurveOf(archCurve(kind, M)) as ParametricCurve,
        P: (x, y, z = 0) => new Vector3(x, y, z).applyMatrix4(M),
        local: (p) => p.clone().applyMatrix4(inv),
    };
}

/** @internal */
export const offCurve = (at: ParametricCurve, p: Vector3) => nearestOnCurve(at, p).distance;

/**
 * Every undirected edge of the mesh, one half each.
 * @internal
 */
export function edges(mesh: HalfEdgeMesh): HalfEdge[] {
    const seen = new Set<HalfEdge>();
    const out: HalfEdge[] = [];
    for (const h of mesh.halfEdges.values()) {
        if (seen.has(h)) continue;
        seen.add(h);
        if (h.twin) seen.add(h.twin);
        out.push(h);
    }
    return out;
}

/** @internal */
export interface Window { wall: Wall; sill: HalfEdge; corners: Vertex[] }

/**
 * A window drawn on a cylinder wall as the Line tool draws it: its sill and head are `uv-line` trims.
 * @internal
 */
export function windowOnWall(center = new Vector3(), axis = new Vector3(0, 0, 1)): Window {
    const wall = cylinderWall('m', 5, 8, center, axis);
    const { mesh, host } = wall;
    const w = { u0: 0.125, u1: 0.375, v0: 0.2, v1: 0.55 };
    const corners = [
        surfaceAt(host, w.u0, w.v0), surfaceAt(host, w.u1, w.v0),
        surfaceAt(host, w.u1, w.v1), surfaceAt(host, w.u0, w.v1),
    ].map((p) => mesh.addVertex(p));
    const before = new Set(mesh.faces.keys());
    let sill: HalfEdge | null = null;
    for (let i = 0; i < 4; i++) {
        const segs = sketchDrawSegment(mesh, corners[i], corners[(i + 1) % 4]);
        const live = mesh.faces.get(host.id)!;
        for (const s of segs) retagEdgeAsSurfaceTrim(mesh, s, live);
        if (i === 0) sill = segs[0];
    }
    // As the Line tool does (LineDraw): the pane on the wall is a host-patch.
    tagWindowPanesAsHostPatch(mesh, mesh.faces.get(host.id)!, [...mesh.faces.values()].filter((f) => !before.has(f.id)));
    if (!sill || !isSurfaceTrim(sill.curve)) throw new Error('fixture: the sill is not a trim');
    return { wall, sill, corners };
}

/** @internal */
export const WALL_FRAMES: Array<[string, () => Window]> = [
    ['axis-aligned wall', () => windowOnWall()],
    ['tilted, off-origin wall', () => windowOnWall(TILT_CENTER, TILT_AXIS)],
];
