/**
 * A box cut through a cylinder wall carrying windows drawn as the app
 * draws them (`surface-trim` edges on the wall, `host-patch` panes): the
 * exact Boolean cuts the crossed pane with its wall (ADR-108 K7 item (1),
 * `SolidImprintFeatures.ts`), leaves the windows it misses alone, and the
 * result names only faces it keeps (`rehostOffDroppedPieces`). Before, a
 * box through a window refused `band-hosts-features` (any window on the
 * wall) or threw on a pane hosted on a piece the cut took away.
 */
import { beforeAll, describe, expect, it } from 'vitest';
import { Vector3 } from '../math/linear';
import { HalfEdgeMesh, type HalfEdge } from '../half-edge/HalfEdgeMesh';
import { addCuboidShell } from '../half-edge/CuboidBuilder';
import { computeSignedVolume, validateMesh } from '../half-edge/MeshValidator';
import { loadDevelopedArcEvaluator } from '../half-edge/DevelopedArcCore';
import { loadHostPatchImpl } from '../half-edge/HostPatchCore';
import { sketchDrawSegment } from '../arrangement/ArrangementFaceSync';
import { retagEdgeAsSurfaceTrim } from '../half-edge/MeshSurfaceTrimEdges';
import { cylinderWall, surfaceAt } from './TessellationGateway.hostPatch.testutil';
import { exactBoolean } from './ExactBoolean';
import { loadExactBooleanEngine } from './MeshBoolean';
import { withOperandWeld } from './BooleanScale';

const R = 5, H = 8;

/** A solid cylinder with `n` windows drawn on its wall, each an eighth of a turn wide, from a height of 3 to 5. */
function windowed(n: number): HalfEdgeMesh {
    const { mesh, host } = cylinderWall('w', R, H);
    for (let i = 0; i < n; i++) {
        const u0 = i / 8 + 0.0032, u1 = (i + 1) / 8 - 0.0032;
        const corners = [[u0, 3 / 8], [u1, 3 / 8], [u1, 5 / 8], [u0, 5 / 8]].map(([u, v]) => mesh.addVertex(surfaceAt(host, u, v)));
        const drawn: HalfEdge[] = [];
        for (let k = 0; k < 4; k++) {
            const segs = sketchDrawSegment(mesh, corners[k], corners[(k + 1) % 4]);
            for (const seg of segs) retagEdgeAsSurfaceTrim(mesh, seg, mesh.faces.get(host.id)!);
            drawn.push(...segs);
        }
        const pane = [...mesh.faces.values()].find((f) => f.id !== host.id && f.surface.kind !== 'host-patch'
            && mesh.getFaceHalfEdges(f).some((h) => drawn.includes(h) || drawn.includes(h.twin!)))!;
        pane.surface = { kind: 'host-patch', hostFaceId: host.id, offset: 0 };
    }
    return mesh;
}

function box(lo: [number, number, number], hi: [number, number, number]): HalfEdgeMesh {
    const b = new HalfEdgeMesh();
    addCuboidShell(b, { min: new Vector3(...lo), max: new Vector3(...hi) });
    return b;
}

function cut(n: number, lo: [number, number, number], hi: [number, number, number]): number {
    const a = windowed(n), b = box(lo, hi);
    const r = withOperandWeld([a, b], () => exactBoolean(a, b, 'difference'));
    expect(r.kind === 'refused' ? `${r.stage}:${r.reason} ${r.message}` : r.kind).toBe('exact');
    if (r.kind !== 'exact') return NaN;
    expect(validateMesh(r.mesh, '+1', { expectClosed: true })).toEqual([]);
    for (const f of r.mesh.faces.values()) if (f.surface.kind === 'host-patch') expect(r.mesh.faces.has(f.surface.hostFaceId)).toBe(true);
    for (const h of r.mesh.halfEdges.values()) if (h.curve.type === 'surface-trim') expect(r.mesh.faces.has(h.curve.hostFaceId)).toBe(true);
    return computeSignedVolume(r.mesh);
}

describe('exact Boolean through windows drawn on a cylinder wall', () => {
    beforeAll(async () => { await loadDevelopedArcEvaluator(); await loadHostPatchImpl(); await loadExactBooleanEngine(); });

    // The box [3, 7] × [-1, 1] × [2, 6] takes the part of the disc with x ≥ 3 and |y| ≤ 1, 4 high:
    // |y| ≤ 1 up to x = √24, then the disc's own cap (∫ √(R² − x²) dx = (x √(R² − x²) + R² asin(x / R)) / 2).
    const F = (x: number) => (x * Math.sqrt(R * R - x * x) + R * R * Math.asin(x / R)) / 2;
    const taken = 4 * (2 * (Math.sqrt(24) - 3) + 2 * (F(R) - F(Math.sqrt(24))));

    it('cuts a box through the window and its pane', () => {
        const lo: [number, number, number] = [3, -1, 2], hi: [number, number, number] = [7, 1, 6];
        expect(cut(1, lo, hi)).toBeCloseTo(Math.PI * R * R * H - taken, 6);
    }, 60_000);

    it('cuts a slab through the window, round the whole wall', () => {
        expect(cut(1, [-7, -7, 3.5], [7, 7, 4.5])).toBeCloseTo(Math.PI * R * R * (H - 1), 6);
    }, 60_000);

    it('cuts a box through one of two windows, leaving the other whole', () => {
        const lo: [number, number, number] = [3, -1, 2], hi: [number, number, number] = [7, 1, 6];
        expect(cut(2, lo, hi)).toBeCloseTo(Math.PI * R * R * H - taken, 6);
    }, 60_000);
});

