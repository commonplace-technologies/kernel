/**
 * A circle drawn on the ground round a solid whose foot carries two flat
 * fins (triangles lying on the ground, each on an edge of the foot). The
 * imprint on commit cuts the disc along everything it encloses; the pieces
 * over the solid's foot are joined onto it at once, which puts the disc in
 * the solid's shell, and the pieces over the fins must then go too: two
 * coincident faces in one shell are refused (validator rule 36). Fuzz tool
 * soak seed 33 (a host application's nightly): the model before the circle is the
 * fixture, from the tools' gestures.
 */
import fs from 'node:fs';
import { beforeAll, describe, expect, it } from 'vitest';
import { meshVerbContext } from '../commands/MeshHistory';
import { drawCircle } from '../verbs/circleVerb';
import { activeMesh } from '../verbs/VerbCore';
import { HalfEdgeMesh } from './HalfEdgeMesh';
import { validateMesh } from './MeshValidator';
import { loadCoincidentFaces } from './CoincidentFacesCore';
import { loadKernel } from '../kernelLoad';

beforeAll(async () => {
    await loadKernel();
    await loadCoincidentFaces();
}, 60_000);

describe('a circle round a solid with flat fins on its foot', () => {
    it('keeps the fins and no copy of them', async () => {
        const json = JSON.parse(fs.readFileSync(new URL('./CircleRoundFins.fixture.json', import.meta.url), 'utf8'));
        const mesh = new HalfEdgeMesh();
        mesh.fromJSON(json);
        const fins = [...mesh.faces.values()].filter((f) => mesh.getFaceHalfEdges(f).length === 3
            && mesh.getFaceVertices(f).some((v) => v.position.y < 2.5 - 1e-6 || v.position.x > 1e-6)).map((f) => f.id);
        expect(fins).toHaveLength(2);
        const ctx = meshVerbContext(mesh);
        const out = await drawCircle(ctx, { center: [4.5, -3.5, 0], radius: 16.130109837237608, normal: [0, 0, 1] });
        expect(out.error).toBeUndefined();
        const after = activeMesh(ctx);
        expect(validateMesh(after)).toEqual([]);
        for (const id of fins) expect(after.faces.has(id)).toBe(true);
    });
});
