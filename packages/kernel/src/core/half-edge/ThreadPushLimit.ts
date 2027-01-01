/**
 * How far the side of a screw thread can be pushed (decision 2027-01-01,
 * kernel issue (#948)): pulled out, until the groove beside it is full;
 * pushed in, until the ridge behind it is gone. Farther there is nothing
 * left to fill or cut before the side runs into its own next turn, so the
 * push has a stop there.
 *
 * Read by rays along the push from points of the side. One that meets the
 * side again is between two turns; what it meets first is the far side of
 * the groove (or of the ridge), and the widest such gap is the stop. The
 * gap is widest along an edge of the side, where a ray would graze the
 * crest, so it is carried out to the edge from two points beside it.
 */
import type { Vector3 } from '../math/linear';
import { cachedFaceModel } from '../math/FaceModelCache';
import { faceModel, intersectCurveFace } from '../math/CurveSurfaceIntersection';
import { holdingFaceModels } from '../math/FaceModelHold';
import { pieceBox, piecePoint, regionContains } from '../math/FaceTrimRegion';
import { TOLERANCES } from '../math/KernelTolerances';
import type { Face, HalfEdgeMesh } from './HalfEdgeMesh';
import { shiftDirection } from './FreeformShift';

/** Points tried across the side's `(u, v)` box, each way: the long way round the screw, and across it. */
const TRIED_ALONG = 16, TRIED_ACROSS = 4;
/** Points read along a piece of the side's outline that has no bounds of its own. */
const PIECE_POINTS = 8;
/** Rays that must lie between two turns. */
const BETWEEN = 3;
/** Halvings that find the side's edge from a point inside it. */
const EDGE_HALVINGS = 40;
/** How far inside the edge the gap is read, as a share of the way to it: there and at half of it. */
const BESIDE_EDGE = 1 / 1024;

/**
 * The farthest that freeform `face` goes along `facing` (its own facing
 * direction, or against it) before the groove it is pushed across is full,
 * or the ridge it is pushed into is gone: a length, or `null` when `face`
 * is no side of a thread (its rays do not meet it again), or a gap cannot
 * be read. `null` too for a push of `asked` that stops short of it, read
 * off the first gap found wider than that. Only faces of `solid`, the ids
 * of the face's own closed shell, end a gap: a nut on the thread does not.
 * @internal
 */
export function threadPushLimit(mesh: HalfEdgeMesh, face: Face, facing: Vector3, solid: () => ReadonlySet<string> | undefined, asked = Infinity): number | null {
    if (face.surface.kind !== 'trimmed-patch' || !(facing.lengthSq() > 0)) return null;
    const direction = shiftDirection(mesh, face, facing).normalize(), opts = { faces: mesh.faces };
    return holdingFaceModels(() => {
        const m = cachedFaceModel(face, opts, faceModel);
        if (typeof m === 'string' || !m.surf || m.region.outer?.kind !== 'path') return null;
        const { surf, region } = m, near = TOLERANCES.solidClassifyRel * surf.scale;
        let u0 = Infinity, u1 = -Infinity, v0 = Infinity, v1 = -Infinity;
        for (const piece of region.outer!.kind === 'path' ? region.outer!.pieces : []) {
            // A piece with no bounds (a march's) is read at points along it.
            const box = pieceBox(piece);
            const at = box ? [[box.x0, box.y0], [box.x1, box.y1]] : Array.from({ length: PIECE_POINTS }, (_, k) => piecePoint(piece, k / PIECE_POINTS));
            for (const [u, v] of at) { u0 = Math.min(u0, u); u1 = Math.max(u1, u); v0 = Math.min(v0, v); v1 = Math.max(v1, v); }
        }
        /** Where the ray from `(u, v)` first meets `on`, or `null` where it does not, or cannot be read. */
        const meets = (u: number, v: number, on: Face, within: number): number | null => {
            const a = surf.point(u, v);
            const ray = within < Infinity ? { type: 'line' as const, start: a, end: a.clone().addScaledVector(direction, within) } : { type: 'ray' as const, origin: a, direction };
            const hit = intersectCurveFace(ray, on, opts);
            if (hit.kind === 'refused' || !hit.certified) return null;
            const ts = hit.points.filter((p) => p.inside && !p.tangent).map((p) => a.distanceTo(p.point)).filter((t) => t > near && t < within);
            return ts.length > 0 ? Math.min(...ts) : null;
        };
        let own: ReadonlySet<string> | undefined;
        const gap = (u: number, v: number): { width: number; far: Face } | null => {
            const turn = meets(u, v, face, Infinity);
            if (turn === null) return null;
            let width = turn, far = face;
            own ??= solid() ?? new Set(mesh.faces.keys());
            for (const f of mesh.faces.values()) {
                const t = f === face || !own.has(f.id) ? null : meets(u, v, f, width);
                if (t !== null) { width = t; far = f; }
            }
            return far === face ? null : { width, far };
        };
        const [nu, nv] = u1 - u0 >= v1 - v0 ? [TRIED_ALONG, TRIED_ACROSS] : [TRIED_ACROSS, TRIED_ALONG];
        let between = 0, best: { u: number; v: number; width: number; far: Face } | null = null;
        for (let j = 0; j < nv; j++) for (let i = 0; i < nu; i++) {
            const u = u0 + ((i + 0.5) / nu) * (u1 - u0), v = v0 + ((j + 0.5) / nv) * (v1 - v0);
            const g = regionContains(region, u, v) ? gap(u, v) : null;
            if (!g) continue;
            if (g.width >= asked) return null;
            between++;
            if (!best || g.width > best.width) best = { u, v, ...g };
        }
        if (!best || between < BETWEEN) return null;
        let widest = best.width;
        const from = best;
        for (const [du, dv] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) {
            // The edge of the side this way: inside at `lo`, outside at `hi`.
            const span = du !== 0 ? (du > 0 ? u1 - from.u : from.u - u0) : dv > 0 ? v1 - from.v : from.v - v0;
            let lo = 0, hi = span;
            for (let k = 0; k < EDGE_HALVINGS; k++) {
                const mid = (lo + hi) / 2;
                if (regionContains(region, from.u + du * mid, from.v + dv * mid)) lo = mid; else hi = mid;
            }
            const at = (inset: number) => meets(from.u + du * lo * (1 - inset), from.v + dv * lo * (1 - inset), from.far, Infinity);
            const a = at(BESIDE_EDGE), b = at(BESIDE_EDGE / 2);
            if (a !== null && b !== null) widest = Math.max(widest, 2 * b - a);
        }
        return widest < asked ? widest : null;
    });
}
