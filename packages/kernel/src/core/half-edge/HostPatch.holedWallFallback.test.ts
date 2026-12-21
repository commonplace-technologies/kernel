/**
 * A follow-up — a holed curved wall with no patch comes off its
 * trimmed grid in the viewport, EXCEPT when its holes will not trim: the
 * converter's last resort then emits the untrimmed cells (the hole
 * FILLED, `MeshGLGridReport.holeFilledFaceIds`), and the viewport must keep
 * its own earcut path for that face rather than draw the filled grid.
 *
 * The failure is forced by making the rail-pair inverse refuse every rim
 * point (`projectPointToRuledUV` → `null`), which both the framed emitter
 * and the converter's own trimmed emitter need for a `LineCurve` rim.
 */
import { beforeAll, describe, expect, it, vi } from 'vitest';
import { Vector3 } from '../math/linear';
import { HalfEdgeMesh, type Face, type HalfEdge } from './HalfEdgeMesh';
import type { ArcCurve } from './EdgeCurve';
import { closeBottomFromNullFaceLoop } from './CuboidBuilder';
import { isEffectivelyPlanar } from './RuledSurface';
import { sampleHalfEdgeUniform } from './EdgeTessellation';
import { halfEdgeToMeshGL, type MeshGLGridReport } from './MeshGLConverter';
import { hostPatchImplOrNull, loadHostPatchImpl } from './HostPatchCore';

const refuse = vi.hoisted(() => ({ on: false }));
vi.mock(import('./PointLocation'), async (importOriginal) => {
    const real = await importOriginal();
    return {
        ...real,
        projectPointToRuledUV: ((...args: Parameters<typeof real.projectPointToRuledUV>) =>
            refuse.on ? null : real.projectPointToRuledUV(...args)) as typeof real.projectPointToRuledUV,
    };
});

beforeAll(async () => { await loadHostPatchImpl(); });

const R = 5, H = 8;
const onCyl = (t: number, z: number) => new Vector3(R * Math.cos(t), R * Math.sin(t), z);

/** A digon cylinder whose curved band carries a drawn window, pane erased. */
function erasedWindow(): { mesh: HalfEdgeMesh; band: Face } {
    const mesh = new HalfEdgeMesh();
    const a = mesh.addVertex(new Vector3(R, 0, H));
    const b = mesh.addVertex(new Vector3(-R, 0, H));
    const arc = (s: number): ArcCurve => ({
        type: 'arc', center: new Vector3(0, 0, H), normal: new Vector3(0, 0, 1),
        radius: R, startAngle: s, sweepAngle: Math.PI, refAxis: new Vector3(1, 0, 0),
    });
    mesh.makeArcEdge(a, b, arc(0));
    mesh.makeArcEdge(a, b, arc(Math.PI), false, true);
    const disk = [...mesh.faces.values()][0];
    const bot = disk.outerLoop!.twin!;
    mesh.extrudeFace(disk, -H);
    closeBottomFromNullFaceLoop(mesh, bot);
    const band = [...mesh.faces.values()].find(
        (f) => f.surface.kind === 'ruled' && !isEffectivelyPlanar(mesh, f) &&
            sampleHalfEdgeUniform((f.surface as { railA: HalfEdge }).railA, 3)[1].y > 0,
    )!;
    const c = [onCyl(Math.PI / 3, 3), onCyl((2 * Math.PI) / 3, 3), onCyl((2 * Math.PI) / 3, 5), onCyl(Math.PI / 3, 5)];
    const before = new Set(mesh.faces.keys());
    const v0 = mesh.addVertex(c[0]);
    const v1 = mesh.makeEdgeVertex(v0, c[1]).vertex;
    const v2 = mesh.makeEdgeVertex(v1, c[2]).vertex;
    const v3 = mesh.makeEdgeVertex(v2, c[3]).vertex;
    mesh.makeFaceEdge(v3, v0);
    const pane = [...mesh.faces.values()].filter((f) => !before.has(f.id) && f.id !== band.id);
    expect(pane.length).toBe(1);
    mesh.deleteEntities(new Set([pane[0].id]));
    const live = mesh.faces.get(band.id)!;
    expect(live.innerLoops.length).toBe(1);
    return { mesh, band: live };
}

describe('a holed wall whose holes will not trim keeps the viewport path', () => {
    it('trims normally: the wall is in the grid fill and not reported filled', () => {
        const { mesh, band } = erasedWindow();
        const report: MeshGLGridReport = { gridFaceIds: new Set(), holeFilledFaceIds: new Set() };
        halfEdgeToMeshGL(mesh, 0, undefined, undefined, report);
        expect(report.gridFaceIds.has(band.id)).toBe(true);
        expect(report.holeFilledFaceIds!.has(band.id)).toBe(false);
        expect(hostPatchImplOrNull()!.viewportFill(mesh)?.faces.has(band.id)).toBe(true);
    });

    it('when the rim will not invert, the converter fills the hole, reports it, and the viewport fill leaves the wall out', () => {
        const { mesh, band } = erasedWindow();
        refuse.on = true;
        try {
            const report: MeshGLGridReport = { gridFaceIds: new Set(), holeFilledFaceIds: new Set() };
            halfEdgeToMeshGL(mesh, 0, undefined, undefined, report);
            expect(report.gridFaceIds.has(band.id)).toBe(true);
            expect(report.holeFilledFaceIds!.has(band.id)).toBe(true);
            expect(hostPatchImplOrNull()!.viewportFill(mesh)?.faces.has(band.id) ?? false).toBe(false);
        } finally {
            refuse.on = false;
        }
    });
});
