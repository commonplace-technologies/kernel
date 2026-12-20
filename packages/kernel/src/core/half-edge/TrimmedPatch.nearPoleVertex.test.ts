/**
 * A sphere patch whose corner vertex lies a hair beside its pole is still
 * measured whole. OpenCASCADE's Boolean test `bopcut_simple/ZI4`: a
 * cylinder (radius 4, height 8) less a sphere (radius 2) centered on its
 * top, the sphere turned so its poles lie in the top plane. The sphere
 * comes in as eight rational Bézier octants; the four the cut keeps meet
 * the top at their poles, and the cut leaves each pole vertex about
 * `3.5e-9` beside its pole (inside the solid's resolution, `1e-9` of its
 * diagonal, but past `1e-9` of the octant's own scale). The pole was
 * found only within that smaller distance, so the vertex was read at the
 * `u` of the edge before it, the collapsed side was not opened, and the
 * region lost a corner of the unit square: each octant measured
 * `6.282032` for `2π`, and the solid's area and volume were `1.5e-5` and
 * `8e-6` off. The fixture is the kernel's own result of that cut.
 */
import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { HalfEdgeMesh } from './HalfEdgeMesh';
import { meshFromJSON } from './HalfEdgeMeshIO';
import { computeMassProperties } from './MassProperties';
import { loadDevelopedArcEvaluator } from './DevelopedArcCore';

const FIXTURE = join(__dirname, '..', '..', '..', '..', '..', 'test-models', 'kernel', 'cylinder-minus-sphere-pole-vertex.json');

describe('a sphere patch with a vertex beside its pole', () => {
    it('measures the whole octant, and the cut solid exactly', async () => {
        await loadDevelopedArcEvaluator();
        const mesh = new HalfEdgeMesh();
        meshFromJSON(mesh, JSON.parse(readFileSync(FIXTURE, 'utf8')));
        const octants = [...mesh.faces.values()].filter((f) => f.surface.kind === 'rational-bezier-bicubic-patch');
        expect(octants).toHaveLength(4);
        for (const f of octants) {
            expect(computeMassProperties(mesh, { faceIds: [f.id] }).area).toBeCloseTo(2 * Math.PI, 9);
        }
        const all = computeMassProperties(mesh);
        // 2π·4·8 + 16π (bottom) + 12π (top less the hole) + 8π (the dimple).
        expect(Math.abs(all.area / (100 * Math.PI) - 1)).toBeLessThan(1e-9);
        // 128π less a half ball of radius 2.
        expect(Math.abs(all.volume! / (128 * Math.PI - (16 * Math.PI) / 3) - 1)).toBeLessThan(1e-9);
    });
});
