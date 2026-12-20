/**
 * Shared fixtures for the ADR-026 4c-2 `developed-arc` trim tests.
 *
 * The real curved imprint op is slice 4c-3; until it lands, these build
 * the decal topology by hand: a monogon-wall cylinder (or frustum), one
 * self-loop `developed-arc` trim pair, a disc face bounded by one half,
 * and the other half punched into the wall as an inner loop.
 *
 * The disc is tagged `planar` as a STAND-IN: the `host-patch` face kind
 * that describes it honestly is slice 4c-3.
 * @internal
 */
import { writeRingFromThreading } from './VertexRing';
import { newEntityId } from './EntityId';
import { Vector3 } from '../math/linear';
import { HalfEdgeMesh, type Face, type HalfEdge, type Vertex } from './HalfEdgeMesh';
import { closeBottomFromNullFaceLoop } from './CuboidBuilder';
import { bindSurfaceTrimHost, type DevelopedArcTrim } from './EdgeCurve';
import { hasRails, type FaceSurface } from './FaceSurface';
// Importing the lazily loaded evaluator statically registers it (the
// contract: whoever creates a developed-arc trim imports it statically).
import { developedArcTrimPointsAt } from './DevelopedArcTrim';
// Registers the face builders `HalfEdgeMesh`'s facade calls (`CurvedSurfaceBuildersCore.ts`).
import './CurvedSurfaceBuilders';
import { setEdgeCurve } from './RadialRingCore';

/**
 * A solid of revolution with ONE monogon ruled wall and two monogon caps:
 * a right circular cylinder (`scale = 1`) or a frustum (`scale ≠ 1`, the
 * top radius is `radius · scale`), about an arbitrary axis. The frustum is
 * the kernel's own taper: `extrudeFace` scales about the circle's center
 * (`taperPivot`), so no re-centring is needed.
 * @internal
 */
export interface MonogonSolid {
    mesh: HalfEdgeMesh;
    wall: Face;
}

/**
 * Build a {@link MonogonSolid}.
 * @internal
 */
export function buildMonogonSolid(opts: {
    center?: Vector3;
    axis?: Vector3;
    radius: number;
    height: number;
    scale?: number;
    /** Where the wall's seam lies, off the axis (the circle's default when absent). */
    seamAxis?: Vector3;
}): MonogonSolid {
    const mesh = new HalfEdgeMesh();
    const center = opts.center ?? new Vector3();
    const axis = (opts.axis ?? new Vector3(0, 0, 1)).clone().normalize();
    const { face: disk } = mesh.makeCircleEdge(center, opts.radius, axis, opts.seamAxis);
    const baseOuterTwin = disk.outerLoop!.twin!;
    const scale = opts.scale ?? 1;
    mesh.extrudeFace(disk, opts.height, undefined, scale);
    closeBottomFromNullFaceLoop(mesh, baseOuterTwin);
    const wall = [...mesh.faces.values()].find((f) => f.surface.kind === 'ruled');
    if (!wall || !hasRails(wall.surface)) throw new Error('buildMonogonSolid: no ruled wall');
    return { mesh, wall };
}

/**
 * Shear a monogon wall into an OBLIQUE cone: translate its top rail (the
 * arc whose center is not `baseCenter`, and its one vertex) by `shift`,
 * in the rail's own plane. The rulings stay straight and the two circles
 * stay parallel, so the wall is developable but not a right cone: it
 * classifies `torsal` (ADR-026 4c-T, deferred). A taper can no longer
 * build this, since it scales about the circle's center.
 * @internal
 */
export function shearTopRail(wall: Face, baseCenter: Vector3, shift: Vector3): void {
    if (!hasRails(wall.surface)) throw new Error('shearTopRail: wall has no rails');
    for (const rail of [wall.surface.railA, wall.surface.railB]) {
        const c = rail.curve;
        if (c.type !== 'arc' || c.center.equals(baseCenter)) continue;
        setEdgeCurve(rail, { ...c, center: c.center.clone().add(shift) });
        rail.vertex.position.add(shift);
        return;
    }
    throw new Error('shearTopRail: no top rail');
}

