/**
 * A helical strip: a bicubic NURBS face between two radii round a helix
 * about the `z` axis (`u` along the helix, eight cubic Bézier pieces a
 * turn; `v` straight across), its rims chains of the pieces' boundary
 * curves, its two ends straight. The pattern of
 * `TrimmedPatch.helicalStripArea.test.ts`, placed in an existing mesh: a
 * spiral ramp through a cylinder's wall meets it along a helix that goes
 * round the wall more than once.
 */
import { Vector3 } from '../math/linear';
import type { Face, HalfEdgeMesh } from './HalfEdgeMesh';
import { buildBrepShell, isBrepShellRefusal, type BrepEdgeUse, type BrepShellSpec } from './BrepShellBuilder';
import type { NurbsSurfaceBicubic } from '../math/NurbsSurfaceMath';

/**
 * The strip's shape: `turns` of a helix of `pitch` (rise a turn) from `z0`, between radii `r0` and `r1`, starting at angle `phase`; with `lean`, its outer rim that much higher than its inner.
 * @internal
 */
export interface HelicalStripSpec {
    turns: number;
    pitch: number;
    z0: number;
    r0: number;
    r1: number;
    phase: number;
    lean?: number;
}

const PER_TURN = 8;

/**
 * Build the strip in `mesh`; returns its face.
 * @internal
 */
export function addHelicalStrip(mesh: HalfEdgeMesh, spec: HelicalStripSpec): Face {
    const { turns, pitch, z0, r0, r1, phase, lean = 0 } = spec;
    const pieces = Math.round(turns * PER_TURN);
    const helix = (t: number, r: number) => new Vector3(r * Math.cos(t + phase), r * Math.sin(t + phase), z0 + (pitch * t) / (2 * Math.PI) + (lean * (r - r0)) / (r1 - r0));
    const helixD = (t: number, r: number) => new Vector3(-r * Math.sin(t + phase), r * Math.cos(t + phase), pitch / (2 * Math.PI));
    const piece = (k: number, r: number): [Vector3, Vector3, Vector3, Vector3] => {
        const dt = (2 * Math.PI) / PER_TURN, t0 = k * dt, t1 = t0 + dt;
        return [helix(t0, r), helix(t0, r).addScaledVector(helixD(t0, r), dt / 3), helix(t1, r).addScaledVector(helixD(t1, r), -dt / 3), helix(t1, r)];
    };
    const rows = [0, 1, 2, 3].map((j) => r0 + ((r1 - r0) * j) / 3);
    const countU = 3 * pieces + 1;
    const controls: Vector3[] = [];
    for (let i = 0; i < countU; i++) {
        const k = Math.min(pieces - 1, Math.floor(i / 3)), m = i - 3 * k;
        for (const r of rows) controls.push(piece(k, r)[m]);
    }
    const knotsU = [0, 0, 0, 0];
    for (let k = 1; k < pieces; k++) knotsU.push(k, k, k);
    knotsU.push(pieces, pieces, pieces, pieces);
    const surface: NurbsSurfaceBicubic = {
        degreeU: 3, degreeV: 3, uCount: countU, vCount: 4, controls, weights: controls.map(() => 1), knotsU, knotsV: [0, 0, 0, 0, 1, 1, 1, 1],
    };
    const vertices: Vector3[] = [];
    for (let k = 0; k <= pieces; k++) vertices.push(helix((k * 2 * Math.PI) / PER_TURN, r0));
    for (let k = 0; k <= pieces; k++) vertices.push(helix((k * 2 * Math.PI) / PER_TURN, r1));
    const inner = (k: number) => k, outer = (k: number) => pieces + 1 + k;
    const edges: BrepShellSpec['edges'][number][] = [];
    for (let k = 0; k < pieces; k++) edges.push({ from: inner(k), to: inner(k + 1), curve: { type: 'bezier-cubic', controls: piece(k, r0) } });
    for (let k = 0; k < pieces; k++) edges.push({ from: outer(k), to: outer(k + 1), curve: { type: 'bezier-cubic', controls: piece(k, r1) } });
    edges.push({ from: inner(pieces), to: outer(pieces) }, { from: inner(0), to: outer(0) });
    const fwd = (edge: number): BrepEdgeUse => ({ edge, reversed: false });
    const rev = (edge: number): BrepEdgeUse => ({ edge, reversed: true });
    const loop: BrepEdgeUse[] = [];
    for (let k = 0; k < pieces; k++) loop.push(fwd(k));
    loop.push(fwd(2 * pieces));
    for (let k = pieces - 1; k >= 0; k--) loop.push(rev(pieces + k));
    loop.push(rev(2 * pieces + 1));
    const before = new Set(mesh.faces.keys());
    const built = buildBrepShell(mesh, {
        vertices, edges,
        faces: [{ surface: { kind: 'trimmed-patch', patch: { kind: 'nurbs-surface-bicubic', surface }, reversed: false }, loops: [loop] }],
    });
    if (isBrepShellRefusal(built)) throw new Error(built.detail);
    return [...mesh.faces.values()].find((f) => !before.has(f.id))!;
}
