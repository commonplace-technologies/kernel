// Regression for docs/limitations/live/offset-of-a-trimmed-rail-wall-refuses-what-it-cannot-carry.md
import { describe, it, expect, beforeAll } from 'vitest';
import { Vector3 } from '../../math/linear';
import { HalfEdgeMesh, type Face } from '../HalfEdgeMesh';
import { computeSignedVolume, validateMesh } from '../MeshValidator';
import { addCuboidShell } from '../CuboidBuilder';
import { meshDifference } from '../../bsp/MeshBoolean';
import { loadDevelopedArcEvaluator } from '../DevelopedArcCore';
import { trimmedRailImplOrNull } from '../TrimmedRailCore';
import { projectToRailPair } from '../../math/RailPairSurface';
import { monogonHost, localBox, refit } from '../../bsp/TrimmedRailRefit.testutil';
import { imprintDevelopedCircle } from '../DevelopedCircleImprint';
import { planOffset } from '../OffsetPlan';
import { drawWindow } from '../HostedWallCopy';
import { kernelLine } from '../KernelLine.testutil';
import { withLinesOnSurface } from '../LinesOnSurface';
import { drawLineSegment } from '../../controller/LineDraw';
import { offset } from '@commonplace-technologies/kernel';
import { meshVerbContext } from '../../kernelApi';
import { loadKernel } from '../../kernelLoad';

