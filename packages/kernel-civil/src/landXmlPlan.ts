/**
 * Plan geometry read from LandXML: a CoordGeom's lines, arcs and irregular
 * lines (for plan features and parcels) as exact pieces in the file frame,
 * then drawn as the kernel's own lines and arcs about their own center. A
 * plan feature stays wires; a parcel's closed outline makes a flat face.
 * @internal
 */
import { arcInRadians, drawCenterRadiusArc, drawPolyline, eraseEntities, HalfEdgeMesh, hypot2, libm, meshVerbContext, modelOf, type Model, type Vec3 } from '@commonplace-technologies/kernel/step-support';
import { readPoint, readTuples, type LandXmlFrame } from './landXmlFrame';
import type { XmlElement } from './landXmlParse';

/**
 * One piece of plan geometry in the file frame, meters: a run of straight
 * lines, or an arc about a center turning `sweep` radians (positive
 * counterclockwise seen from above) in the horizontal plane of its ends.
 * @internal
 */
export type PlanPiece =
    | { readonly kind: 'line'; readonly points: readonly Vec3[] }
    | { readonly kind: 'arc'; readonly center: Vec3; readonly start: Vec3; readonly end: Vec3; readonly sweep: number };

/**
 * Why a CoordGeom was not read: an element it cannot draw exactly (a
 * spiral, an arc whose ends are not level), or a piece missing a point.
 * @internal
 */
export interface PlanProblem {
    readonly why: 'spiral' | 'arc-not-level' | 'arc-radius' | 'missing-point' | 'element-not-read';
    readonly element: string;
    readonly index: number;
}

/**
 * The pieces of a CoordGeom (or any element whose children are Line, Curve,
 * Spiral and IrregularLine), each at its stated points.
 * @internal
 */
export function planPieces(geom: XmlElement, frame: LandXmlFrame, precision: number): PlanPiece[] | PlanProblem {
    const out: PlanPiece[] = [];
    for (const [index, el] of geom.children.entries()) {
        const pointOf = (name: string): Vec3 | undefined => {
            const c = el.children.find((x) => x.name === name);
            const t = c && readPoint(c.text);
            return t ? frame.point(t) : undefined;
        };
        switch (el.name) {
            case 'Feature':
                continue;
            case 'Line': {
                const a = pointOf('Start'), b = pointOf('End');
                if (!a || !b) return { why: 'missing-point', element: el.name, index };
                const last = out[out.length - 1];
                // Lines end to end draw as one run.
                if (last?.kind === 'line' && same(last.points[last.points.length - 1], a)) out[out.length - 1] = { kind: 'line', points: [...last.points, b] };
                else out.push({ kind: 'line', points: [a, b] });
                break;
            }
            case 'IrregularLine': {
                const list = el.children.find((x) => x.name === 'PntList3D' || x.name === 'PntList2D');
                const tuples = list && readTuples(list.text, list.name === 'PntList3D' ? 3 : 2);
                if (!tuples || tuples.length < 2) return { why: 'missing-point', element: el.name, index };
                out.push({ kind: 'line', points: tuples.map((t) => frame.point(t)) });
                break;
            }
            case 'Curve': {
                const a = pointOf('Start'), b = pointOf('End'), c = pointOf('Center');
                if (!a || !b || !c) return { why: 'missing-point', element: el.name, index };
                if (Math.abs(a[2] - b[2]) > precision || Math.abs(a[2] - c[2]) > precision) return { why: 'arc-not-level', element: el.name, index };
                const r0 = hypot2(a[0] - c[0], a[1] - c[1]), r1 = hypot2(b[0] - c[0], b[1] - c[1]);
                if (Math.abs(r0 - r1) > precision) return { why: 'arc-radius', element: el.name, index };
                let sweep = libm.atan2(b[1] - c[1], b[0] - c[0]) - libm.atan2(a[1] - c[1], a[0] - c[0]);
                const cw = el.attrs.rot === 'cw';
                if (cw) sweep = -sweep;
                while (sweep <= 0) sweep += 2 * Math.PI;
                out.push({ kind: 'arc', center: [c[0], c[1], a[2]], start: a, end: b, sweep: cw ? -sweep : sweep });
                break;
            }
            case 'Spiral':
                return { why: 'spiral', element: el.name, index };
            default:
                return { why: 'element-not-read', element: el.name, index };
        }
    }
    return out;
}

