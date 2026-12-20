/**
 * The JSON of the grid-kind face surfaces (tangent-developable, rational
 * bicubic patch, bicubic and general NURBS): the faces' own descriptors,
 * with no half-edge references and no rails.
 *
 * Its own module because both `FaceSurface.ts` (a face's surface) and
 * `EdgeCurve.ts` (a `patch-intersection` edge carries its grid surfaces by
 * value) read it, and `FaceSurface.ts` reads the edge curves' rail JSON:
 * kept in `FaceSurface.ts`, it made the two an import cycle (plan 132 W1).
 * @internal
 */
import { Vector3 } from '../math/linear';
import type { BezierCurve, RationalBezierCubic } from './EdgeCurve';
import type {
    FaceSurface,
    FaceSurfaceJSON,
    NurbsSurfaceBicubicFaceSurface,
    NurbsSurfaceBicubicFaceSurfaceJSON,
    NurbsSurfaceFaceSurface,
    NurbsSurfaceFaceSurfaceJSON,
    RationalBezierBicubicPatchFaceSurface,
    RationalBezierBicubicPatchFaceSurfaceJSON,
    TangentDevelopableDirectrixJSON,
    TangentDevelopableFaceSurface,
    TangentDevelopableFaceSurfaceJSON,
} from './FaceSurface';
import type { NurbsCurveCubic } from '../math/NurbsMath';

/**
 * A face surface of a grid kind: one whose descriptor is the surface itself.
 * @internal
 */
export type GridFaceSurface = TangentDevelopableFaceSurface | RationalBezierBicubicPatchFaceSurface | NurbsSurfaceBicubicFaceSurface;

/**
 * The JSON of a {@link GridFaceSurface}.
 * @internal
 */
export type GridFaceSurfaceJSON = TangentDevelopableFaceSurfaceJSON | RationalBezierBicubicPatchFaceSurfaceJSON | NurbsSurfaceBicubicFaceSurfaceJSON;

/**
 * Is this face surface of a grid kind?
 * @internal
 */
export function isGridSurface(s: FaceSurface): s is GridFaceSurface {
    return s.kind === 'tangent-developable' || s.kind === 'rational-bezier-bicubic-patch' || s.kind === 'nurbs-surface-bicubic';
}

/**
 * Legacy v1 (§7) JSON shape — bare 4-point Bezier control polygon
 * without a `type` tag. Accepted by `faceSurfaceFromJSON` for
 * backwards compatibility with files authored before §8 landed.
 * @internal
 */
export type LegacyTangentDevelopableFaceSurfaceJSON = {
    kind: 'tangent-developable';
    directrix: [
        [number, number, number],
        [number, number, number],
        [number, number, number],
        [number, number, number],
    ];
    sRange: [number, number];
};

/**
 * Reconstruct a tangent-developable directrix from its JSON form,
 * accepting both the §8 tagged shape and the legacy §7 untagged
 * 4-point control polygon (interpreted as `bezier-cubic`).
 *
 * Returns `null` on malformed input (caller falls back to planar).
 */
function tangentDevelopableDirectrixFromJSON(
    data:
        | TangentDevelopableDirectrixJSON
        | LegacyTangentDevelopableFaceSurfaceJSON['directrix'],
): BezierCurve | RationalBezierCubic | NurbsCurveCubic | null {
    // Legacy §7 shape: top-level array of four [x, y, z] triples,
    // with no `type` tag.
    if (Array.isArray(data)) {
        if (data.length !== 4) return null;
        return {
            type: 'bezier-cubic',
            controls: [
                new Vector3().fromArray(data[0]),
                new Vector3().fromArray(data[1]),
                new Vector3().fromArray(data[2]),
                new Vector3().fromArray(data[3]),
            ],
        };
    }
    if (data.type === 'bezier-cubic') {
        return {
            type: 'bezier-cubic',
            controls: [
                new Vector3().fromArray(data.controls[0]),
                new Vector3().fromArray(data.controls[1]),
                new Vector3().fromArray(data.controls[2]),
                new Vector3().fromArray(data.controls[3]),
            ],
        };
    }
    if (data.type === 'rational-bezier-cubic') {
        return {
            type: 'rational-bezier-cubic',
            controls: [
                new Vector3().fromArray(data.controls[0]),
                new Vector3().fromArray(data.controls[1]),
                new Vector3().fromArray(data.controls[2]),
                new Vector3().fromArray(data.controls[3]),
            ],
            weights: [
                data.weights[0],
                data.weights[1],
                data.weights[2],
                data.weights[3],
            ],
        };
    }
    if (data.type === 'nurbs-cubic') {
        if (
            !Array.isArray(data.controls) ||
            !Array.isArray(data.weights) ||
            !Array.isArray(data.knots) ||
            data.controls.length !== data.weights.length
        ) {
            return null;
        }
        return {
            degree: 3,
            controls: data.controls.map((c) => new Vector3().fromArray(c)),
            weights: [...data.weights],
            knots: [...data.knots],
        };
    }
    return null;
}

