/**
 * A loop closed on a box's edge whose far side runs through points where
 * other wires cross it (`SheetOnSharedEdge.ts`), found by the tool fuzzer
 * (`rectangle-shared-edge-sheet`).
 *
 * The sheet stands on the box's top edge y = 2 and slopes down to the
 * ground, where its far side y = 4 crosses two loose lines drawn on the
 * ground first (each split there, so a corner of the loop carries two
 * wires in another plane). The sheet's face is put on its loop directly;
 * a face detection traced from the closing edge went off along a ground
 * wire and closed nothing, and the draw threw "the loop drawn on a shared
 * edge did not close as a sheet". Both routes: the Line tool's (closed
 * edge by edge, joined), and the Rectangle tool's (a trial on a copy, then
 * the sheet drawn again from its template). Three frames turned about Z
 * (the ground lines stay on z = 0).
 */
import { describe, expect, it } from 'vitest';
import { Vector3 } from '../math/linear';
import { HalfEdgeMesh } from './HalfEdgeMesh';
import { addOrientedCuboidShell } from './CuboidBuilder';
import { validateMesh } from './MeshValidator';
import { sketchDrawSegment, sketchDrawSegmentReport } from '../arrangement/ArrangementFaceSync';
import { resolveDrawVertex } from '../controller/DrawCommit';
import { drawSheetFromTemplate, sheetTemplateOf, type SheetOnSharedEdge } from './SheetOnSharedEdge';
import { edgeStoresRadialRing } from './RadialRingCore';

interface Frame { o: Vector3; u: Vector3; v: Vector3; s: number }

function aboutZ(o: Vector3, deg: number, s: number): Frame {
    const a = (deg * Math.PI) / 180;
    return { o, u: new Vector3(Math.cos(a), Math.sin(a), 0), v: new Vector3(-Math.sin(a), Math.cos(a), 0), s };
}

const FRAMES: Record<string, Frame> = {
    'axis-aligned': aboutZ(new Vector3(), 0, 1),
    'turned 35° about Z, off the origin': aboutZ(new Vector3(-6, 3.5, 0), 35, 1),
    'building scale, turned 110° about Z, off the origin': aboutZ(new Vector3(1375, -622.5, 0), 110, 30),
};

const at = (f: Frame, x: number, y: number, z: number): Vector3 =>
    f.o.clone().addScaledVector(f.u, x * f.s).addScaledVector(f.v, y * f.s).add(new Vector3(0, 0, z * f.s));

const RULES = { checkLoopMembership: true, checkFaceLiveness: true, checkRotationRing: true, checkRadialRing: true } as const;

function line(mesh: HalfEdgeMesh, a: Vector3, b: Vector3): void {
    const v1 = resolveDrawVertex(mesh, a);
    const v2 = resolveDrawVertex(mesh, b);
    if (v1 !== v2) sketchDrawSegment(mesh, v1, v2);
}

/** The box [0, 2]³ and two loose lines on the ground across y = 4. */
function setup(f: Frame): HalfEdgeMesh {
    const mesh = new HalfEdgeMesh();
    addOrientedCuboidShell(mesh, [at(f, 0, 0, 0), at(f, 2, 0, 0), at(f, 2, 2, 0), at(f, 0, 2, 0)], 2 * f.s);
    line(mesh, at(f, 1, 3, 0), at(f, 1, 5, 0));
    line(mesh, at(f, 0.5, 3, 0), at(f, 0.5, 5, 0));
    return mesh;
}

/** The sheet from the top edge y = 2 down to the ground at y = 4. */
const sheet = (f: Frame): Vector3[] => [at(f, 0, 2, 2), at(f, 2, 2, 2), at(f, 2, 4, 0), at(f, 0, 4, 0)];

for (const [name, f] of Object.entries(FRAMES)) {
    describe(name, () => {
        it('drawn edge by edge, it closes as a face joined onto the top edge', () => {
            const mesh = setup(f);
            const faces = mesh.faces.size;
            const c = sheet(f);
            for (const [i, j] of [[1, 2], [2, 3], [3, 0]]) line(mesh, c[i], c[j]);
            expect(mesh.faces.size).toBe(faces + 1);
            expect([...mesh.halfEdges.values()].some((h) => edgeStoresRadialRing(h))).toBe(true);
            expect(validateMesh(mesh, undefined, RULES)).toEqual([]);
        });

        it('drawn as the Rectangle tool does (a trial, then the template), it closes the same', () => {
            const mesh = setup(f);
            const faces = mesh.faces.size;
            const c = sheet(f);
            const trial = mesh.clone();
            const corners = c.map((p) => resolveDrawVertex(trial, p));
            let made: SheetOnSharedEdge | null = null;
            for (let i = 0; i < 4; i++) {
                made = sketchDrawSegmentReport(trial, corners[i], corners[(i + 1) % 4], { join: false }).sheet ?? made;
            }
            expect(made).not.toBeNull();
            drawSheetFromTemplate(mesh, sheetTemplateOf(trial, made!), (p) => resolveDrawVertex(mesh, p));
            expect(mesh.faces.size).toBe(faces + 1);
            expect(validateMesh(mesh, undefined, RULES)).toEqual([]);
        });
    });
}
