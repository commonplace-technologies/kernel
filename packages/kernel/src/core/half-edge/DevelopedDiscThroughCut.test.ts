/**
 * ADR-026 Phase 4c, slice 4c-8 — the Offset THROUGH-CUT of a
 * developed-circle disc ("heal then carve", `DevelopedDiscThroughCut`),
 * and slice 4c-9 — the monogon wall's self-hit depth.
 *
 * On a solid monogon cylinder (the flagship), a digon band, a frustum, a
 * rotated + off-origin cylinder, a building-scale cylinder, and two
 * thick walls whose far face is a separate planar face (a cylinder
 * carrying a cuboid cavity, walls 2 and 1 thick):
 *
 *  - `planOffset` routes an inward push to the far side to
 *    `disc-through-cut`; the carve is validator clean ('+1', closed) and
 *    adds exactly one tunnel (`C` kept, `G + 1`) — or, through a cavity's
 *    wall, opens the cavity (`C − 1`, `G` kept);
 *  - the cutter's outline is the ring projected along `a = −N(c)` as a
 *    few smooth curves (`DiscCutterOutline`): every vertex of the tunnel
 *    lies on the exact straight tunnel over the ring, the mouth is on the
 *    wall, and no result vertex lies strictly inside the ring's prism (the
 *    drilled region is empty);
 *  - the wall keeps its surface and the tunnel is curved, one face per
 *    outline segment (since 2026-11-28; it was the prism's facets); the
 *    manifold composer's Phase 6.1 re-tag still bails on the faceted
 *    live-display drill (locked beside the composer, in the host app);
 *  - the graph-condition refusal, the raised / recessed caps, healing as
 *    the exact inverse of the imprint, non-destructive failure, undo /
 *    redo, save / load.
 *
 * Every geometric check reads the fixture's own closed form or the
 * composed output, never the kernel's development map.
 */
import { beforeAll, describe, expect, it } from 'vitest';
import { Vector3 } from '../math/linear';
import { HalfEdgeMesh, type Face } from './HalfEdgeMesh';
import { computeEulerPoincareCounts, validateMesh } from './MeshValidator';
import { loadHostPatchImpl } from './HostPatchCore';
import { DevelopedTrimRejection, developedArcImplOrNull } from './DevelopedArcCore';
import { loadRailSweep } from '../scene/railSweepLoader';
import { planOffset } from './OffsetPlan';
import { carveDevelopedDiscThroughHost, carveSubRegionThroughHost, measureSubRegionWallDepth, subRegionOffset } from './SubRegionExtrude';
import { SnapshotCommand } from '../commands/MeshCommands';
import { MeshHistory } from '../commands/MeshHistory';
import { cylinderWall, TILT_AXIS, TILT_CENTER } from '../bsp/TessellationGateway.hostPatch.testutil';
import { HOSTS, bump, imprint, type Host } from './DevelopedDiscBump.testutil';
import { cylinderWithCavity, drillTunnel, projectAlong, strictlyInsidePrism } from './DevelopedDiscThroughCut.testutil';
import { hasRails } from './FaceSurface';
import { flatFaceNormal } from './FaceRegion';

/** A 5 mm chord: the bound this test was written against (the old absolute
 * render deviation); every curve here is drawn finer, at 1e-3 of its size. */
const CHORD_5MM = 5e-3;

beforeAll(async () => {
    await loadHostPatchImpl();
    await loadRailSweep(); // the kernel's Boolean composes a committed push
}, 30_000);

const impl = () => developedArcImplOrNull()!;

/** `tunnel`: the drill adds a tunnel (G + 1); `cavity`: it opens an internal cavity (C − 1). */
interface Case { make: () => Host; center: [number, number]; r: number; opens: 'tunnel' | 'cavity' }