/**
 * Convert a tangent-developable directrix to its JSON form. Dispatches
 * on the runtime tag carried by the directrix value (`type` for the
 * Bezier variants, `degree + knots` for NURBS).
 */
function tangentDevelopableDirectrixToJSON(
    directrix: BezierCurve | RationalBezierCubic | NurbsCurveCubic,
): TangentDevelopableDirectrixJSON {
    if ('type' in directrix && directrix.type === 'bezier-cubic') {
        return {
            type: 'bezier-cubic',
            controls: [
                directrix.controls[0].toArray() as [number, number, number],
                directrix.controls[1].toArray() as [number, number, number],
                directrix.controls[2].toArray() as [number, number, number],
                directrix.controls[3].toArray() as [number, number, number],
            ],
        };
    }
    if ('type' in directrix && directrix.type === 'rational-bezier-cubic') {
        return {
            type: 'rational-bezier-cubic',
            controls: [
                directrix.controls[0].toArray() as [number, number, number],
                directrix.controls[1].toArray() as [number, number, number],
                directrix.controls[2].toArray() as [number, number, number],
                directrix.controls[3].toArray() as [number, number, number],
            ],
            weights: [
                directrix.weights[0],
                directrix.weights[1],
                directrix.weights[2],
                directrix.weights[3],
            ],
        };
    }
    // NurbsCurveCubic — distinguished by absence of `type` and presence
    // of `knots` + `degree === 3`. Mirrors the dispatch in
    // `TangentDevelopableMath.directrixPoint`.
    return {
        type: 'nurbs-cubic',
        controls: directrix.controls.map(
            (c) => c.toArray() as [number, number, number],
        ),
        weights: [...directrix.weights],
        knots: [...directrix.knots],
    };
}

/** ADR-127: a general-degree NURBS surface's JSON.
 * @internal */
export function nurbsSurfaceToJSON(g: NurbsSurfaceFaceSurface): NurbsSurfaceFaceSurfaceJSON {
    const f = g.surface;
    return {
        kind: 'nurbs-surface', degreeU: f.degreeU, degreeV: f.degreeV, countU: f.uCount, countV: f.vCount,
        controls: f.controls.map((c) => c.toArray() as [number, number, number]),
        weights: [...f.weights], knotsU: [...f.knotsU], knotsV: [...f.knotsV],
    };
}

/** ADR-127: read a general-degree NURBS surface's JSON; `null` when its shape is wrong.
 * @internal */
export function nurbsSurfaceFromJSON(d: NurbsSurfaceFaceSurfaceJSON): NurbsSurfaceFaceSurface | null {
    const { degreeU: p, degreeV: q, countU, countV } = d;
    const degreeOk = (x: number) => Number.isInteger(x) && x >= 1 && x <= 11;
    if (
        !degreeOk(p) || !degreeOk(q) ||
        !Number.isInteger(countU) || countU <= p || !Number.isInteger(countV) || countV <= q ||
        !Array.isArray(d.controls) || d.controls.length !== countU * countV ||
        !Array.isArray(d.weights) || d.weights.length !== countU * countV ||
        !Array.isArray(d.knotsU) || d.knotsU.length !== countU + p + 1 ||
        !Array.isArray(d.knotsV) || d.knotsV.length !== countV + q + 1
    ) return null;
    return {
        kind: 'nurbs-surface',
        surface: {
            degreeU: p, degreeV: q, uCount: countU, vCount: countV,
            controls: d.controls.map((c) => new Vector3().fromArray(c)),
            weights: [...d.weights], knotsU: [...d.knotsU], knotsV: [...d.knotsV],
        },
    };
}

/**
 * The JSON of a grid-kind face surface.
 * @internal
 */
export function gridSurfaceToJSON(s: GridFaceSurface): GridFaceSurfaceJSON {
    if (s.kind === 'tangent-developable') {
        return {
            kind: 'tangent-developable',
            directrix: tangentDevelopableDirectrixToJSON(s.directrix),
            sRange: [s.rulingRange[0], s.rulingRange[1]],
        };
    }
    if (s.kind === 'rational-bezier-bicubic-patch') {
        // 16 controls + 16 weights, row-major. Caller is responsible
        // for upholding the shape invariant on the in-memory side; we
        // mirror whatever's there.
        const controlsJSON: [number, number, number][] = [];
        for (const c of s.controls) {
            controlsJSON.push(c.toArray() as [number, number, number]);
        }
        const weightsJSON: number[] = [];
        for (const w of s.weights) weightsJSON.push(w);
        return {
            kind: 'rational-bezier-bicubic-patch',
            controls: controlsJSON,
            weights: weightsJSON,
        };
    }
    // `nurbs-surface-bicubic`.
    {
        // ADR-035 Phase 1 — emit the full NURBS surface (counts +
        // row-major controls/weights + clamped knot vectors). The
        // cached Bezier-patch decomposition is intentionally NOT
        // serialized; it rederives losslessly from the NURBS source on
        // first consumer access.
        const surf = s.surface;
        const controlsJSON: [number, number, number][] = [];
        for (const c of surf.controls) {
            controlsJSON.push(c.toArray() as [number, number, number]);
        }
        const weightsJSON: number[] = [];
        for (const w of surf.weights) weightsJSON.push(w);
        return {
            kind: 'nurbs-surface-bicubic',
            countU: surf.uCount,
            countV: surf.vCount,
            controls: controlsJSON,
            weights: weightsJSON,
            knotsU: [...surf.knotsU],
            knotsV: [...surf.knotsV],
        };
    }
}