/**
 * What {@link attachDecal} built.
 * @internal
 */
export interface Decal {
    trim: DevelopedArcTrim;
    vertex: Vertex;
    disc: Face;
    /** The disc's outer loop (the INSIDE half). */
    discEdge: HalfEdge;
    /** The wall's new inner loop (the OUTSIDE half). */
    holeEdge: HalfEdge;
}

/**
 * Imprint a developed-arc decal on `host` by hand (the 4c-3 op's
 * topology: ΔV = ΔE = ΔF = ΔH = +1). Places the vertex at the ring's
 * `t = 0` point, binds the resolved-host cache.
 * @internal
 */
export function attachDecal(
    mesh: HalfEdgeMesh,
    host: Face,
    opts: {
        center: [number, number];
        radius: number;
        startAngle?: number;
        sweepAngle?: number;
        offset?: number;
        /** Skip `bindSurfaceTrimHost` (to test the unbound path). */
        unbound?: boolean;
        /** Place the vertex here instead of evaluating the ring (hosts that do not develop). */
        vertexAt?: Vector3;
        /**
         * The disc's surface. Default: a `host-patch` on `host` at the
         * ring's offset, as `imprintDevelopedCircle` builds it. A negative
         * test that needs a disc which does not name the host passes one.
         */
        discSurface?: FaceSurface;
    },
): Decal {
    const trim: DevelopedArcTrim = {
        type: 'surface-trim',
        hostFaceId: host.id,
        uvCurve: {
            type: 'developed-arc',
            center: [opts.center[0], opts.center[1]],
            radius: opts.radius,
            startAngle: opts.startAngle ?? 0,
            sweepAngle: opts.sweepAngle ?? 2 * Math.PI,
        },
        ...(opts.offset !== undefined ? { offset: opts.offset } : {}),
    };
    const p0 = opts.vertexAt ?? developedArcTrimPointsAt(trim, host, [0])[0];
    const vertex = mesh.addVertex(p0);
    const discEdge: HalfEdge = { id: newEntityId(), vertex, twin: null, next: null, prev: null, rotationNext: null, radialNext: null, face: null, curve: trim };
    const holeEdge: HalfEdge = { id: newEntityId(), vertex, twin: null, next: null, prev: null, rotationNext: null, radialNext: null, face: null, curve: trim };
    discEdge.twin = holeEdge;
    holeEdge.twin = discEdge;
    discEdge.next = discEdge;
    discEdge.prev = discEdge;
    holeEdge.next = holeEdge;
    holeEdge.prev = holeEdge;
    writeRingFromThreading([discEdge]); // ADR-109: a hand-built pair writes its ring like the kernel's
    mesh.halfEdges.set(discEdge.id, discEdge);
    mesh.halfEdges.set(holeEdge.id, holeEdge);
    vertex.halfEdge = discEdge;
    const disc: Face = { id: newEntityId(), outerLoop: discEdge, innerLoops: [], surface: opts.discSurface ?? { kind: 'host-patch', hostFaceId: host.id, offset: opts.offset ?? 0 } };
    discEdge.face = disc;
    mesh.faces.set(disc.id, disc);
    mesh.punchHole(host, holeEdge);
    if (!opts.unbound) bindSurfaceTrimHost(trim, host);
    return { trim, vertex, disc, discEdge, holeEdge };
}

/**
 * A unit vector perpendicular to `axis` (for independent unrolls).
 * @internal
 */
export function perpendicular(axis: Vector3): Vector3 {
    const a = axis.clone().normalize();
    const t = Math.abs(a.z) < 0.9 ? new Vector3(0, 0, 1) : new Vector3(1, 0, 0);
    return t.cross(a).normalize();
}
