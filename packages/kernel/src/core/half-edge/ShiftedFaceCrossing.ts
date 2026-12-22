/**
 * Whether a face shifted rigidly (`FreeformShift`) runs through the rest of
 * its solid: the moved face or a wall the shift made passes through a face
 * that was there before (a thread's flank pushed along its axis past the
 * next turn, or out through the part's end plane: ABC 00067941, 00069097,
 * 0007-00072291). The shell then bounds no one volume, and no validator
 * rule reads curved faces passing through each other. Read off the faces'
 * fills: an edge of a fill triangle of a face the shift made that passes
 * through a fill triangle of a face it kept, both well inside, a uniform
 * grid over the kept triangles' boxes finding the pairs.
 * @module
 */
import { Vector3 } from '../math/linear';
import type { Face, HalfEdgeMesh } from './HalfEdgeMesh';
import { faceFillTriangles } from './FaceFillTriangles';
import { SHIFT_CROSSING_MARGIN } from '../math/tolerances/halfEdge';
import { flatFaceNormal } from './FaceRegion';
import { gridNormal, gridPoint, isGridSurface, projectToGrid, type GridSurfaceValue } from '../math/GridSurface';
import { toleranceContext } from '../ToleranceContext';
import * as libm from '../math/fdlibm';

/**
 * A sentence naming a face the shift made that passes through a face it
 * kept, or `null`. `before`: the mesh's face ids before the shift; `moved`:
 * the shifted face (it may keep its id).
 * @internal
 */
export function shiftedFaceCrossing(mesh: HalfEdgeMesh, before: ReadonlySet<string>, moved: Face): string | null {
    const made: Face[] = [], kept: Face[] = [];
    for (const f of mesh.faces.values()) (f === moved || !before.has(f.id) ? made : kept).push(f);
    // Faces that meet (at an edge or a corner) are not read against each
    // other: their fills along what they share differ by their chords.
    const corners = new Map<Face, Set<unknown>>();
    const cornersOf = (f: Face): Set<unknown> => {
        let c = corners.get(f);
        if (!c) corners.set(f, (c = new Set(mesh.getFaceVertices(f, 'all'))));
        return c;
    };
    const meet = (f: Face, g: Face): boolean => {
        const a = cornersOf(f);
        for (const v of cornersOf(g)) if (a.has(v)) return true;
        return false;
    };
    const keptTris: number[] = [];
    const keptFace: Face[] = [];
    for (const f of kept) {
        const t = faceFillTriangles(mesh, f);
        if (!t) continue;
        for (let i = 0; i + 8 < t.length; i += 9) {
            for (let k = 0; k < 9; k++) keptTris.push(t[i + k]);
            keptFace.push(f);
        }
    }
    const n = keptFace.length;
    if (n === 0) return null;
    const lo = new Vector3(Infinity, Infinity, Infinity), hi = new Vector3(-Infinity, -Infinity, -Infinity);
    const p = new Vector3();
    for (let i = 0; i < 3 * n; i++) {
        p.set(keptTris[3 * i], keptTris[3 * i + 1], keptTris[3 * i + 2]);
        lo.min(p);
        hi.max(p);
    }
    const cells = Math.max(1, Math.min(128, Math.round(libm.cbrt(n))));
    const size = Math.max(hi.x - lo.x, hi.y - lo.y, hi.z - lo.z) / cells || 1;
    const cell = (x: number, o: number) => Math.min(cells - 1, Math.max(0, Math.floor((x - o) / size)));
    const grid = new Map<number, number[]>();
    for (let i = 0; i < n; i++) {
        const b = triBox(keptTris, i);
        for (let x = cell(b[0], lo.x); x <= cell(b[3], lo.x); x++) {
            for (let y = cell(b[1], lo.y); y <= cell(b[4], lo.y); y++) {
                for (let z = cell(b[2], lo.z); z <= cell(b[5], lo.z); z++) {
                    const key = (x * cells + y) * cells + z;
                    const list = grid.get(key);
                    if (list) list.push(i); else grid.set(key, [i]);
                }
            }
        }
    }
    const a = new Vector3(), b = new Vector3();
    const sides = new Map<Face, ((p: Vector3) => number | null) | null>();
    const seen = new Set<number>();
    for (const f of made) {
        const t = faceFillTriangles(mesh, f);
        if (!t) continue;
        for (let i = 0; i + 8 < t.length; i += 9) {
            for (let e = 0; e < 3; e++) {
                const s = i + 3 * e, u = i + 3 * ((e + 1) % 3);
                a.set(t[s], t[s + 1], t[s + 2]);
                b.set(t[u], t[u + 1], t[u + 2]);
                seen.clear();
                const x0 = cell(Math.min(a.x, b.x), lo.x), x1 = cell(Math.max(a.x, b.x), lo.x);
                const y0 = cell(Math.min(a.y, b.y), lo.y), y1 = cell(Math.max(a.y, b.y), lo.y);
                const z0 = cell(Math.min(a.z, b.z), lo.z), z1 = cell(Math.max(a.z, b.z), lo.z);
                if (Math.max(a.x, b.x) < lo.x || Math.min(a.x, b.x) > hi.x || Math.max(a.y, b.y) < lo.y || Math.min(a.y, b.y) > hi.y || Math.max(a.z, b.z) < lo.z || Math.min(a.z, b.z) > hi.z) continue;
                for (let x = x0; x <= x1; x++) for (let y = y0; y <= y1; y++) for (let z = z0; z <= z1; z++) {
                    for (const j of grid.get((x * cells + y) * cells + z) ?? []) {
                        if (seen.has(j)) continue;
                        seen.add(j);
                        if (!segmentPierces(keptTris, j, a, b) || meet(f, keptFace[j])) continue;
                        if (onBothSides(mesh, keptFace[j], a, b, sides)) return `Face ${f.id} the shift made passes through face ${keptFace[j].id}`;
                    }
                }
            }
        }
    }
    return null;
}

