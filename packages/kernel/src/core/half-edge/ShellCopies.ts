/**
 * Faces with a copy in their own shell: two faces of one connected piece
 * whose corners lie at the same places, the case validator rule 36b reads.
 * Two sheets lying on each other stay in two shells (ADR-108 D3: a sheet
 * moved onto another, an ellipse drawn across a rectangle, each takes the
 * other's outline). A later commit that joins them into one shell (a
 * rectangle drawn across both, tool soak seed 4, 2026-11-29) leaves the
 * overlap there twice; the commit imprint reads the faces this returns
 * and joins each copy onto the face it lies on, as it joins its own.
 * @internal
 */
import type { Face, HalfEdgeMesh } from './HalfEdgeMesh';

/**
 * The open faces, without holes, in the shells of `seeds` that have a
 * copy in the same shell: the same number of corners, the same centroid
 * of corners to within `tol` (a cell of a grid that size; a copy lies on
 * its face to rounding, so a pair split by a cell wall is read through
 * the eight cells round it).
 * @internal
 */
export function facesWithCopyInShell(mesh: HalfEdgeMesh, seeds: Iterable<Face>, tol: number): Face[] {
    const seen = new Set<string>();
    const out: Face[] = [];
    const cell = Math.max(tol, Number.MIN_VALUE) * 4;
    for (const s of seeds) {
        if (mesh.faces.get(s.id) !== s || seen.has(s.id)) continue;
        const grid = new Map<string, Face[]>();
        const keyed: Array<{ f: Face; n: number; c: [number, number, number] }> = [];
        for (const id of mesh.getConnectedComponent(s.id)) {
            const f = mesh.faces.get(id);
            if (!f || seen.has(id)) continue;
            seen.add(id);
            if (f.innerLoops.length > 0) continue;
            const vs = mesh.getFaceVertices(f);
            if (vs.length === 0) continue;
            const c: [number, number, number] = [0, 0, 0];
            for (const v of vs) { c[0] += v.position.x; c[1] += v.position.y; c[2] += v.position.z; }
            const at = c.map((x) => Math.floor(x / vs.length / cell)) as [number, number, number];
            keyed.push({ f, n: vs.length, c: at });
            const k = `${vs.length}|${at.join(',')}`;
            const list = grid.get(k);
            if (list) list.push(f); else grid.set(k, [f]);
        }
        const copied = new Set<Face>();
        for (const { f, n, c } of keyed) {
            for (let dx = -1; dx <= 1; dx++) for (let dy = -1; dy <= 1; dy++) for (let dz = -1; dz <= 1; dz++) {
                for (const g of grid.get(`${n}|${c[0] + dx},${c[1] + dy},${c[2] + dz}`) ?? []) {
                    if (g !== f) { copied.add(f); copied.add(g); }
                }
            }
        }
        out.push(...copied);
    }
    return out;
}
