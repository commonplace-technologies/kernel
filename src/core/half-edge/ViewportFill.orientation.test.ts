/**
 * The viewport draws every face of a closed solid with its front outside.
 *
 * The face fill used to wind triangles by how it computed them, not by
 * the face: earcut winds every triangle one way in its 2D frame, so a flat
 * face that was not a quad came out facing +x, −y or +z by its dominant
 * axis alone (a gable end facing +y, a floor facing down, drew their
 * backs); a circle's cap took its circle's axis for its normal, so the
 * bottom of a cylinder faced into it; and a surface fill faced whichever
 * way its tessellator walked the surface's parameters (a tangent-
 * developable face, and the faces its box closed with, drew inside out);
 * and the ruled strip of a concave quad folded where its rulings cross,
 * a band of alternating back faces along an edge (the "sawtooth").
 * The person saw back-face gray on faces the model had the right way
 * round, "for no clear reason".
 *
 * Read off the drawn triangles alone (`RenderedOrientation.testutil.ts`):
 * every one must face out of its solid, and its normals must agree.
 */
import { beforeAll, describe, expect, it } from 'vitest';
import { Matrix4, Vector3 } from '../math/linear';
import { HalfEdgeMesh, type HalfEdge } from './HalfEdgeMesh';
import { addCuboidShell, closeBottomFromNullFaceLoop } from './CuboidBuilder';
import { buildMonogonSolid, attachDecal } from './DevelopedArcTrim.testutil';
import { carryGeometryWithVertices } from './CarryTransform';
import { buildWindowedBox } from './InscribedThroughCut.testutil';
import { FRAMES as PRISM_FRAMES } from './ConcavePrismFixtures.testutil';
import { loadTessellationDigest } from './KernelTessellation';
import { loadDevelopedArcEvaluator } from './DevelopedArcCore';
import { loadHostPatchImpl } from './HostPatchCore';
import { misdrawnFaces, renderedFaceSides } from './RenderedOrientation.testutil';
import { bicubicDomeBox, nurbsDomeBox, tangentDevelopableBox, FRAMES } from '../bsp/GridSolids.testutil';
import { cylinderWall, digonBand, frustumWall, surfaceAt } from '../bsp/TessellationGateway.hostPatch.testutil';
import { sketchDrawSegment } from '../arrangement/ArrangementFaceSync';
import { retagEdgeAsSurfaceTrim } from './MeshSurfaceTrimEdges';

beforeAll(async () => {
    await loadTessellationDigest();
    await loadDevelopedArcEvaluator();
    await loadHostPatchImpl();
});

/** A closed prism: the outline drawn, raised `height` along its face's normal, its bottom closed. */
function prism(outline: Vector3[], height: number): HalfEdgeMesh {
    const mesh = new HalfEdgeMesh();
    const first = mesh.addVertex(outline[0]);
    let prev = first;
    for (let i = 1; i < outline.length; i++) prev = mesh.makeEdgeVertex(prev, outline[i]).vertex;
    mesh.makeFaceEdge(prev, first);
    const base = [...mesh.faces.values()][0];
    const bottom = base.outerLoop!.twin!;
    mesh.extrudeFace(base, height);
    closeBottomFromNullFaceLoop(mesh, bottom);
    return mesh;
}

const GABLE = [[0, 0], [4, 0], [4, 3], [2, 5], [0, 3]];
const ELL = [[0, 0], [4, 0], [4, 1], [1, 1], [1, 3], [0, 3]];
/** A concave quad (an arrowhead): its ruled strip's rulings cross. */
const ARROW = [[0, 0], [4, 0], [1, 1], [0, 4]];

/** `outline` laid in the plane through the origin square to `axis` (`x`, `y`, `z`), drawn either way round. */
function laid(outline: number[][], axis: 'x' | 'y' | 'z', reversed: boolean): Vector3[] {
    const pts = outline.map(([u, v]) => (axis === 'x' ? new Vector3(0, u, v) : axis === 'y' ? new Vector3(u, 0, v) : new Vector3(u, v, 0)));
    return reversed ? pts.reverse() : pts;
}

/** A cylinder whose top circle is turned by `theta` about its axis: a hyperboloid of one sheet. */
function hyperboloid(theta: number): HalfEdgeMesh {
    const { mesh } = buildMonogonSolid({ radius: 2, height: 3 });
    const top = [...mesh.vertices.values()].find((v) => v.position.z > 1.5)!;
    const turn = new Matrix4().makeRotationZ(theta);
    top.position.applyMatrix4(turn);
    carryGeometryWithVertices(mesh, new Set([top.id]), turn);
    mesh.fromJSON(mesh.toJSON());
    return mesh;
}