// The limitations list: the same entry, "It hosts decals and windows (slice 3)".
describe('regression: ADR-026 §G slice 3 — a trimmed-rail face hosts decals and windows; a window begun on the cut edge went to the wrong face — CLOSED 2026-10-04', () => {
    beforeAll(async () => {
        await loadKernel();
        await loadDevelopedArcEvaluator();
    }, 120_000);

    const R = 5, H = 8;
    const notchedWall = () => {
        const host = monogonHost('cylinder', { radius: R, height: H });
        const { mesh, report } = refit(host, localBox(host, new Vector3(-0.3 * R, 0.6 * R, 0.6 * H), new Vector3(0.3 * R, 1.4 * R, 1.3 * H)));
        return { mesh, wall: mesh.faces.get(report.refitted[0].faceId)! };
    };
    const on = (theta: number, z: number) => new Vector3(R * Math.cos(theta), R * Math.sin(theta), z);
    const decal = (mesh: HalfEdgeMesh, wall: Face, theta = 0) => {
        if (wall.surface.kind !== 'trimmed-rail') throw new Error('not a trimmed-rail wall');
        const uv = projectToRailPair(wall.surface.rails, on(theta, 0.4 * H));
        return imprintDevelopedCircle(mesh, wall, [uv.u, uv.v], 1);
    };

    it('a decal imprints (rules 15, 18, 21 clean), and a re-fitted Boolean heals it back into one wall', () => {
        const { mesh, wall } = notchedWall();
        const { disc } = decal(mesh, wall);
        expect(disc.surface).toEqual({ kind: 'host-patch', hostFaceId: wall.id, offset: 0 });
        expect(wall.surface.kind).toBe('trimmed-rail');
        expect(validateMesh(mesh, '+1', { expectClosed: true })).toEqual([]);
        const box = new HalfEdgeMesh();
        addCuboidShell(box, { min: new Vector3(-0.3 * R, -1.4 * R, 0.7 * H), max: new Vector3(0.3 * R, -0.6 * R, 1.3 * H) });
        const cut = meshDifference(mesh, box, { refitCurvedFaces: true });
        if (!cut.ok) throw new Error('Boolean failed');
        expect(validateMesh(cut.mesh, '+1', { expectClosed: true })).toEqual([]);
        const kinds = [...cut.mesh.faces.values()].map((f) => f.surface.kind);
        expect(kinds.filter((k) => k === 'trimmed-rail').length).toBe(1);
        expect(kinds).not.toContain('host-patch');
    }, 120_000);

    it('the decal itself is raised (slice 4b); the WALL offsets and a flat decal rides; under a RAISED decal the wall offsets too', () => {
        const { mesh, wall } = notchedWall();
        const { disc, discEdge } = decal(mesh, wall);
        expect(planOffset(mesh, disc, 0.4).kind).toBe('sub-region-bump');
        expect(planOffset(mesh, disc, -30).kind).toBe('disc-through-cut');
        // A wall under a raised decal is offset, the bump riding (slice 4b's regression).
        const raised = new HalfEdgeMesh();
        raised.fromJSON(mesh.toJSON());
        raised.extrudeFace(raised.faces.get(disc.id)!, 0.4);
        expect(planOffset(raised, raised.faces.get(wall.id)!, 0.5).kind).toBe('rail-offset');
        // The wall that carries a FLAT decal is offset, and the decal goes with it.
        expect(planOffset(mesh, wall, 0.5).kind).toBe('rail-offset');
        trimmedRailImplOrNull()!.offset.offset(mesh, wall, 0.5);
        expect(validateMesh(mesh, '+1', { expectClosed: true })).toEqual([]);
        expect(disc.surface).toEqual({ kind: 'host-patch', hostFaceId: wall.id, offset: 0 });
        expect(Math.hypot(discEdge.vertex.position.x, discEdge.vertex.position.y)).toBeCloseTo(R + 0.5, 9);
    });

    it('a wall carrying a decal ON a decal offsets, both decals riding (each a circle of its radius about its center, on the moved wall)', () => {
        const { mesh, wall } = notchedWall();
        const outer = decal(mesh, wall);
        if (wall.surface.kind !== 'trimmed-rail') throw new Error('not a trimmed-rail wall');
        const uv = projectToRailPair(wall.surface.rails, on(0, 0.4 * H));
        const inner = imprintDevelopedCircle(mesh, outer.disc, [uv.u, uv.v], 0.4);
        expect(planOffset(mesh, wall, 0.3).kind).toBe('rail-offset');
        trimmedRailImplOrNull()!.offset.offset(mesh, wall, 0.3);
        expect(validateMesh(mesh, '+1', { expectClosed: true })).toEqual([]);
        for (const e of [outer.discEdge, inner.discEdge]) {
            expect(Math.hypot(e.vertex.position.x, e.vertex.position.y)).toBeCloseTo(R + 0.3, 9);
            expect(e.vertex.position.z).toBeCloseTo(0.4 * H, 9);
        }
        expect(inner.disc.surface).toEqual({ kind: 'host-patch', hostFaceId: wall.id, offset: 0 });
        expect(outer.disc.innerLoops[0].twin!.face).toBe(inner.disc);
        // And back.
        trimmedRailImplOrNull()!.offset.offset(mesh, wall, -0.3);
        expect(validateMesh(mesh, '+1', { expectClosed: true })).toEqual([]);
        expect(Math.hypot(inner.discEdge.vertex.position.x, inner.discEdge.vertex.position.y)).toBeCloseTo(R, 9);
    });

    it('a decal across the wall\'s seam ruling moves the seam clear of it (the decal imprints; the seam is a real edge and goes elsewhere)', () => {
        const { mesh, wall } = notchedWall();
        // The re-fit put the seam on the ruling farthest from the notch.
        const seamAt = () => mesh.getFaceHalfEdges(wall, 'outer').find((h) => h.twin!.face === wall)!;
        const theta = Math.atan2(seamAt().vertex.position.y, seamAt().vertex.position.x);
        const { discEdge } = decal(mesh, wall, theta);
        expect(validateMesh(mesh, '+1', { expectClosed: true })).toEqual([]);
        // The decal where it was asked for, the seam on another ruling,
        // still on the wall's own surface and clear of the notch.
        const ring = discEdge.vertex.position;
        expect(Math.hypot(ring.x, ring.y)).toBeCloseTo(R, 9);
        const seam = seamAt();
        const moved = Math.atan2(seam.vertex.position.y, seam.vertex.position.x);
        expect(Math.abs(Math.atan2(Math.sin(moved - theta), Math.cos(moved - theta)))).toBeGreaterThan(1 / R);
        expect(Math.hypot(seam.vertex.position.x, seam.vertex.position.y)).toBeCloseTo(R, 9);
        // The wall with the decal still offsets, the decal riding.
        expect(planOffset(mesh, wall, 0.5).kind).toBe('rail-offset');
        trimmedRailImplOrNull()!.offset.offset(mesh, wall, 0.5);
        expect(validateMesh(mesh, '+1', { expectClosed: true })).toEqual([]);
        expect(Math.hypot(discEdge.vertex.position.x, discEdge.vertex.position.y)).toBeCloseTo(R + 0.5, 9);
    });

    it('a window drawn across the wall\'s seam ruling with the Line tool moves the seam clear of it (one pane, the wall valid, and it still offsets)', () => {
        const { mesh, wall } = notchedWall();
        const seamAt = () => mesh.getFaceHalfEdges(wall, 'outer').find((h) => h.twin!.face === wall)!;
        const theta = Math.atan2(seamAt().vertex.position.y, seamAt().vertex.position.x);
        const corners = [on(theta - 0.3, 2), on(theta + 0.3, 2), on(theta + 0.3, 4), on(theta - 0.3, 4)];
        let at = drawLineSegment(mesh, { position: corners[0] }, { position: corners[1] }, { surfaceHostId: wall.id })!;
        const first = mesh.findVertexAt(corners[0], 1e-9)!;
        for (const p of [corners[2], corners[3]]) {
            at = drawLineSegment(mesh, { position: at.vertex.position, vertexId: at.vertex.id }, { position: p }, { surfaceHostId: wall.id })!;
        }
        drawLineSegment(mesh, { position: at.vertex.position, vertexId: at.vertex.id }, { position: corners[0], vertexId: first.id }, { surfaceHostId: wall.id });
        expect(validateMesh(mesh, '+1', { expectClosed: true })).toEqual([]);
        const panes = [...mesh.faces.values()].filter((f) => f.surface.kind === 'host-patch');
        expect(panes).toHaveLength(1);
        expect(wall.innerLoops).toHaveLength(1);
        // The seam on another ruling, clear of the window, still on the wall.
        const seam = seamAt();
        const moved = Math.atan2(seam.vertex.position.y, seam.vertex.position.x);
        expect(Math.abs(Math.atan2(Math.sin(moved - theta), Math.cos(moved - theta)))).toBeGreaterThan(0.3);
        expect(Math.hypot(seam.vertex.position.x, seam.vertex.position.y)).toBeCloseTo(R, 9);
        // The corners where they were drawn.
        for (const c of corners) expect(mesh.findVertexAt(c, 1e-9)).toBeDefined();
        // The wall with the window still offsets, the window riding.
        expect(planOffset(mesh, wall, 0.5).kind).toBe('rail-offset');
        trimmedRailImplOrNull()!.offset.offset(mesh, wall, 0.5);
        expect(validateMesh(mesh, '+1', { expectClosed: true })).toEqual([]);
    });

    it('a wall with an opening (a window whose pane was erased) offsets, the opening riding: its corners on the moved wall, at their heights', () => {
        const { mesh, wall } = notchedWall();
        const drawn = drawWindow(mesh, wall, [on(-0.3, 2), on(0.3, 2), on(0.3, 4), on(-0.3, 4)]);
        if (typeof drawn === 'string') throw new Error(drawn);
        mesh.deleteEntities(new Set([drawn.pane.id]));
        expect(wall.innerLoops).toHaveLength(1);
        expect(planOffset(mesh, wall, 0.5).kind).toBe('rail-offset');
        trimmedRailImplOrNull()!.offset.offset(mesh, wall, 0.5);
        expect(validateMesh(mesh, '+1')).toEqual([]);
        for (const v of drawn.vertices) expect(Math.hypot(v.position.x, v.position.y)).toBeCloseTo(R + 0.5, 9);
        expect(drawn.vertices.map((v) => v.position.z).sort((a, b) => a - b).map((z) => +z.toFixed(9))).toEqual([2, 2, 4, 4]);
    });

    // A window whose first and last corners sit ON the wall's own cut edge
    // (a notch jamb). Each drawn segment starts life as a straight chord,
    // and a chord between two points of a convex wall runs through the
    // solid: at the jamb vertex it lies between the wall and the flat face
    // beside it, and the fan sort used to give it to the flat face.
    const windowFromJamb = () => {
        const { mesh, wall } = notchedWall();
        const t1 = Math.acos(0.3), t2 = 0.8;
        const jamb = mesh.getFaceHalfEdges(wall, 'outer').find((h) =>
            h.curve.type === 'line'
            && Math.abs(h.vertex.position.x - 0.3 * R) < 1e-9 && Math.abs(h.twin!.vertex.position.x - 0.3 * R) < 1e-9)!;
        const flat = jamb.twin!.face!;
        const a = mesh.splitEdge(jamb, on(t1, 5.2));
        const upper = mesh.getFaceHalfEdges(wall, 'outer').find((h) =>
            h.curve.type === 'line' && Math.abs(h.vertex.position.x - 0.3 * R) < 1e-9
            && Math.min(h.vertex.position.z, h.twin!.vertex.position.z) < 6.5
            && Math.max(h.vertex.position.z, h.twin!.vertex.position.z) > 6.5)!;
        const d = mesh.splitEdge(upper, on(t1, 6.5));
        const b = mesh.addVertex(on(t2, 5.2));
        const c = mesh.addVertex(on(t2, 6.5));
        // Drawn on the wall, as the Line tool draws on a host.
        const chain = withLinesOnSurface(() => [
            ...kernelLine(mesh, a, b),
            ...kernelLine(mesh, b, c),
            ...kernelLine(mesh, c, d),
        ]);
        return { mesh, wall, flat, chain };
    };

    it('SHOULD: the drawn chain cuts a pane out of the WALL, and leaves the flat face beside the cut alone', () => {
        const { mesh, wall, flat, chain } = windowFromJamb();
        // Previously `it.fails`: the fan sort gave the first chord to the
        // flat jamb face. CLOSED 2026-10-04 (`CurvedFanSort`).
        for (const h of chain) expect(h.face === wall || h.twin!.face === wall).toBe(true);
        for (const h of chain) expect(h.face !== flat && h.twin!.face !== flat).toBe(true);
        expect(wall.surface.kind).toBe('trimmed-rail');
        // The chords are still straight here (the Line tool turns the sill
        // and head into `(u, v)` trims),
        // so the only report is the wall's boundary leaving its surface by
        // their sagitta.
        const errs = validateMesh(mesh, '+1', { expectClosed: true });
        expect(errs.every((e) => /leaves the face's surface/.test(e))).toBe(true);
    });

    // A pane drawn from the jamb divides the wall: the pane is a piece of
    // the wall's surface between the jamb and the rest of the wall. Pushed,
    // it steps (as a piece of a flat face does): it moves to the offset
    // surface, its sides run straight back to the rest of the wall, and the
    // corners on the jamb slide in the jamb's plane.
    const paneFromJamb = () => {
        const { mesh, wall } = notchedWall();
        const t1 = Math.acos(0.3), t2 = 0.8;
        const jamb = mesh.getFaceHalfEdges(wall, 'outer').find((h) =>
            h.curve.type === 'line'
            && Math.abs(h.vertex.position.x - 0.3 * R) < 1e-9 && Math.abs(h.twin!.vertex.position.x - 0.3 * R) < 1e-9)!;
        const a = mesh.splitEdge(jamb, on(t1, 5.2));
        const upper = mesh.getFaceHalfEdges(wall, 'outer').find((h) =>
            h.curve.type === 'line' && Math.abs(h.vertex.position.x - 0.3 * R) < 1e-9
            && Math.min(h.vertex.position.z, h.twin!.vertex.position.z) < 6.5
            && Math.max(h.vertex.position.z, h.twin!.vertex.position.z) > 6.5)!;
        const d = mesh.splitEdge(upper, on(t1, 6.5));
        let at = drawLineSegment(mesh, { position: a.position, vertexId: a.id }, { position: on(t2, 5.2) }, { surfaceHostId: wall.id })!;
        at = drawLineSegment(mesh, { position: at.vertex.position, vertexId: at.vertex.id }, { position: on(t2, 6.5) }, { surfaceHostId: wall.id })!;
        drawLineSegment(mesh, { position: at.vertex.position, vertexId: at.vertex.id }, { position: d.position, vertexId: d.id }, { surfaceHostId: wall.id });
        return { mesh, wall, t1, t2 };
    };
    // The pane's cross-section between the axis and radius r, from its side
    // (angle t2) to the jamb's plane x = c: the antiderivative of
    // r (acos(c / r) − t2), times the pane's height 1.3 where it is used.
    const paneArea = (r: number, t2: number) => {
        const c = 0.3 * R;
        return (r * r / 2) * (Math.acos(c / r) - t2) - (c / 2) * Math.sqrt(r * r - c * c);
    };
    it.each([0.3, -0.3, 1.5, -1.5])('a pane drawn on the wall from its outline (the Line tool, from the jamb) pushed %s steps: what it sweeps between the jamb and its side, and no more', async (dist) => {
        const { mesh, wall, t2 } = paneFromJamb();
        expect(validateMesh(mesh, '+1', { expectClosed: true })).toEqual([]);
        // `wall` is now the pane: the drawn chain, the jamb and the rest.
        expect(mesh.getFaceHalfEdges(wall, 'all')).toHaveLength(4);
        expect(planOffset(mesh, wall, dist).kind).toBe('rail-sweep');
        const before = computeSignedVolume(mesh);
        const r = await offset(meshVerbContext(mesh), { mode: 'push', faceIds: [wall.id], distance: dist });
        expect(r.ok, JSON.stringify(r.error)).toBe(true);
        expect(validateMesh(mesh, '+1', { expectClosed: true })).toEqual([]);
        const [r0, r1] = dist > 0 ? [R, R + dist] : [R + dist, R];
        expect(computeSignedVolume(mesh) - before).toBeCloseTo(Math.sign(dist) * (paneArea(r1, t2) - paneArea(r0, t2)) * 1.3, 7);
    }, 240_000);

    // The rest of the wall around that pane, pushed: the pane stays where
    // it is (a boss when the wall goes in, a recess when it comes out), as
    // the rest of a flat face around a piece of it does.
    it.each([0.3, -0.3, 1.5, -1.5])('the rest of the wall around that pane pushed %s: what the whole wall would sweep, less the pane\'s part', async (dist) => {
        const plain = notchedWall();
        const p0 = computeSignedVolume(plain.mesh);
        expect((await offset(meshVerbContext(plain.mesh), { mode: 'push', faceIds: [plain.wall.id], distance: dist })).ok).toBe(true);
        const whole = computeSignedVolume(plain.mesh) - p0;
        const { mesh, wall, t2 } = paneFromJamb();
        const rest = [...mesh.faces.values()].find((f) => f !== wall && f.surface.kind === 'trimmed-rail')!;
        expect(planOffset(mesh, rest, dist).kind).toBe('rail-sweep');
        const before = computeSignedVolume(mesh);
        const r = await offset(meshVerbContext(mesh), { mode: 'push', faceIds: [rest.id], distance: dist });
        expect(r.ok, JSON.stringify(r.error)).toBe(true);
        expect(validateMesh(mesh, '+1', { expectClosed: true })).toEqual([]);
        const [r0, r1] = dist > 0 ? [R, R + dist] : [R + dist, R];
        expect(computeSignedVolume(mesh) - before).toBeCloseTo(whole - Math.sign(dist) * (paneArea(r1, t2) - paneArea(r0, t2)) * 1.3, 7);
    }, 240_000);
});
