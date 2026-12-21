/**
 * `validateMesh` rule 24 refuses a cone tip left `planar`.
 *
 * `buildBrepShell` reads a cone tip's surface off its rim and apex and,
 * when it cannot, leaves the face `planar` "for the validator to refuse".
 * Rule 24 was opt-in then and the import did not ask for it, so such a
 * face passed: NIST STC 07 e3 built "exact" with nine half-cone drill points
 * as flat three-sided faces, each apex 1.9 mm off its rim's plane. The
 * import's shell trial now asks for it
 * (`buildFromImportIR.planarShellFace.test.ts`).
 *
 * Hand-built from one of those points (meters, as the file has it): a
 * half-circle rim of radius 3.175 mm in the plane y = −0.11176 and two
 * straight edges to the apex. Kept `planar` with the apex off the rim's
 * plane, the face is refused; with the apex in the plane, or asked to be
 * a tip so its cone is derived, it is not.
 */
import { describe, expect, it } from 'vitest';
import { Vector3 } from '../math/linear';
import { HalfEdgeMesh } from './HalfEdgeMesh';
import { buildBrepShell, isBrepShellRefusal, type BrepShellSpec } from './BrepShellBuilder';
import { validateMesh } from './MeshValidator';
import type { ArcCurve } from './EdgeCurve';

const R = 0.003175;
const CENTER = new Vector3(-0.10795, -0.11176, 0.08255);
const RIM: ArcCurve = {
    type: 'arc', center: CENTER.clone(), normal: new Vector3(0, 1, 0), refAxis: new Vector3(-1, 0, 0),
    radius: R, startAngle: 0, sweepAngle: Math.PI,
};
/** The STEP file's apex: on the rim's chord line, 1.908 mm off the rim's plane. */
const APEX_OFF = new Vector3(-0.10795, -0.113668, 0.08255);
/** An apex inside the half disc, in the rim's plane. */
const APEX_IN = new Vector3(-0.10795, -0.11176, 0.08255 + 0.5 * R);

function tipFace(apex: Vector3, tip: boolean): HalfEdgeMesh {
    // Rim from (-0.111125, …) over the top to (-0.104775, …), then down to the apex and back.
    const spec: BrepShellSpec = {
        vertices: [new Vector3(-0.111125, -0.11176, 0.08255), new Vector3(-0.104775, -0.11176, 0.08255), apex],
        edges: [{ from: 0, to: 1, curve: RIM }, { from: 1, to: 2 }, { from: 2, to: 0 }],
        faces: [{ surface: { kind: 'planar' }, tip, loops: [[{ edge: 0, reversed: false }, { edge: 1, reversed: false }, { edge: 2, reversed: false }]] }],
    };
    const mesh = new HalfEdgeMesh();
    const r = buildBrepShell(mesh, spec);
    if (isBrepShellRefusal(r)) throw new Error(`refused: ${r.reason} ${r.detail}`);
    expect(r.closed).toBe(false);
    return mesh;
}

const RULES = { expectClosed: false, checkPlanarFlatness: true } as const;
const flatness = (mesh: HalfEdgeMesh): string[] =>
    validateMesh(mesh, '+1', RULES).filter((e) => e.includes('is not flat'));

describe('validateMesh rule 24 — a cone tip left planar (NIST STC 07 e3)', () => {
    it('is refused when its apex is off the rim\'s plane, by default, and not when skipped', () => {
        const mesh = tipFace(APEX_OFF, false);
        expect([...mesh.faces.values()][0].surface.kind).toBe('planar');
        expect(validateMesh(mesh, '+1', { expectClosed: false, checkPlanarFlatness: false })).toEqual([]); // every other rule passes it
        expect(validateMesh(mesh, '+1', { expectClosed: false }).filter((e) => e.includes('is not flat'))).toHaveLength(1);
        const errs = flatness(mesh);
        expect(errs).toHaveLength(1);
        expect(errs[0]).toContain("kind 'planar'");
    });

    it('passes with its apex in the rim\'s plane', () => {
        const mesh = tipFace(APEX_IN, false);
        expect(validateMesh(mesh, '+1', RULES)).toEqual([]);
    });

    it('passes when asked to be a tip: its cone is derived and it is no longer planar', () => {
        const mesh = tipFace(APEX_OFF, true);
        expect([...mesh.faces.values()][0].surface.kind).not.toBe('planar');
        expect(validateMesh(mesh, '+1', RULES)).toEqual([]);
    });
});
