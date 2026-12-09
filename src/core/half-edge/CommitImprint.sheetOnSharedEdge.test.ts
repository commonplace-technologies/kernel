/**
 * The imprint on commit (ADR-108 D8, K7) and a fin drawn on a solid's
 * edge.
 *
 * A fin reaching into a box from one of its upright edges, with its top
 * edge lying in the box's top face, is joined onto the upright as a new
 * use since ADR-110 phase 4: its corners there are the box's vertices.
 * The imprint does not cut two faces that share a vertex (they meet there
 * already), so the box is not imprinted along the fin's top edge, as it
 * was not while the fin was a separate sheet (decision 2026-10-14,
 * option B), which counted as sharing the recorded edge's ends. Main was
 * red after an earlier change because the imprint laid the fin's top edge in the
 * box's top face as a wire.
 *
 * The controls keep the interim form (`join: false`). With its record
 * dropped, the imprint joins the sheet where it lies along the upright
 * (step 2a, 2026-10-15), so the box is left as the joined fin leaves it.
 * Moved off the edge, the same sheet's top edge is imprinted on the top
 * face as for any open face.
 */
import { beforeAll, describe, expect, it } from 'vitest';
import { Vector3 } from '../math/linear';
import { HalfEdgeMesh, type Face } from './HalfEdgeMesh';
import { addOrientedCuboidShell } from './CuboidBuilder';
import { computeEulerPoincareCounts, validateMesh } from './MeshValidator';
import { sketchDrawSegmentReport } from '../arrangement/ArrangementFaceSync';
import { edgeStoresRadialRing } from './RadialRingCore';
import { resolveDrawVertex } from '../controller/DrawCommit';
import { commitImprintImplOrNull, loadCommitImprint } from './CommitImprintCore';

interface Frame { o: Vector3; u: Vector3; v: Vector3; n: Vector3; s: number }

function tilted(o: Vector3, uDir: Vector3, w: Vector3, s: number): Frame {
    const u = uDir.clone().normalize();
    const n = u.clone().cross(w).normalize();
    const v = n.clone().cross(u).normalize();
    return { o, u, v, n, s };
}

const FRAMES: Record<string, Frame> = {
    'axis-aligned': { o: new Vector3(), u: new Vector3(1, 0, 0), v: new Vector3(0, 1, 0), n: new Vector3(0, 0, 1), s: 1 },
    'rotated, tilted, off-origin': tilted(new Vector3(7, -3, 2), new Vector3(0.62, 0.71, 0.33), new Vector3(-0.4, 0.2, 0.9), 1),
    'building scale, tilted, off-origin': tilted(new Vector3(1375, -622.5, 417.5), new Vector3(0.3, -0.8, 0.2), new Vector3(0.5, 0.3, 0.8), 30),
};

const at = (f: Frame, x: number, y: number, z: number): Vector3 =>
    f.o.clone().addScaledVector(f.u, x * f.s).addScaledVector(f.v, y * f.s).addScaledVector(f.n, z * f.s);

const RULES = { checkCoplanarFold: true, checkLoopMembership: true, checkFaceLiveness: true, checkPlanarFlatness: true } as const;

beforeAll(async () => { await loadCommitImprint(); }, 60_000);

/**
 * A box [0, 2]³ and a fin on its upright x = y = 2 from z = 0.5 to 2,
 * leaning `deg` into the box (its top edge in the top face), drawn as the
 * Line tool draws it: joined onto the upright (ADR-110 phase 4), or with
 * `join: false` the interim separate sheet. Returns the mesh, the box's
 * face ids and the fin.
 */
function finIntoBox(f: Frame, deg: number, join = true): { mesh: HalfEdgeMesh; boxFaces: Set<string>; sheet: Face } {
    const mesh = new HalfEdgeMesh();
    addOrientedCuboidShell(mesh, [at(f, 0, 0, 0), at(f, 2, 0, 0), at(f, 2, 2, 0), at(f, 0, 2, 0)], 2 * f.s);
    const boxFaces = new Set(mesh.faces.keys());
    const t = (deg * Math.PI) / 180;
    const dx = 1.2 * Math.sin(t);
    const dy = -1.2 * Math.cos(t);
    const c = [at(f, 2, 2, 0.5), at(f, 2, 2, 2), at(f, 2 + dx, 2 + dy, 2), at(f, 2 + dx, 2 + dy, 0.5)];
    for (let i = 0; i < 4; i++) {
        const a = resolveDrawVertex(mesh, c[i]);
        const b = resolveDrawVertex(mesh, c[(i + 1) % 4]);
        if (a !== b) sketchDrawSegmentReport(mesh, a, b, { join });
    }
    const sheets = [...mesh.faces.values()].filter((x) => !boxFaces.has(x.id));
    expect(sheets).toHaveLength(1);
    return { mesh, boxFaces, sheet: sheets[0] };
}