/**
 * Is this face surface JSON of a grid kind?
 * @internal
 */
export function isGridSurfaceJSON(data: FaceSurfaceJSON): data is GridFaceSurfaceJSON {
    return data.kind === 'tangent-developable' || data.kind === 'rational-bezier-bicubic-patch' || data.kind === 'nurbs-surface-bicubic';
}

/**
 * Read a grid-kind face surface's JSON: the surface, or `planar` when its
 * shape is wrong (a corrupt file falls back as every kind does).
 * @internal
 */
export function gridSurfaceFromJSON(data: GridFaceSurfaceJSON): GridFaceSurface | { kind: 'planar' } {
    if (data.kind === 'tangent-developable') {
        // Accept legacy v1 (§7) JSON shape — bare 4-point Bezier
        // control polygon under `directrix` without a `type` tag — as
        // a synonym for the `bezier-cubic` directrix form (§8).
        const dir = data.directrix as
            | TangentDevelopableDirectrixJSON
            | LegacyTangentDevelopableFaceSurfaceJSON['directrix'];
        const directrix = tangentDevelopableDirectrixFromJSON(dir);
        if (!directrix) return { kind: 'planar' };
        return {
            kind: 'tangent-developable',
            directrix,
            rulingRange: [data.sRange[0], data.sRange[1]],
        };
    }
    if (data.kind === 'rational-bezier-bicubic-patch') {
        // Defensive: if the persisted JSON's array shapes are wrong,
        // fall back to planar rather than crashing the whole
        // deserialization. The builder + validator catch fresh
        // construction; this branch protects against corrupt files.
        if (
            !Array.isArray(data.controls) || data.controls.length !== 16 ||
            !Array.isArray(data.weights) || data.weights.length !== 16
        ) {
            return { kind: 'planar' };
        }
        const controls: Vector3[] = [];
        for (let i = 0; i < 16; i++) {
            controls.push(new Vector3().fromArray(data.controls[i]));
        }
        const weights: number[] = [];
        for (let i = 0; i < 16; i++) weights.push(data.weights[i]);
        return {
            kind: 'rational-bezier-bicubic-patch',
            controls,
            weights,
        };
    }
    if (data.kind === 'nurbs-surface-bicubic') {
        // ADR-035 Phase 1 — defensive shape check. The builder catches
        // fresh-construction breakage; this branch protects against
        // corrupt files. Any shape mismatch falls back to planar
        // rather than crashing deserialization.
        const countU = data.countU;
        const countV = data.countV;
        if (
            !Number.isInteger(countU) || countU < 4 ||
            !Number.isInteger(countV) || countV < 4 ||
            !Array.isArray(data.controls) || data.controls.length !== countU * countV ||
            !Array.isArray(data.weights) || data.weights.length !== countU * countV ||
            !Array.isArray(data.knotsU) || data.knotsU.length !== countU + 4 ||
            !Array.isArray(data.knotsV) || data.knotsV.length !== countV + 4
        ) {
            return { kind: 'planar' };
        }
        const controls: Vector3[] = [];
        for (let i = 0; i < countU * countV; i++) {
            controls.push(new Vector3().fromArray(data.controls[i]));
        }
        const weights: number[] = [...data.weights];
        const knotsU: number[] = [...data.knotsU];
        const knotsV: number[] = [...data.knotsV];
        return {
            kind: 'nurbs-surface-bicubic',
            surface: {
                degreeU: 3,
                degreeV: 3,
                controls,
                weights,
                uCount: countU,
                vCount: countV,
                knotsU,
                knotsV,
            },
            // `cachedPatches` left undefined — rederives on first
            // consumer read.
        };
    }
    return { kind: 'planar' };
}

/**
 * How deep curves and surfaces may nest in a saved document (a trim rim's
 * host rails, a `patch-intersection`'s rails, a trimmed patch's patch, each
 * read by value) before the read takes the corrupt path. Writers nest a few
 * levels; a crafted file could nest until the stack runs out.
 * @internal
 */
export const MAX_GEOMETRY_JSON_NESTING = 64;
let geometryJsonNesting = 0;

/**
 * `read(data)` one level deeper in a document's nested curves and surfaces,
 * or `null` past {@link MAX_GEOMETRY_JSON_NESTING}. Each recursive read of a
 * rail or a surface goes through it.
 * @internal
 */
export function readNested<A, T>(read: (data: A) => T | null, data: A): T | null {
    if (geometryJsonNesting >= MAX_GEOMETRY_JSON_NESTING) return null;
    geometryJsonNesting++;
    try {
        return read(data);
    } finally {
        geometryJsonNesting--;
    }
}
