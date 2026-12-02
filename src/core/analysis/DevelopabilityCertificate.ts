/**
 * Plan 202 K1 (plan 202 §3):
 * what is known about a face's developability, as one of four levels.
 *
 * | Level | Meaning |
 * |---|---|
 * | `constructed` | Developable by how it was made: a plane (a flat face stored as two straight rails included), Lang–Röschel rails, a tangent developable, a cut of one of these |
 * | `recognized` | Exactly a circular cylinder or cone (ADR-134 D2), or a general cylinder or cone (rulings all parallel, or all through one apex), by closed-form test on its rails |
 * | `measured` | `|K|·L²` inside the scale-free band at sampled points, or a ruled face whose rulings keep one tangent plane within the band: not a proof |
 * | `none` | Doubly curved or twisted, or not readable |
 *
 * Verbs that author paper accept `constructed` and `recognized` only
 * (plan §6, enforced from K7); `measured` is reported, never treated as
 * paper. What the kind alone says is `FACE_KIND_CARRIER`'s certificate
 * column (K6); `PaperCertificate` reads the geometry for the paper levels
 * and `Buildability` measures the rest. K8 stores it.
 * @internal
 */
import type { Face, HalfEdgeMesh } from '../half-edge/HalfEdgeMesh';
import { buildClassOf } from './Buildability';
import { paperReading } from './PaperCertificate';

/**
 * The four certificate levels, strongest first.
 * @internal
 */
export type DevelopabilityCertificate = 'constructed' | 'recognized' | 'measured' | 'none';

/**
 * Is this level paper, for a verb that requires it (plan §6)?
 * @internal
 */
export function isPaperCertificate(c: DevelopabilityCertificate): boolean {
    return c === 'constructed' || c === 'recognized';
}

/**
 * The certificate of `face`. A `host-patch` has its host's.
 * @internal
 */
export function developabilityCertificate(mesh: HalfEdgeMesh, face: Face): DevelopabilityCertificate {
    const paper = paperReading(mesh, face);
    if (paper) return paper.certificate;
    if (face.surface.kind === 'host-patch' && !mesh.faces.has(face.surface.hostFaceId)) return 'none';
    const cls = buildClassOf(mesh, face);
    return cls === 'developable' || cls === 'planar' ? 'measured' : 'none';
}