const CASES: Case[] = [
    ...HOSTS.map((h) => ({ make: h.make, center: h.center, r: h.r, opens: 'tunnel' as const })),
    // Tilted AND off-origin AND building scale (the frame, which
    // the BSP Boolean fails on even undecorated; this carve runs through
    // the kernel's Boolean composer).
    {
        make: () => withAxisHost(cylinderWall('monogon cylinder, tilted building scale', 20, 40, new Vector3(250, -130, 12), TILT_AXIS.clone()), 20, new Vector3(250, -130, 12), TILT_AXIS),
        center: [0.3, 0.5], r: 6, opens: 'tunnel',
    },
    // Thick walls whose far face is a separate planar (cuboid) face.
    {
        make: () => cylinderWithCavity(5, 8, new Vector3(-3, -3, 1), new Vector3(3, 3, 7)),
        center: [0.25, 0.5], r: 1.2, opens: 'cavity',
    },
    {
        make: () => cylinderWithCavity(5, 8, new Vector3(-4, -4, 1), new Vector3(4, 4, 7)),
        center: [0.25, 0.5], r: 1.2, opens: 'cavity',
    },
];

/** The drill frame, read from the kernel BEFORE the cut (ring, axis). */
function frameOf(mesh: HalfEdgeMesh, disc: Face) {
    const f = impl().throughCut.drillFrame(mesh, disc);
    if (!f) throw new Error('no drill frame');
    return f;
}

/** Drill `disc` with the production carve, but keep the cutter for the checks. */
function drill(mesh: HalfEdgeMesh, disc: Face) {
    // The carve production injects (`carveDevelopedDiscThroughHost`): the
    // drill is in general position, so it is composed in the model's frame.
    return impl().throughCut.throughCut(mesh, disc, (m, corners, depth, curves) =>
        carveSubRegionThroughHost(m, corners, depth, 'model-frame', curves));
}

describe('ADR-026 4c-8 — the through-cut of a developed disc', () => {
    for (const c of CASES) {
        const name = c.make().name;
        it(`${name}: planOffset → disc-through-cut; V clean, C kept, G + 1; the wall stays exact`, () => {
            const w = c.make();
            const { disc } = imprint(w, c.center, c.r);
            const before = computeEulerPoincareCounts(w.mesh);
            const before0 = w.mesh.toJSON();
            const threshold = impl().bump.throughThreshold(w.mesh, disc);
            expect(threshold).not.toBeNull();
            expect(Number.isFinite(threshold!)).toBe(true);
            // Just short of it is still a bump; at it, a through-cut.
            expect(planOffset(w.mesh, disc, -threshold! * 0.99)).toMatchObject({ kind: 'sub-region-bump' });
            expect(planOffset(w.mesh, disc, -threshold!)).toMatchObject({ kind: 'disc-through-cut' });

            const res = carveDevelopedDiscThroughHost(w.mesh, disc);
            expect(res.carved).toBe(true);
            expect(validateMesh(w.mesh, '+1', { expectClosed: true })).toEqual([]);
            const after = computeEulerPoincareCounts(w.mesh);
            if (c.opens === 'tunnel') {
                expect(after.C).toBe(before.C);
                expect(after.G).toBe(before.G + 1);
            } else {
                expect(after.C).toBe(before.C - 1);
                expect(after.G).toBe(before.G);
            }
            // The kernel's Boolean keeps the wall on its surface: every
            // curved face of the healed host survives as one face on its
            // rails, and the tunnel is curved too, one face per segment of
            // the cutter's smooth outline (since 2026-11-28; it was the
            // prism's flat facets). No flat face is added.
            const healed = new HalfEdgeMesh();
            healed.fromJSON(before0);
            impl().throughCut.heal(healed, healed.faces.get(disc.id)!);
            const curved = (m: HalfEdgeMesh) => [...m.faces.values()].filter((f) => flatFaceNormal(m, f) === null);
            const flat = (m: HalfEdgeMesh) => [...m.faces.values()].filter((f) => flatFaceNormal(m, f) !== null);
            expect(curved(w.mesh).length).toBeGreaterThan(curved(healed).length);
            expect(flat(w.mesh).length).toBe(flat(healed).length);
            for (const f of curved(w.mesh)) expect(hasRails(f.surface) || f.surface.kind === 'trimmed-rail').toBe(true);
        }, 60_000); // the Boolean's first drill, cold, takes seconds under load

        it(`${name}: the tunnel is a curved wall straight along −N(c) over the ring, the mouth on the wall`, () => {
            const w = c.make();
            const { disc } = imprint(w, c.center, c.r);
            const frame = frameOf(w.mesh, disc);
            const res = drill(w.mesh, disc);
            expect(res.carved).toBe(true);
            const a = res.axis;
            expect(a.dot(frame.front)).toBeCloseTo(-1, 12);
            // The cutter's outline is the ring projected along a: its corners
            // are on the ring's lines, and every vertex the drill made lies
            // on the exact straight tunnel over the ring (to float32).
            expect(res.curves?.length).toBe(res.corners.length);
            const tunnelOf = drillTunnel((ts) => impl().developedArcPoints(frame.baseTrim, frame.disc.host, ts), res.corners[0], a, c.r);
            const verts = [...w.mesh.vertices.values()].map((v) => v.position);
            // Composed positions are float32.
            const lineTol = 4e-7 * Math.max(w.scale, frame.center.length() + w.scale);
            const tunnelTol = lineTol + tunnelOf.sag;
            for (const q of res.corners) expect(tunnelOf.distance(q)).toBeLessThan(tunnelTol);
            const onTunnel = (q: Vector3) => tunnelOf.distance(q) < tunnelTol;
            // The mouth: vertices on both the tunnel and the wall.
            expect(verts.filter((q) => onTunnel(q) && w.offSurface(q) < CHORD_5MM).length).toBeGreaterThan(0);
            // The tunnel: one curved face per outline segment, all of it on
            // the straight tunnel along −N(c).
            const tunnel = [...w.mesh.faces.values()].filter((f) => flatFaceNormal(w.mesh, f) === null
                && w.mesh.getFaceVertices(f, 'outer').every((v) => onTunnel(v.position)));
            expect(tunnel.length).toBe(res.corners.length);
            // The drilled region is empty (the ring's polygon is inside the tunnel).
            const ringCorners = projectAlong(frame.ring, res.corners[0], a);
            for (const q of verts) {
                expect(strictlyInsidePrism(q, ringCorners, a, res.depth, lineTol * 10)).toBe(false);
            }
        }, 60_000); // drills as the test above does: seconds under a full suite's load
    }
});

