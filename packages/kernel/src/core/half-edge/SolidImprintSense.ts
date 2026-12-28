/**
 * Which way a piece of one solid lying on the other faces it (same-facing
 * or opposed), read by stepping off the piece along its surface normal:
 * `classifyImprintedPieces`' `on` sense, moved from `SolidImprint.ts`.
 * @internal
 */
import { Vector3 } from '../math/linear';
import type { Face, HalfEdgeMesh, Vertex } from './HalfEdgeMesh';
import { faceModel } from '../math/CurveSurfaceIntersection';
import type { SolidClassification, SolidSide } from './ExactSolidClassify';
import * as libm from '../math/fdlibm';

/** A point against one of the two operands, read through the operand's held classifier.
 * @internal */
export type Classify = ((mesh: HalfEdgeMesh, p: Vector3) => SolidClassification) & {
    /** The imprint's weld, and whether a point lies within it of an operand's boundary (`onWithinWeld`). */
    weld?: {
        tol: number; on: (mesh: HalfEdgeMesh, p: Vector3) => boolean;
        /** Whether a vertex of one operand lies on `mesh`'s boundary: the coincidence record's answer (ADR-309 D4). */
        vertex?: (mesh: HalfEdgeMesh, v: Vertex) => boolean;
    };
};

/**
 * Halvings of the step off the surface before the `on` sense is refused:
 * from half the piece's clearance down to well under any weld (a part a
 * few centimeters across, a gap of a micron or two beside the piece).
 */
const SENSE_TRIES = 24;

/** A normal of the face's surface at its sample (either sense). */
function surfaceNormal(mesh: HalfEdgeMesh, face: Face, at: [number, number]): Vector3 | null {
    const m = faceModel(face, { faces: mesh.faces });
    if (typeof m === 'string') return null;
    if (m.space === 'plane') return m.plane!.n.clone().normalize();
    const { su, sv } = m.surf!.partials(at[0], at[1]);
    const n = new Vector3().crossVectors(su, sv);
    return n.lengthSq() > 0 ? n.normalize() : null;
}

/**
 * Same-facing or opposed, for a piece of `own` lying on `other`: step off
 * the sample point along the surface normal and ask both solids. Both
 * solids on the same side of the step means their outward normals agree.
 *
 * The step is taken both ways, and read only when each solid lies on
 * opposite sides of the two steps, as it does across its own boundary. A
 * step that reaches past another of either solid's faces (a sliver of a
 * hole a micron or two wide beside the piece, DeepCAD 0095: the first step
 * crossed it, and the piece read `opposed`) finds a solid on one side of
 * both, and is halved.
 * @internal
 */
export function onSense(
    own: HalfEdgeMesh, other: HalfEdgeMesh, face: Face, point: Vector3, at: [number, number], clearance: number, classify: Classify,
): 'same' | 'opposed' | null {
    const n = surfaceNormal(own, face, at);
    if (!n) return null;
    const sideAt = (mesh: HalfEdgeMesh, q: Vector3): SolidSide | null => {
        const c = classify(mesh, q);
        return c.kind === 'classified' && c.side !== 'on' ? c.side : null;
    };
    let step = 0.5 * clearance;
    for (let k = 0; k < SENSE_TRIES; k++, step *= 0.5) {
        const ahead = point.clone().addScaledVector(n, step);
        const behind = point.clone().addScaledVector(n, -step);
        const so = sideAt(own, ahead);
        const st = sideAt(other, ahead);
        if (!so || !st) continue;
        const sob = sideAt(own, behind);
        const stb = sideAt(other, behind);
        if (!sob || !stb || so === sob || st === stb) continue;
        return so === st ? 'same' : 'opposed';
    }
    return null;
}

/** Directions in the piece's plane read by {@link touchSide}. */
const TOUCH_DIRECTIONS = 8;

/**
 * The side of `other` a piece is on when its sample only touches `other`
 * (lies on an edge or a corner of it, or on the line along which the
 * piece's surface is tangent to a face of it), not on a face of it.
 * Points of the piece half its clearance around the sample, on its
 * surface, are asked: a piece lying on a face of `other` has every such
 * point on it, so one that `other` reads in or out, with none read
 * otherwise, is a piece wholly on that side (the imprint cut it wherever
 * it crosses `other`'s boundary). `null` when no point reads, or two read
 * apart, or when points read on in two directions that are not one line
 * (an area of the piece on a face of `other`, its sample near that face's
 * edge: the piece is on it, for its sense to decide). A disc cap whose center is a box's corner (the box standing on
 * the cap's plane, one corner edge lying across the cap): the cap's best
 * sample is that center, on the box's corner, and the box lies beside the
 * cap, not on it. A cylinder's wall tangent to a box's side along a line
 * through its sample (fuzz hunt fb9ff3ce53): the wall is beside the side.
 * @internal
 */
export function touchSide(
    own: HalfEdgeMesh, other: HalfEdgeMesh, face: Face, point: Vector3, at: [number, number], clearance: number, classify: Classify,
): SolidSide | null {
    const m = faceModel(face, { faces: own.faces });
    if (typeof m === 'string' || !(clearance > 0)) return null;
    // The surface's own directions at the sample, each one unit of length long.
    let du: Vector3, dv: Vector3, at2: ((a: number, b: number) => Vector3) | null = null;
    if (m.space === 'plane') {
        const n = surfaceNormal(own, face, at);
        if (!n) return null;
        du = new Vector3(1, 0, 0).cross(n);
        if (du.lengthSq() < 0.5) du.crossVectors(new Vector3(0, 1, 0), n);
        du.normalize();
        dv = new Vector3().crossVectors(n, du);
    } else {
        const surf = m.surf;
        if (!surf) return null;
        const { su, sv } = surf.partials(at[0], at[1]);
        const lu = su.length(), lv = sv.length();
        if (!(lu > 0) || !(lv > 0)) return null;
        du = su; dv = sv;
        at2 = (a, b) => surf.point(at[0] + a / lu, at[1] + b / lv);
    }
    let side: SolidSide | null = null;
    let along = -1;
    for (let k = 0; k < TOUCH_DIRECTIONS; k++) {
        const a = (2 * Math.PI * k) / TOUCH_DIRECTIONS;
        const x = 0.5 * clearance * libm.cos(a), y = 0.5 * clearance * libm.sin(a);
        const q = at2 ? at2(x, y) : point.clone().addScaledVector(du, x).addScaledVector(dv, y);
        const c = classify(other, q);
        if (c.kind !== 'classified') continue;
        if (c.side === 'on') {
            // A touch is on `other` along one line through the sample at most: points on it in two directions
            // that are not one line are the piece lying on a face of `other` (Thingi10K 129908: a facet on the
            // other's face beside that face's edge, five of the eight on).
            const line = k % (TOUCH_DIRECTIONS / 2);
            if (along >= 0 && along !== line) return null;
            along = line;
            continue;
        }
        if (side && side !== c.side) return null;
        side = c.side;
    }
    return side;
}
