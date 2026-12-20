/**
 * Decision 2026-10-21 ("Relative 1e-3"): the composer cuts each curve
 * and surface at 1e-3 of its own size, so a sphere, a cylinder and a torus
 * convert to the same triangle count at 1e-3×, 1× and 1e3×, the soup at
 * 1e3× is 1e3 × the soup at 1× (similarity), and a 1.5 mm hole is a
 * circle, not a square.
 */
import { beforeAll, describe, expect, it } from 'vitest';
import { cylinder, sphere, torus } from './RevolvedSolids.testutil';
import { loadDevelopedArcEvaluator } from './DevelopedArcCore';
import { loadHostPatchImpl } from './HostPatchCore';
import { halfEdgeToMeshGL } from './MeshGLConverter';
import { validateMesh } from './MeshValidator';
import type { HalfEdgeMesh } from './HalfEdgeMesh';

beforeAll(async () => {
    await loadDevelopedArcEvaluator();
    await loadHostPatchImpl();
});

const SCALES = [1e-3, 1, 1e3] as const;
const SOLIDS: Record<string, (s: number) => HalfEdgeMesh> = {
    sphere: (s) => sphere(s),
    cylinder: (s) => cylinder(s, 2 * s),
    torus: (s) => torus(s, 0.3 * s),
};

describe('composer tessellation is similar under scaling', () => {
    for (const [name, make] of Object.entries(SOLIDS)) {
        it(`${name}: same triangle count, scaled positions, clean at every scale`, () => {
            const soups = SCALES.map((s) => {
                const mesh = make(s);
                expect(validateMesh(mesh, '+1', { expectClosed: true })).toEqual([]);
                return halfEdgeToMeshGL(mesh, 0);
            });
            const tris = soups.map((m) => m.triVerts.length / 3);
            expect(tris[0]).toBe(tris[1]);
            expect(tris[2]).toBe(tris[1]);
            // Similar: the 1e3× soup is the 1× soup scaled, to float32.
            const [, unit, big] = soups;
            expect(big.vertProperties.length).toBe(unit.vertProperties.length);
            const stride = unit.numProp ?? 3;
            let worst = 0;
            for (let i = 0; i < unit.vertProperties.length; i += stride) {
                for (let k = 0; k < 3; k++) {
                    worst = Math.max(worst, Math.abs(big.vertProperties[i + k] / 1e3 - unit.vertProperties[i + k]));
                }
            }
            expect(worst).toBeLessThan(1e-5);
        });
    }

    it('a 1.5 mm hole is a circle: its rim has as many samples as a 1 m one', () => {
        const rim = (r: number): number => {
            const soup = halfEdgeToMeshGL(cylinder(r, 2e-2 * r / 1.5e-3), 0);
            const p = soup.vertProperties;
            const stride = soup.numProp ?? 3;
            let n = 0;
            for (let i = 0; i < p.length; i += stride) {
                if (Math.abs(p[i + 2]) < 1e-9 * r && Math.abs(Math.hypot(p[i], p[i + 1]) - r) < 1e-4 * r) n++;
            }
            return n;
        };
        const hole = rim(1.5e-3);
        expect(hole).toBeGreaterThanOrEqual(32);
        expect(hole).toBe(rim(1));
    });
});