describe('ADR-026 4c-8 — refusals and the cap cases', () => {
    it('the graph condition: a disc the wall turns > 80° across is refused, typed, the mesh untouched', () => {
        // R = 2, r = 3: the developed half-width turns the normal 86°.
        const w = cylinderWall('thin cylinder', 2, 10);
        const { disc } = imprintDevelopedCircleOn(w, [0.25, 0.5], 3);
        const before = JSON.stringify(w.mesh.toJSON());
        const plan = planOffset(w.mesh, disc, -4);
        expect(plan).toMatchObject({ kind: 'reject', code: 'decal-too-wide-for-straight-cut' });
        expect((plan as { reason: string }).reason).toMatch(/80°/);
        let err: unknown;
        try { carveDevelopedDiscThroughHost(w.mesh, disc); } catch (e) { err = e; }
        expect(err).toBeInstanceOf(DevelopedTrimRejection);
        expect((err as DevelopedTrimRejection).reason).toBe('decal-too-wide-for-straight-cut');
        expect(JSON.stringify(w.mesh.toJSON())).toBe(before);
        // Positive control on the same host: r = 2 turns 57° and drills.
        const w2 = cylinderWall('thin cylinder', 2, 10);
        const { disc: d2 } = imprintDevelopedCircleOn(w2, [0.25, 0.5], 2);
        expect(planOffset(w2.mesh, d2, -4)).toMatchObject({ kind: 'disc-through-cut' });
    });

    it('a RAISED cap pushed back through its wall drills the same hole as the flat disc (the bump comes off)', () => {
        const flat = HOSTS[0].make();
        const { disc: fd } = imprint(flat, HOSTS[0].center, HOSTS[0].r);
        const w = HOSTS[0].make();
        const { disc } = imprint(w, HOSTS[0].center, HOSTS[0].r);
        const { cap } = bump(w.mesh, disc, 1);
        expect(planOffset(w.mesh, cap, -12)).toMatchObject({ kind: 'disc-through-cut' });
        // Pushed back down to its base it is a re-offset, not a cut.
        expect(planOffset(w.mesh, cap, -0.5)).toMatchObject({ kind: 'disc-reoffset' });
        expect(carveDevelopedDiscThroughHost(w.mesh, cap).carved).toBe(true);
        expect(carveDevelopedDiscThroughHost(flat.mesh, fd).carved).toBe(true);
        expect(validateMesh(w.mesh, '+1', { expectClosed: true })).toEqual([]);
        expect(computeEulerPoincareCounts(w.mesh)).toEqual(computeEulerPoincareCounts(flat.mesh));
        const key = (p: Vector3) => `${p.x.toFixed(5)},${p.y.toFixed(5)},${p.z.toFixed(5)}`;
        const set = (m: HalfEdgeMesh) => [...m.vertices.values()].map((v) => key(v.position)).sort();
        expect(set(w.mesh)).toEqual(set(flat.mesh));
    }, 60_000);

    it('a RECESSED cap pushed on through drills the same hole as the flat disc (the stack is healed)', () => {
        const flat = HOSTS[0].make();
        const { disc: fd } = imprint(flat, HOSTS[0].center, HOSTS[0].r);
        const rec = HOSTS[0].make();
        const { disc: rd } = imprint(rec, HOSTS[0].center, HOSTS[0].r);
        const { cap } = bump(rec.mesh, rd, -1);
        expect(cap.surface).toMatchObject({ kind: 'host-patch', offset: -1 });
        const threshold = impl().bump.throughThreshold(rec.mesh, cap)!;
        // The focal room left below the recess (R − 1), with a far side behind.
        expect(threshold).toBeCloseTo(4, 9);
        expect(planOffset(rec.mesh, cap, -threshold)).toMatchObject({ kind: 'disc-through-cut' });
        expect(carveDevelopedDiscThroughHost(rec.mesh, cap).carved).toBe(true);
        expect(carveDevelopedDiscThroughHost(flat.mesh, fd).carved).toBe(true);
        expect(validateMesh(rec.mesh, '+1', { expectClosed: true })).toEqual([]);
        expect(computeEulerPoincareCounts(rec.mesh)).toEqual(computeEulerPoincareCounts(flat.mesh));
        const key = (p: Vector3) => `${p.x.toFixed(5)},${p.y.toFixed(5)},${p.z.toFixed(5)}`;
        const set = (m: HalfEdgeMesh) => [...m.vertices.values()].map((v) => key(v.position)).sort();
        expect(set(rec.mesh)).toEqual(set(flat.mesh));
    }, 60_000); // two drills through the kernel's Boolean, as below (~6.5 s alone; over vitest's 5 s default)

    it('healing is the exact inverse of the imprint (Δχ = 0, byte-identical document)', () => {
        for (const c of CASES) {
            const w = c.make();
            const before = JSON.stringify(w.mesh.toJSON());
            const counts = computeEulerPoincareCounts(w.mesh);
            const verdict = validateMesh(w.mesh, '+1', { expectClosed: true });
            const { disc } = imprint(w, c.center, c.r);
            impl().throughCut.heal(w.mesh, disc);
            expect(computeEulerPoincareCounts(w.mesh)).toEqual(counts);
            expect(JSON.stringify(w.mesh.toJSON())).toBe(before);
            // (The cavity fixtures carry an inward-wound void shell, which
            // rule 10 reports under '+1' before and after alike.)
            expect(validateMesh(w.mesh, '+1', { expectClosed: true })).toEqual(verdict);
        }
    });

    it('failure is non-destructive: a bridge that is not ready, a composer that throws', () => {
        const w = HOSTS[0].make();
        const { disc } = imprint(w, HOSTS[0].center, HOSTS[0].r);
        const before = JSON.stringify(w.mesh.toJSON());
        expect(impl().throughCut.throughCut(w.mesh, disc, () => false).carved).toBe(false);
        expect(JSON.stringify(w.mesh.toJSON())).toBe(before);
        let err: unknown;
        try {
            impl().throughCut.throughCut(w.mesh, w.mesh.faces.get(disc.id)!, () => { throw new Error('manifold said no'); });
        } catch (e) { err = e; }
        expect((err as DevelopedTrimRejection).reason).toBe('through-cut-unsupported');
        expect(String((err as Error).cause)).toMatch(/manifold said no/);
        expect(JSON.stringify(w.mesh.toJSON())).toBe(before);
    });
});

