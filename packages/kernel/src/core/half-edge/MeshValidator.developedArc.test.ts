/**
 * ADR-026 Phase 4c, slice 4c-2 — validator rule 15 for the `developed-arc`
 * SurfaceTrim: the resolved-host cache, the offset admission, and
 * sub-rules (d)–(h). Every sub-rule has a clean positive and a failing
 * negative. Also: rules 8c / 8d stand down for a developed-arc inner loop
 * (15(f, g) do that work in the developed frame).
 */
import { describe, it, expect } from 'vitest';
import { Vector3 } from '../math/linear';
import { HalfEdgeMesh, type Face } from './HalfEdgeMesh';
import { validateMesh } from './MeshValidator';
import {
    bindSurfaceTrimHost,
    unbindSurfaceTrimHost,
    type EdgeCurveJSON,
    type SurfaceTrim,
} from './EdgeCurve';
import { addCurvedPolygonPrismShell } from './CuboidBuilder';
import { sampleHalfEdgeAtParameters } from './EdgeTessellation';
import { imprintDevelopedCircle } from './DevelopedCircleImprint';
import { developSurfaceTrimHost } from './DevelopedArcTrim';
import { hasRails } from './FaceSurface';
import { buildMonogonSolid, attachDecal, shearTopRail } from './DevelopedArcTrim.testutil';
import { rewriteCurveRecord } from './EdgeCurveCopy.testutil';

const TILT = new Vector3(1, 2, 3).normalize();

function cylinder(height = 8) {
    return buildMonogonSolid({ center: new Vector3(3, -2, 7), axis: TILT, radius: 5, height });
}

function frustum() {
    return buildMonogonSolid({ center: new Vector3(-4, 6, 1), axis: new Vector3(2, -1, 1), radius: 5, height: 8, scale: 0.6 });
}

/** A cylinder built from three 120° arcs: three OPEN digon-like bands. */
function threeBandCylinder(): { mesh: HalfEdgeMesh; band: Face } {
    const mesh = new HalfEdgeMesh();
    const R = 5;
    const corners: Vector3[] = [];
    const curves: EdgeCurveJSON[] = [];
    for (let i = 0; i < 3; i++) {
        const t = (i * 2 * Math.PI) / 3;
        corners.push(new Vector3(R * Math.cos(t), R * Math.sin(t), 0));
        curves.push({
            type: 'arc', center: [0, 0, 0], normal: [0, 0, 1], radius: R,
            startAngle: t, sweepAngle: (2 * Math.PI) / 3, refAxis: [1, 0, 0],
        });
    }
    addCurvedPolygonPrismShell(mesh, corners, curves, 8);
    const band = [...mesh.faces.values()].find(
        (f) => hasRails(f.surface) && f.surface.railA.curve.type === 'arc',
    );
    if (!band) throw new Error('no band');
    return { mesh, band };
}

function errorsMatching(mesh: HalfEdgeMesh, re: RegExp): string[] {
    return validateMesh(mesh).filter((e) => re.test(e));
}

describe('rule 15 — developed-arc positives', () => {
    it('a decal on a monogon cylinder and on a frustum is validator-clean (also signed)', () => {
        for (const { mesh, wall } of [cylinder(), frustum()]) {
            attachDecal(mesh, wall, { center: [0.35, 0.5], radius: 1.2 });
            expect(validateMesh(mesh)).toEqual([]);
            expect(validateMesh(mesh, '+1')).toEqual([]);
        }
    });

    it('a decal on an OPEN band (u ∈ (0, 1)) is clean — rules 8c / 8d stand down for it', () => {
        const { mesh, band } = threeBandCylinder();
        expect(validateMesh(mesh)).toEqual([]);
        const hd = developSurfaceTrimHost(band);
        expect(hd.ok && hd.development.closed).toBe(false);
        attachDecal(mesh, band, { center: [0.5, 0.5], radius: 1.5 });
        expect(validateMesh(mesh)).toEqual([]);
    });
});

describe('rule 15 — resolved-host cache', () => {
    it('an unbound developed-arc cache is reported', () => {
        const { mesh, wall } = cylinder();
        attachDecal(mesh, wall, { center: [0.35, 0.5], radius: 1.2, unbound: true });
        expect(errorsMatching(mesh, /resolved-host cache is unbound/).length).toBe(1);
    });

    it('a stale cache (bound to a face that is not mesh.faces.get(hostFaceId)) is reported', () => {
        const { mesh, wall } = cylinder();
        const d = attachDecal(mesh, wall, { center: [0.35, 0.5], radius: 1.2 });
        expect(validateMesh(mesh)).toEqual([]);
        bindSurfaceTrimHost(d.trim, d.disc);
        expect(errorsMatching(mesh, /resolved-host cache is stale/).length).toBe(1);
        // Unbound is its own (developed-arc-only) error.
        unbindSurfaceTrimHost(d.trim);
        expect(errorsMatching(mesh, /resolved-host cache is unbound/).length).toBe(1);
    });
});