/**
 * Whether `a` and `b`, the ends of a fill edge that passes through a fill
 * triangle of `face`, lie on either side of `face`'s exact surface by more
 * than the linear tolerance: two fills meeting at a slant cross each other
 * by their chords where the surfaces only come near (ABC 0007-00073035,
 * 1e-4 apart on 1.2 mm triangles). A face whose surface is not read here
 * is judged by its fill.
 */
function onBothSides(
    mesh: HalfEdgeMesh, face: Face, a: Vector3, b: Vector3, sides: Map<Face, ((p: Vector3) => number | null) | null>,
): boolean {
    let side = sides.get(face);
    if (side === undefined) sides.set(face, (side = signedDistanceTo(mesh, face)));
    if (!side) return true;
    const da = side(a), db = side(b);
    if (da === null || db === null) return true;
    const band = toleranceContext.linear;
    return (da > band && db < -band) || (da < -band && db > band);
}

/** The signed distance of a point from `face`'s surface (either sign may be the front), for a flat face or a grid surface; `null` for another. */
function signedDistanceTo(mesh: HalfEdgeMesh, face: Face): ((p: Vector3) => number | null) | null {
    const s = face.surface;
    const n = flatFaceNormal(mesh, face);
    if (n) {
        const o = mesh.getFaceVertices(face)[0]?.position;
        return o ? (p) => p.clone().sub(o).dot(n) : null;
    }
    const g: GridSurfaceValue | null = s.kind === 'trimmed-patch' ? s.patch : isGridSurface(s) ? s : null;
    if (!g) return null;
    return (p) => {
        const foot = projectToGrid(g, p);
        if (!Number.isFinite(foot.u) || !Number.isFinite(foot.v)) return null;
        const nrm = gridNormal(g, foot.u, foot.v);
        return nrm.lengthSq() > 0 ? p.clone().sub(gridPoint(g, foot.u, foot.v)).dot(nrm) : null;
    };
}

/** The box of triangle `i` of `t`: min x, y, z then max x, y, z. */
function triBox(t: readonly number[], i: number): number[] {
    const o = 9 * i;
    return [
        Math.min(t[o], t[o + 3], t[o + 6]), Math.min(t[o + 1], t[o + 4], t[o + 7]), Math.min(t[o + 2], t[o + 5], t[o + 8]),
        Math.max(t[o], t[o + 3], t[o + 6]), Math.max(t[o + 1], t[o + 4], t[o + 7]), Math.max(t[o + 2], t[o + 5], t[o + 8]),
    ];
}

const V0 = new Vector3(), E1 = new Vector3(), E2 = new Vector3(), D = new Vector3(), H = new Vector3(), S = new Vector3(), Q = new Vector3();

/**
 * Whether segment `a`–`b` passes through triangle `j` of `t` (Möller–Trumbore
 * ray–triangle intersection), well inside both: the crossing lies more than
 * {@link SHIFT_CROSSING_MARGIN} of the way in from each end of the segment
 * and from each side of the triangle (in barycentric terms), so a segment
 * along an edge the two faces share, or ending on the other face, is not read.
 */
function segmentPierces(t: readonly number[], j: number, a: Vector3, b: Vector3): boolean {
    const o = 9 * j;
    V0.set(t[o], t[o + 1], t[o + 2]);
    E1.set(t[o + 3], t[o + 4], t[o + 5]).sub(V0);
    E2.set(t[o + 6], t[o + 7], t[o + 8]).sub(V0);
    D.copy(b).sub(a);
    H.copy(D).cross(E2);
    const det = E1.dot(H);
    if (det === 0) return false;
    const inv = 1 / det;
    S.copy(a).sub(V0);
    const u = S.dot(H) * inv;
    if (u <= SHIFT_CROSSING_MARGIN || u >= 1 - SHIFT_CROSSING_MARGIN) return false;
    Q.copy(S).cross(E1);
    const v = D.dot(Q) * inv;
    if (v <= SHIFT_CROSSING_MARGIN || u + v >= 1 - SHIFT_CROSSING_MARGIN) return false;
    const s = E2.dot(Q) * inv;
    return s > SHIFT_CROSSING_MARGIN && s < 1 - SHIFT_CROSSING_MARGIN;
}