describe('ADR-026 4c-8 — undo / redo, save / load', () => {
    it('one SnapshotCommand: undo and redo are byte-identical; the saved result reloads clean', () => {
        const w = HOSTS[0].make();
        const { disc } = imprint(w, HOSTS[0].center, HOSTS[0].r);
        const restored = (json: string) => {
            const m = new HalfEdgeMesh();
            m.fromJSON(JSON.parse(json));
            return JSON.stringify(m.toJSON());
        };
        const cm = new MeshHistory();
        const before = JSON.stringify(w.mesh.toJSON());
        expect(cm.execute(new SnapshotCommand(w.mesh, () => {
            expect(carveDevelopedDiscThroughHost(w.mesh, w.mesh.faces.get(disc.id)!).carved).toBe(true);
        }, 'through-cut'))).toBe(true);
        const after = JSON.stringify(w.mesh.toJSON());
        cm.undo();
        expect(JSON.stringify(w.mesh.toJSON())).toBe(restored(before));
        expect(w.mesh.faces.get(disc.id)?.surface.kind).toBe('host-patch');
        cm.redo();
        expect(JSON.stringify(w.mesh.toJSON())).toBe(restored(after));
        const loaded = new HalfEdgeMesh();
        loaded.fromJSON(JSON.parse(after));
        expect(validateMesh(loaded, '+1', { expectClosed: true })).toEqual([]);
        expect(computeEulerPoincareCounts(loaded)).toMatchObject({ C: 1, G: 1 });
    });
});