const same = (a: Vec3, b: Vec3) => a[0] === b[0] && a[1] === b[1] && a[2] === b[2];

/**
 * The center of the box of every point the pieces state (an arc by its ends and center).
 * @internal
 */
export function planCenter(pieces: readonly PlanPiece[]): Vec3 {
    const lo = [Infinity, Infinity, Infinity], hi = [-Infinity, -Infinity, -Infinity];
    const take = (p: Vec3) => { for (let k = 0; k < 3; k++) { lo[k] = Math.min(lo[k], p[k]); hi[k] = Math.max(hi[k], p[k]); } };
    for (const p of pieces) {
        if (p.kind === 'line') p.points.forEach(take);
        else { take(p.center); take(p.start); take(p.end); }
    }
    return Number.isFinite(lo[0]) ? [(lo[0] + hi[0]) / 2, (lo[1] + hi[1]) / 2, (lo[2] + hi[2]) / 2] : [0, 0, 0];
}

/**
 * The pieces drawn about `at` as one model: lines and arcs, each arc cut in
 * two past half a turn. A closed outline makes a face, which is kept when
 * `faces` is set (a parcel) and erased otherwise (a plan feature stays its
 * lines). Or the refusal's code, when the kernel would not draw a piece.
 * @internal
 */
export async function drawPlan(pieces: readonly PlanPiece[], at: Vec3, faces: boolean): Promise<{ model: Model; welded: number } | { refused: string }> {
    const mesh = new HalfEdgeMesh();
    const ctx = meshVerbContext(mesh);
    const local = (p: Vec3): Vec3 => [p[0] - at[0], p[1] - at[1], p[2] - at[2]];
    let welded = 0;
    for (const p of pieces) {
        if (p.kind === 'line') {
            const points = p.points.map(local);
            const drawn = await drawPolyline(ctx, { points });
            if (drawn.ok) continue;
            if (drawn.error?.code !== 'zero-length-segment') return { refused: drawn.error?.code ?? 'refused' };
            // A segment shorter than the weld of the whole line: drawn one segment at a time, each its own
            // operand, so a short one keeps its length. One with none (a point written twice) is left out.
            for (let i = 1; i < points.length; i++) {
                const one = await drawPolyline(ctx, { points: [points[i - 1], points[i]] });
                if (one.ok) continue;
                if (one.error?.code !== 'zero-length-segment') return { refused: one.error?.code ?? 'refused' };
                welded++;
            }
            continue;
        }
        const halves = Math.abs(p.sweep) > Math.PI ? 2 : 1;
        let start = local(p.start);
        const center = local(p.center);
        for (let k = 0; k < halves; k++) {
            const sweep = Math.abs(p.sweep) / halves;
            const normal: Vec3 = [0, 0, p.sweep < 0 ? -1 : 1];
            const drawn = await drawCenterRadiusArc(ctx, arcInRadians({ center, start, normal, sweep }));
            if (!drawn.ok) return { refused: drawn.error?.code ?? 'refused' };
            const turn = (p.sweep < 0 ? -1 : 1) * sweep;
            const dx = start[0] - center[0], dy = start[1] - center[1];
            start = [center[0] + dx * libm.cos(turn) - dy * libm.sin(turn), center[1] + dx * libm.sin(turn) + dy * libm.cos(turn), start[2]];
        }
    }
    // A closed flat outline closes a face; a plan feature is its lines, not an area.
    if (!faces && mesh.faces.size) await eraseEntities(ctx, { entityIds: [...mesh.faces.keys()] });
    return { model: modelOf(mesh), welded };
}