describe('rule 8 never throws on a ring it cannot evaluate', () => {
    it('an unbound ring whose hostFaceId names a non-rail face: reported by rule 15, no throw', () => {
        const { mesh, wall } = cylinder();
        const d = attachDecal(mesh, wall, { center: [0.35, 0.5], radius: 1.2, unbound: true });
        d.trim.hostFaceId = d.disc.id; // not the face holding the hole; no rails
        let errs: string[] = [];
        expect(() => { errs = validateMesh(mesh); }).not.toThrow();
        expect(errs.some((e) => /exposes no rail pair/.test(e))).toBe(true);
    });
});

describe('rule 15(d) — the host classifies cylindrical | conical | torsal', () => {
    it('refuses a hypar (non-developable) host', () => {
        const mesh = new HalfEdgeMesh();
        const c = [new Vector3(0, 0, 0), new Vector3(4, 0, 0), new Vector3(4, 4, 2), new Vector3(0, 4, 0)];
        const first = mesh.addVertex(c[0]);
        let prev = first;
        for (let i = 1; i < 4; i++) prev = mesh.makeEdgeVertex(prev, c[i]).vertex;
        mesh.makeFaceEdge(prev, first);
        const hypar = [...mesh.faces.values()].find((f) => hasRails(f.surface))!;
        expect(developSurfaceTrimHost(hypar)).toMatchObject({ ok: false, reason: 'non-developable-host' });
        attachDecal(mesh, hypar, { center: [0.5, 0.5], radius: 0.5, vertexAt: new Vector3(2.5, 2, 0.6) });
        const errs = errorsMatching(mesh, /15\(d\)/);
        expect(errs.length).toBe(1);
        expect(errs[0]).toMatch(/non-developable-host/);
        // 15(d) failing stops the evaluation: no throw, no endpoint error.
        expect(errorsMatching(mesh, /cannot be evaluated|endpoints do not land/)).toEqual([]);
    });

    it('accepts a torsal (oblique cone) host: developed by quadrature (4c-T)', () => {
        const mesh = new HalfEdgeMesh();
        const { face: disk } = mesh.makeCircleEdge(new Vector3(), 5, new Vector3(0, 0, 1));
        mesh.extrudeFace(disk, 8, undefined, 0.6); // a right frustum…
        const wall = [...mesh.faces.values()].find((f) => f.surface.kind === 'ruled')!;
        shearTopRail(wall, new Vector3(), new Vector3(2, 0, 0)); // …sheared oblique
        imprintDevelopedCircle(mesh, wall, [0.3, 0.5], 1);
        expect(errorsMatching(mesh, /15\(/)).toEqual([]);
        expect(validateMesh(mesh)).toEqual([]);
    });
});

describe('rule 15(e) — a self-loop ⇔ a full sweep', () => {
    it('a self-loop carrying a 5.9 rad sweep is reported; ±2π is clean', () => {
        const { mesh, wall } = cylinder();
        const d = attachDecal(mesh, wall, { center: [0.35, 0.5], radius: 1.2 });
        d.trim.uvCurve.sweepAngle = 5.9;
        expect(errorsMatching(mesh, /15\(e\)/).length).toBe(1);
        d.trim.uvCurve.sweepAngle = 2 * Math.PI + 5e-10; // within 1e-9
        expect(errorsMatching(mesh, /15\(e\)/)).toEqual([]);
    });
});

describe('rule 15(f) — strictly inside the host domain', () => {
    it('a ring poking past v = 1 is reported', () => {
        const { mesh, wall } = cylinder();
        attachDecal(mesh, wall, { center: [0.35, 0.9], radius: 1.2 });
        expect(errorsMatching(mesh, /15\(f\).*exits-host-face/).length).toBe(1);
    });

    it('2r ≥ the circumference (the disc meets its own periodic copy) is reported', () => {
        const { mesh, wall } = cylinder(40);
        attachDecal(mesh, wall, { center: [0.35, 0.5], radius: 16 }); // 2·16 > 2π·5
        expect(errorsMatching(mesh, /15\(f\).*wraps-band/).length).toBe(1);
    });

    it('a non-canonical center u on a closed band is reported', () => {
        const { mesh, wall } = cylinder();
        attachDecal(mesh, wall, { center: [1.2, 0.5], radius: 1.2 });
        expect(errorsMatching(mesh, /15\(f\).*canonical/).length).toBe(1);
    });

    it('on an OPEN band, a ring crossing a boundary ruling is reported (by 15(f), not 8d)', () => {
        const { mesh, band } = threeBandCylinder();
        attachDecal(mesh, band, { center: [0.05, 0.5], radius: 1.5 });
        expect(errorsMatching(mesh, /15\(f\).*exits-host-face/).length).toBe(1);
        expect(errorsMatching(mesh, /innerLoops\[/)).toEqual([]);
    });
});

describe('rule 15(g) — self-loop orientation in the developed frame', () => {
    it('a clockwise ring (sweep −2π: the hole winds WITH the host outer loop) is reported', () => {
        const { mesh, wall } = cylinder();
        attachDecal(mesh, wall, { center: [0.35, 0.5], radius: 1.2, sweepAngle: -2 * Math.PI });
        expect(errorsMatching(mesh, /15\(g\).*clockwise/).length).toBe(1);
    });

    it('a ring whose inside cannot be decided is reported', () => {
        const { mesh, wall } = cylinder();
        // A disc that does not name the host, so neither side decides.
        const d = attachDecal(mesh, wall, { center: [0.35, 0.5], radius: 1.2, discSurface: { kind: 'planar' } });
        // Re-home the hole half as the OUTER loop of a second non-host face.
        wall.innerLoops = [];
        const other: Face = { id: 'other', outerLoop: d.holeEdge, innerLoops: [], surface: { kind: 'planar' } };
        d.holeEdge.face = other;
        mesh.faces.set(other.id, other);
        expect(errorsMatching(mesh, /15\(g\).*cannot be decided/).length).toBe(1);
    });
});

describe('rule 15(h) — the endpoint check evaluates S + offset·N', () => {
    it('an offset ring whose vertex is on the offset surface is clean (the rim of a bump, 4c-7)', () => {
        const { mesh, wall } = cylinder();
        const d = attachDecal(mesh, wall, { center: [0.35, 0.5], radius: 1.2 });
        mesh.extrudeFace(d.disc, 0.4);
        expect(validateMesh(mesh)).toEqual([]);
    });

    it('15(i): a lifted ring holed straight into its host (no bump owns it) is reported on both halves', () => {
        const { mesh, wall } = cylinder();
        // The disc is not a lifted patch either (a bump's cap would own the ring).
        attachDecal(mesh, wall, { center: [0.35, 0.5], radius: 1.2, offset: 0.4, discSurface: { kind: 'planar' } });
        expect(errorsMatching(mesh, /15\(i\)/).length).toBe(2);
    });

    it('a stale offset (vertex on the wall, trim says 0.3 off it) is reported', () => {
        const { mesh, wall } = cylinder();
        const d = attachDecal(mesh, wall, { center: [0.35, 0.5], radius: 1.2 });
        d.trim.offset = 0.3;
        expect(errorsMatching(mesh, /endpoints do not land/).length).toBe(2); // both halves
    });

    it('a non-zero offset on a uv-line trim is refused (developed-arc only)', () => {
        const { mesh, wall } = cylinder();
        if (!hasRails(wall.surface)) throw new Error('rails');
        const trim: SurfaceTrim = {
            type: 'surface-trim', hostFaceId: wall.id,
            uvCurve: { type: 'uv-line', start: [0.1, 0.5], end: [0.3, 0.5] },
            offset: 0.2,
        };
        const a = mesh.addVertex(pointOnHost(wall, 0.1, 0.5));
        const b = mesh.addVertex(pointOnHost(wall, 0.3, 0.5));
        const he = mesh.makeBezierEdge(a, b, {
            type: 'bezier-cubic',
            controls: [a.position.clone(), a.position.clone(), b.position.clone(), b.position.clone()],
        });
        he.curve = trim;
        he.twin!.curve = trim;
        expect(errorsMatching(mesh, /offset is admitted on developed-arc and geodesic-circle trims only/).length).toBe(1);
        rewriteCurveRecord(mesh, trim, (t) => { t.offset = Number.NaN; });
        expect(errorsMatching(mesh, /offset NaN is not finite/).length).toBe(1);
    });
});

/** `S(u, v)` on `host` through the kernel's rail sampler. */
function pointOnHost(host: Face, u: number, v: number): Vector3 {
    if (!hasRails(host.surface)) throw new Error('rails');
    const a = sampleHalfEdgeAtParameters(host.surface.railA, [u])[0];
    const b = sampleHalfEdgeAtParameters(host.surface.railB, [1 - u])[0];
    return a.multiplyScalar(1 - v).addScaledVector(b, v);
}