describe('ADR-026 4c-9 — the monogon wall measures its own far side', () => {
    it('the disc probe on a solid monogon cylinder hits the far side at ≈ 2R; subRegionOffset reaches the through-cut', () => {
        for (const [R, center, axis] of [
            [5, new Vector3(), new Vector3(0, 0, 1)],
            [5, TILT_CENTER, TILT_AXIS],
        ] as const) {
            const w = cylinderWall('monogon', R, 8, center.clone(), axis.clone());
            const { disc } = imprintDevelopedCircleOn(w, [0.3, 0.5], 1.5);
            const hole = disc.outerLoop!.twin!;
            const { depth } = measureSubRegionWallDepth(w.mesh, w.host, hole);
            // The far side of the chorded wall: within its sag of 2R.
            expect(Math.abs(depth - 2 * R)).toBeLessThan(2 * CHORD_5MM + 1e-9);
            // A shallow push still bumps …
            const shallow = new HalfEdgeMesh();
            shallow.fromJSON(w.mesh.toJSON());
            expect(subRegionOffset(shallow, shallow.faces.get(w.host.id)!, shallow.halfEdges.get(hole.id)!, -2).path).toBe('bump');
            // … one to the focal distance drills.
            const res = subRegionOffset(w.mesh, w.host, hole, -R);
            expect(res).toMatchObject({ path: 'through-cut', carved: true });
            expect(validateMesh(w.mesh, '+1', { expectClosed: true })).toEqual([]);
            expect(computeEulerPoincareCounts(w.mesh)).toMatchObject({ C: 1, G: 1 });
        }
    }, 60_000); // two drills through the kernel's Boolean
});

function withAxisHost(w: ReturnType<typeof cylinderWall>, R: number, center: Vector3, axis: Vector3): Host {
    return { ...w, center: center.clone(), axis: axis.clone().normalize(), rAt: () => R, slope: 0, outward: true };
}

function imprintDevelopedCircleOn(w: { mesh: HalfEdgeMesh; host: Face }, center: [number, number], r: number) {
    return imprint(w as Host, center, r);
}
