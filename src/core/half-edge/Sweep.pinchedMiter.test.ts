/**
 * A circle swept round a corner sharper than the segment before it can
 * take (fuzz run 3): the miter's inner side reaches back past that
 * segment's start, so two of its walls pinch where their rulings turn
 * round, and their corner quads cross themselves. The solid is still one
 * embedded shell of volume `πr²·L` (miters balance). The strip sampler
 * read each wall's winding off the corner quad's Newell normal and wound
 * one of them inside out; it now winds every strip as its loop runs.
 */
import { beforeAll, describe, expect, it } from 'vitest';
import { Vector3 } from '../math/linear';
import { HalfEdgeMesh, type HalfEdge } from './HalfEdgeMesh';
import { computeSignedVolume, validateMesh } from './MeshValidator';
import { sweepProfileAlongPath } from './Sweep';
import { halfEdgeToMeshGL, type MeshGLGridReport } from './MeshGLConverter';
import { computeFaceMoments } from './FaceArea';
import { M_Q } from './SurfaceMoments';
import { cornerBoxCenter } from './ShellVolume';
import { loadDevelopedArcEvaluator } from './DevelopedArcCore';
import { loadHostPatchImpl } from './HostPatchCore';
import { developabilityCertificate, isPaperCertificate } from '../analysis/DevelopabilityCertificate';

beforeAll(async () => {
    await loadDevelopedArcEvaluator();
    await loadHostPatchImpl();
});

const R = 0.5;
/** The fuzz replay's path: 0.5 along −x, then a 132° turn back. */
const PATH = [new Vector3(0, 0, 1), new Vector3(-0.5, 0, 1), new Vector3(0.5, -0.5, 2), new Vector3(0.5, -2, 1.5)];

function sweptTube(): HalfEdgeMesh {
    const mesh = new HalfEdgeMesh();
    const profile = mesh.makeCircleEdge(new Vector3(0, 0, 0), R, new Vector3(0, 0, 1)).face;
    const wire = new HalfEdgeMesh();
    const verts = PATH.map((p) => wire.addVertex(p.clone()));
    const path: HalfEdge[] = [];
    for (let i = 0; i + 1 < verts.length; i++) {
        const he = wire.makeFaceEdge(verts[i], verts[i + 1], true);
        path.push(he.vertex === verts[i + 1] ? he : he.twin!);
    }
    // As the app sweeps (`pathSweep.ts`): a path tighter than the profile is kept, its crossings checked on commit.
    sweepProfileAlongPath(mesh, profile, path, { tightPath: 'keep' });
    return mesh;
}

/** Each face's flux `⅓ ∬ (p − o)·dA⃗` over its soup triangles (float64 positions), about `o`. */
function soupFluxByFace(mesh: HalfEdgeMesh, o: Vector3): Map<string, number> {
    const ids = [...mesh.faces.keys()];
    const report: MeshGLGridReport = { gridFaceIds: new Set() };
    const g = halfEdgeToMeshGL(mesh, 0, undefined, new Map(ids.map((id, i) => [id, i])), report);
    const P = report.positions!;
    const out = new Map<string, number>();
    const t = g.triVerts;
    for (let i = 0; i < t.length; i += 3) {
        const [a, b, c] = [t[i], t[i + 1], t[i + 2]].map((k) => new Vector3(P[3 * k], P[3 * k + 1], P[3 * k + 2]).sub(o));
        const id = ids[g.faceID![i / 3]];
        out.set(id, (out.get(id) ?? 0) + a.dot(b.clone().cross(c)) / 6);
    }
    return out;
}

describe('sweep round a corner that pinches the walls before it', () => {
    it('is a closed shell of volume πr²·L whose walls pinch', () => {
        const mesh = sweptTube();
        expect(validateMesh(mesh, '+1', { expectClosed: true })).toEqual([]);
        let L = 0;
        for (let i = 1; i < PATH.length; i++) L += PATH[i].distanceTo(PATH[i - 1]);
        expect(computeSignedVolume(mesh) / (Math.PI * R * R * L) - 1).toBeCloseTo(0, 9);
        // The first corner's miter lies behind the start cap on its inner side.
        const startX = Math.max(...[...mesh.vertices.values()].map((v) => v.position.x));
        expect(startX).toBeGreaterThan(0.5);
    });

    it('is paper: a pinched wall is still a general cylinder, its rulings all along the run', () => {
        const mesh = sweptTube();
        const certificates = [...mesh.faces.values()].map((f) => developabilityCertificate(mesh, f));
        expect(certificates.filter((c) => !isPaperCertificate(c))).toEqual([]);
    });

    it('tessellates every face with the flux of its own surface: no wall inside out', () => {
        const mesh = sweptTube();
        const o = cornerBoxCenter(mesh);
        const soup = soupFluxByFace(mesh, o);
        let total = 0;
        for (const face of mesh.faces.values()) {
            const exact = computeFaceMoments(mesh, face, o)[M_Q] / 3;
            // Within the render sag of the face's own flux, and never its negative.
            expect(Math.abs((soup.get(face.id) ?? 0) - exact)).toBeLessThan(1e-2 * Math.abs(exact) + 1e-9);
            total += soup.get(face.id) ?? 0;
        }
        expect(Math.abs(total / computeSignedVolume(mesh) - 1)).toBeLessThan(5e-3);
    });
});
