/**
 * manifold-3d as an independent oracle on `halfEdgeToMeshGL`'s soup.
 *
 * The converter's job is a soup manifold-3d accepts as the solid the mesh
 * is: closed, every triangle wound with its face, the same volume. These
 * helpers read a mesh's soup straight into a `Manifold` (no composer: the
 * composer is the host's, and the kernel's tests do not use it) and
 * report what manifold-3d saw, so a converter test can assert the soup is
 * the solid without composing anything.
 */
import Module from 'manifold-3d';
import type { HalfEdgeMesh } from './HalfEdgeMesh';
import { halfEdgeToMeshGL, loadSoupRepair, type MeshGLSoup } from './MeshGLConverter';
import { meshDifference, meshUnion } from '../bsp/MeshBoolean';
import { computeSignedVolume } from './MeshValidator';
import { expect } from 'vitest';

// manifold-3d ships no usable types for its module object.
// eslint-disable-next-line @typescript-eslint/no-explicit-any
let wasm: any = null;

/**
 * Load manifold-3d and the converter's soup repair (call in `beforeAll`).
 * @internal
 */
export async function loadManifoldOracle(): Promise<void> {
    if (wasm) return;
    const [mod] = await Promise.all([Module(), loadSoupRepair()]);
    mod.setup();
    wasm = mod;
}

/**
 * What manifold-3d made of a soup.
 * @internal
 */
export interface ManifoldReading {
    /** manifold-3d's status: 'NoError' when it accepted the soup as a closed 2-manifold. */
    readonly status: string;
    /** Its volume (0 when refused). */
    readonly volume: number;
    /** Its connected components (`decompose()`), 0 when refused. */
    readonly components: number;
    /** Its genus (handles), summed over components. */
    readonly genus: number;
}

/**
 * Read a soup into manifold-3d.
 * @internal
 */
export function readSoup(soup: MeshGLSoup): ManifoldReading {
    if (!wasm) throw new Error('readSoup: call loadManifoldOracle() first');
    const { Manifold, Mesh } = wasm;
    const mesh = new Mesh({ numProp: 3, vertProperties: soup.vertProperties, triVerts: soup.triVerts });
    mesh.merge();
    const m = new Manifold(mesh);
    try {
        const status = String(m.status());
        if (m.isEmpty()) return { status, volume: 0, components: 0, genus: 0 };
        const parts = m.decompose();
        const reading = { status, volume: m.volume(), components: parts.length, genus: m.genus() };
        for (const p of parts) p.delete();
        return reading;
    } finally {
        m.delete();
    }
}

/**
 * Read a mesh's whole soup (`halfEdgeToMeshGL(mesh, 0)`) into manifold-3d.
 * @internal
 */
export function readMesh(mesh: HalfEdgeMesh): ManifoldReading {
    return readSoup(halfEdgeToMeshGL(mesh, 0));
}

// Fixtures by the kernel's exact Boolean (call `loadExactBooleanEngine` in
// `beforeAll`). A refusal throws, so a test never runs on a fixture that
// was not built.

/**
 * The union of `meshes`, by the kernel's exact Boolean.
 * @internal
 */
export function unionOf(meshes: readonly HalfEdgeMesh[]): HalfEdgeMesh {
    let acc = meshes[0];
    for (const m of meshes.slice(1)) {
        const r = meshUnion(acc, m, { exactFirst: true });
        if (!r.ok) throw new Error(`unionOf: the Boolean refused (${r.reason})`);
        acc = r.mesh;
    }
    return acc;
}

/**
 * `host` less each of `cutters`, by the kernel's exact Boolean.
 * @internal
 */
export function differenceOf(host: HalfEdgeMesh, cutters: readonly HalfEdgeMesh[]): HalfEdgeMesh {
    let acc = host;
    for (const c of cutters) {
        const r = meshDifference(acc, c, { exactFirst: true });
        if (!r.ok) throw new Error(`differenceOf: the Boolean refused (${r.reason})`);
        acc = r.mesh;
    }
    return acc;
}

/**
 * The signed volume of a soup's triangles (positive when they face outward).
 * @internal
 */
export function soupVolume(soup: MeshGLSoup): number {
    const P = soup.vertProperties, T = soup.triVerts, n = soup.numProp;
    let v = 0;
    for (let k = 0; k < T.length; k += 3) {
        const a = T[k] * n, b = T[k + 1] * n, c = T[k + 2] * n;
        v += P[a] * (P[b + 1] * P[c + 2] - P[b + 2] * P[c + 1])
            - P[a + 1] * (P[b] * P[c + 2] - P[b + 2] * P[c])
            + P[a + 2] * (P[b] * P[c + 1] - P[b + 1] * P[c]);
    }
    return v / 6;
}

/**
 * Assert manifold-3d reads a closed mesh's soup as a solid: accepted
 * (status 'NoError'), facing outward, with the soup's own volume. On a
 * mesh of flat faces only, that is also the mesh's volume.
 * @internal
 */
export function expectReadsAsSolid(mesh: HalfEdgeMesh): ManifoldReading {
    const soup = halfEdgeToMeshGL(mesh, 0);
    const read = readSoup(soup);
    expect(read.status).toBe('NoError');
    const v = soupVolume(soup);
    expect(v).toBeGreaterThan(0);
    expect(Math.abs(read.volume - v)).toBeLessThan(1e-5 * Math.max(1, v));
    if ([...mesh.faces.values()].every((f) => f.surface.kind === 'planar')) {
        expect(Math.abs(read.volume - computeSignedVolume(mesh))).toBeLessThan(1e-5 * Math.max(1, v));
    }
    return read;
}