/** The box's faces as saved records. */
function boxRecords(mesh: HalfEdgeMesh, boxFaces: Set<string>): string {
    const json = mesh.toJSON();
    const loops = [...boxFaces].map((id) => {
        const f = mesh.faces.get(id);
        return f ? mesh.getFaceHalfEdges(f, 'outer').map((h) => h.id).join(' ') : `missing ${id}`;
    });
    return JSON.stringify([json.faces.filter((r: { id: string }) => boxFaces.has(r.id)), loops]);
}

function imprintSheet(mesh: HalfEdgeMesh, sheet: Face) {
    const impl = commitImprintImplOrNull();
    expect(impl).not.toBeNull();
    const subject = { faceIds: [sheet.id], halfEdgeIds: mesh.getFaceHalfEdges(sheet).map((h) => h.id) };
    return { candidates: impl!.hasCandidates(mesh, subject), report: impl!.imprintCommitted(mesh, subject) };
}

describe('the imprint on commit leaves the solid a fin stands on untouched (ADR-110 phase 4)', () => {
    for (const [name, frame] of Object.entries(FRAMES)) {
        describe(name, () => {
            for (const deg of [-20, -60]) {
                it(`a fin ${-deg}° into the box, joined onto the upright: the box is not imprinted`, () => {
                    const { mesh, boxFaces, sheet } = finIntoBox(frame, deg);
                    expect(mesh.getFaceHalfEdges(sheet).some((h) => edgeStoresRadialRing(h))).toBe(true);
                    expect(mesh.getFaceHalfEdges(sheet).some((h) => h.attachedToEdgeId)).toBe(false);
                    const before = boxRecords(mesh, boxFaces);
                    const counts = computeEulerPoincareCounts(mesh);
                    const { report } = imprintSheet(mesh, sheet);
                    expect(report).toMatchObject({ pierces: 0, cutFaces: 0, notes: [] });
                    expect(computeEulerPoincareCounts(mesh)).toEqual(counts);
                    expect(boxRecords(mesh, boxFaces)).toBe(before);
                    expect(validateMesh(mesh, '+1', RULES)).toEqual([]);
                });

            }

            for (const deg of [-20, -60]) {
                it(`an interim sheet ${-deg}° into the box with its record dropped is joined where it lies along the upright, and the box is left as the joined fin leaves it`, () => {
                    const { mesh, boxFaces, sheet } = finIntoBox(frame, deg, false);
                    for (const h of mesh.getFaceHalfEdges(sheet)) {
                        delete h.attachedToEdgeId;
                        if (h.twin) delete h.twin.attachedToEdgeId;
                    }
                    const { candidates, report } = imprintSheet(mesh, sheet);
                    expect(candidates).toBe(true);
                    // ADR-110 phase 4 — the sheet's edge along the upright
                    // becomes a use of it (step 2a), so the top face meets
                    // the sheet at the box's corner and is not cut along
                    // its top edge, which stops inside it.
                    expect(report).toMatchObject({ pierces: 0, cutFaces: 0, notes: [], joins: 1 });
                    expect(mesh.getFaceHalfEdges(sheet).some((h) => edgeStoresRadialRing(h))).toBe(true);
                    // The box faces are as the drawn, joined fin leaves them:
                    // the upright split where the fin's foot stands, nothing else.
                    expect(mesh.faces.size).toBe(boxFaces.size + 1);
                    const joined = finIntoBox(frame, deg);
                    expect(computeEulerPoincareCounts(mesh)).toEqual(computeEulerPoincareCounts(joined.mesh));
                    expect(validateMesh(mesh, '+1', { ...RULES, checkRadialRing: true, checkComplexCounts: true })).toEqual([]);
                });
            }

            it('an interim sheet moved off the edge it records is imprinted as any open face', () => {
                const { mesh, sheet } = finIntoBox(frame, -60, false);
                // Slide the sheet out of the box along the top face's
                // plane: its upright leaves the box's edge, so the record
                // no longer coincides, and its top edge crosses the top
                // face's outline. (Slid inward, the top edge would lie
                // wholly inside the top face and meet it nowhere else: such
                // an edge is left as it lies, and nothing is imprinted.)
                const d = frame.u.clone().add(frame.v).multiplyScalar(0.3 * frame.s);
                for (const v of mesh.getFaceVertices(sheet)) v.position.add(d);
                const before = computeEulerPoincareCounts(mesh);
                const { candidates, report } = imprintSheet(mesh, sheet);
                expect(candidates).toBe(true);
                expect(report.cutFaces).toBeGreaterThan(0);
                expect(computeEulerPoincareCounts(mesh).E).toBeGreaterThan(before.E);
                expect(validateMesh(mesh, '+1', RULES)).toEqual([]);
            });
        });
    }
});