function hostPatchPane(): HalfEdgeMesh {
    const { mesh, host } = cylinderWall('m', 5, 8);
    const corners = [[0.125, 0.2], [0.375, 0.2], [0.375, 0.55], [0.125, 0.55]].map(([u, v]) => mesh.addVertex(surfaceAt(host, u, v)));
    const drawn: HalfEdge[] = [];
    for (let i = 0; i < 4; i++) {
        const segs = sketchDrawSegment(mesh, corners[i], corners[(i + 1) % 4]);
        for (const seg of segs) retagEdgeAsSurfaceTrim(mesh, seg, mesh.faces.get(host.id)!);
        drawn.push(...segs);
    }
    const pane = [...mesh.faces.values()].find((f) => f.id !== host.id
        && mesh.getFaceHalfEdges(f).some((h) => drawn.includes(h) || drawn.includes(h.twin!)))!;
    pane.surface = { kind: 'host-patch', hostFaceId: host.id, offset: 0 };
    return mesh;
}

const SOLIDS: Array<[string, () => HalfEdgeMesh]> = [
    ['a box', () => {
        const m = new HalfEdgeMesh();
        addCuboidShell(m, { min: new Vector3(0, 0, 0), max: new Vector3(2, 3, 1) });
        return m;
    }],
    ...(['x', 'y', 'z'] as const).flatMap((axis) => [false, true].flatMap((reversed) => [
        [`a gable prism square to ${axis}${reversed ? ', drawn the other way' : ''}`, () => prism(laid(GABLE, axis, reversed), 3)] as [string, () => HalfEdgeMesh],
        [`an L prism square to ${axis}${reversed ? ', drawn the other way' : ''}`, () => prism(laid(ELL, axis, reversed), 2)] as [string, () => HalfEdgeMesh],
        [`an arrowhead prism square to ${axis}${reversed ? ', drawn the other way' : ''}`, () => prism(laid(ARROW, axis, reversed), 2)] as [string, () => HalfEdgeMesh],
    ])),
    ['a cylinder', () => buildMonogonSolid({ radius: 1, height: 2 }).mesh],
    ['a tilted cylinder', () => buildMonogonSolid({ center: new Vector3(1, 2, 3), axis: new Vector3(0.3, -0.5, 0.8).normalize(), radius: 3, height: 5 }).mesh],
    ['a cylinder raised downward', () => buildMonogonSolid({ axis: new Vector3(0, 0, -1), radius: 1, height: 2 }).mesh],
    ['a hyperboloid (60° twist)', () => hyperboloid(Math.PI / 3)],
    ['a hyperboloid (150° twist)', () => hyperboloid((5 * Math.PI) / 6)],
    ['a frustum', () => frustumWall(5, 8, 0.6).mesh],
    ['a digon band', () => digonBand(5, 8).mesh],
    ['a NURBS dome box', () => nurbsDomeBox(FRAMES[0]).mesh],
    ['a bicubic dome box', () => bicubicDomeBox(FRAMES[1]).mesh],
    ['a tangent-developable box', () => tangentDevelopableBox(FRAMES[0]).mesh],
    ['a box with a window through its top', () => {
        const m = new HalfEdgeMesh();
        buildWindowedBox(m, PRISM_FRAMES[1]);
        return m;
    }],
    ['a circle drawn on a cylinder', () => {
        const { mesh, wall } = buildMonogonSolid({ center: new Vector3(1, 2, 3), axis: new Vector3(0.3, -0.5, 0.8).normalize(), radius: 3, height: 5 });
        attachDecal(mesh, wall, { center: [0.3, 0.4], radius: 0.6 });
        return mesh;
    }],
    ['a host-patch pane on a cylinder', hostPatchPane],
];

describe('the viewport draws every face of a closed solid with its front outside', () => {
    for (const [name, build] of SOLIDS) {
        it(name, () => {
            const mesh = build();
            const sides = renderedFaceSides(mesh);
            expect(sides.length).toBe(mesh.faces.size);

            expect(sides.every((f) => f.sampled > 0)).toBe(true);
            expect(misdrawnFaces(mesh)).toEqual([]);
        });
    }
});
